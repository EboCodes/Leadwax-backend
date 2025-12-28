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
app.use(
  cors({
    origin: "*",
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

if (!PAYSTACK_SECRET) {
  console.warn(
    "Warning: PAYSTACK_SECRET not set — set it in your .env before running."
  );
}

app.post("/verify-payment", async (req, res) => {
  const { reference, user } = req.body || {};
  if (!reference)
    return res
      .status(400)
      .json({ success: false, message: "Missing reference" });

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

    const amount = payload.data.amount / 100;
    const email =
      user?.email || payload.data.customer?.email || "";
    const name =
      user?.name ||
      payload.data.customer?.first_name ||
      "";
    const phone =
      user?.phone ||
      payload.data.customer?.phone ||
      "";
    const service =
      user?.service ||
      payload.data.metadata?.service ||
      "";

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
      error: err.response?.data || err.message,
    });
  }
});

// ✅ Health check
app.get("/", (req, res) =>
  res.send("Payment verification server is running.")
);

// ✅ Start server
app.listen(PORT, () => console.log(`✅ Server listening on port ${PORT}`));
