import "dotenv/config";
import nodemailer from "nodemailer";

async function main() {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT || 587),
    secure: false,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  const to = process.env.MAIL_ONLY_TO || process.env.SMTP_USER;
  const info = await transporter.sendMail({
    from: process.env.MAIL_FROM || process.env.SMTP_USER,
    to,
    subject: "StudyPath SMTP Test",
    text: "Gmail SMTP test email works!",
  });

  console.log("Sent:", info.messageId, "to:", to);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});