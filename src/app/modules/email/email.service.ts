import nodemailer from "nodemailer";
import { z } from "zod";
import { readSmtp } from "../../config/smtp.js";

function createTransport() {
  const config = readSmtp(process.env);

  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: true,
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASS,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: {
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
    },
  });

  return { transporter, config };
}

type EmailInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

export async function verifyEmailConnection() {
  const { transporter } = createTransport();

  return transporter.verify();
}

export async function sendEmail(input: EmailInput) {
  const { transporter, config } = createTransport();

  const recipient = z.email().parse(input.to);

  const result = await transporter.sendMail({
    from: {
      name: config.SMTP_FROM_NAME,
      address: config.SMTP_USER,
    },
    to: recipient,
    subject: input.subject,
    html: input.html,
    text: input.text,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  if (!result.accepted.length || result.rejected.length) {
    throw new Error("Email delivery was rejected");
  }

  return { accepted: true };
}
