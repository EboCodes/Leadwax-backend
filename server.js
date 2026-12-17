// server.js
import express from "express";
import axios from "axios";
import nodemailer from "nodemailer";
import dotenv from "dotenv";
import cors from "cors";
import fetch from "node-fetch";

dotenv.config();

const app = express();
app.use(express.json());

// ✅ Prevent CORS issues
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://leadwaxfx.vercel.app")
  .split(",")
  .map((o) => o.trim());

app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// ✅ ENV variables
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET;
const ORG_EMAIL = process.env.ORG_EMAIL;
const ORG_EMAIL_PASS = process.env.ORG_EMAIL_PASS;
const GOOGLE_SHEET_WEBHOOK = process.env.GOOGLE_SHEET_WEBHOOK;
const TELEGRAM_LINK = process.env.TELEGRAM_LINK;
const PORT = process.env.PORT || 4000;

// Prices live on the server. The browser only says which service it wants;
// the amount Paystack actually charged must match this table exactly.
const PRICES_NGN = {
  signals: 500,
  mentorship: 25000,
  "account-management": 100000,
};

// References already fulfilled since this process started. Stops one paid
// reference being replayed to resend emails or fetch the access link again.
// For durability across restarts, also check the Google Sheet log.
const fulfilled = new Set();

if (!PAYSTACK_SECRET) {
  console.warn(
    "Warning: PAYSTACK_SECRET not set — set it in your .env before running."
  );
}

app.post("/verify-payment", async (req, res) => {
  const { reference, user } = req.body || {};
  if (typeof reference !== "string" || !/^[A-Za-z0-9_.=-]{1,100}$/.test(reference))
    return res
      .status(400)
      .json({ success: false, message: "Invalid payment reference" });

  try {
    // ✅ 1) Verify payment with Paystack
    const verifyRes = await axios.get(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(
        reference
      )}`,
      { headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` } }
    );

    const payload = verifyRes.data;
    if (!payload || !payload.data) {
      return res.json({
        success: false,
        message: "Invalid verification response",
      });
    }

    if (payload.data.status !== "success") {
      return res.json({
        success: false,
        message: "Payment not successful",
      });
    }

    const data = payload.data;
    const service = data.metadata?.service || user?.service || "";
    const expected = PRICES_NGN[service];

    if (!expected) {
      return res.status(400).json({ success: false, message: "Unknown service" });
    }
    if (data.currency !== "NGN" || data.amount !== expected * 100) {
      console.warn(`Amount mismatch for ${reference}: paid ${data.amount} ${data.currency}, expected ${expected * 100} NGN for ${service}`);
      return res.status(400).json({ success: false, message: "Amount does not match the selected service" });
    }
    if (fulfilled.has(reference)) {
      return res.status(409).json({ success: false, message: "This payment has already been confirmed" });
    }
    fulfilled.add(reference);

    const amount = data.amount / 100;
    // Email comes from Paystack, never from the request body, so a reference
    // cannot be used to send mail to an arbitrary address.
    const email = data.customer?.email || "";
    const name = String(user?.name || data.customer?.first_name || "").slice(0, 100);
    const phone = String(user?.phone || data.customer?.phone || "").slice(0, 30);

    // ✅ 2) Send Email (to you + user)
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: ORG_EMAIL, pass: ORG_EMAIL_PASS },
      });

      // ✅ A) Send to Organization
      await transporter.sendMail({
        from: ORG_EMAIL,
        to: ORG_EMAIL,
        subject: `New Payment: ${service || "Service"} — ₦${amount}`,
        text: `
A new payment was received.

Name: ${name}
Email: ${email}
Phone: ${phone}
Service: ${service}
Amount: ₦${amount}
Reference: ${reference}
Date: ${new Date().toISOString()}
        `,
      });

      // ✅ B) Send confirmation to USER
      if (email) {
        await transporter.sendMail({
          from: ORG_EMAIL,
          to: email,
          subject: "Payment Confirmation - Leadwax",
          text: `
Hello ${name || ""},

Thank you for your payment!

Here are your details:
Service: ${service}
Amount: ₦${amount}
Reference: ${reference}

You will be redirected shortly or contacted with next steps.

Best regards,
Leadwax Team
          `,
        });
      }
    } catch (emailErr) {
      console.error("Email failed:", emailErr.message || emailErr);
    }

    // ✅ 3) Log to Google Sheet (optional)
    if (GOOGLE_SHEET_WEBHOOK) {
      try {
        await fetch(GOOGLE_SHEET_WEBHOOK, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            email,
            phone,
            service,
            amount,
            reference,
            timestamp: new Date().toISOString(),
          }),
        });
      } catch (sheetErr) {
        console.error(
          "Google Sheet Error:",
          sheetErr.message || sheetErr
        );
      }
    }

    // ✅ 4) Respond & include redirect
    return res.json({
      success: true,
      message: "Payment verified",
      amount,
      email,
      redirect: TELEGRAM_LINK || null,
    });
  } catch (err) {
    console.error(
      "Verify error:",
      err.response?.data || err.message || err
    );
    return res.status(500).json({
      success: false,
      message: "Verification error",
    });
  }
});

// ✅ Health check
app.get("/", (req, res) =>
  res.send("Payment verification server is running.")
);

// ✅ Start server
app.listen(PORT, () => console.log(`✅ Server listening on port ${PORT}`));
