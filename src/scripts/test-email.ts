import { loadEnvFile } from "node:process";
import { sendEmail, verifyEmailConnection } from "../app/modules/email/email.service.js";

loadEnvFile(".env");

async function main() {
  const recipient = process.env.SMTP_USER;

  if (!recipient) {
    throw new Error("SMTP_USER is missing");
  }

  console.log("========================================");
  console.log("MedRelay SMTP Verification");
  console.log("========================================");

  await verifyEmailConnection();

  console.log("SMTP connection: PASSED");
  console.log("Gmail authentication: PASSED");

  await sendEmail({
    to: recipient,
    subject: "MedRelay | Email service successfully configured",
    text: [
      "MedRelay",
      "Emergency Ambulance & Dispatch System",
      "",
      "Your email service has been successfully configured.",
      "This is a development test email.",
    ].join("\n"),
    html: `
      <!DOCTYPE html>
      <html lang="en">
        <body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;">
          <div style="max-width:580px;margin:32px auto;background:#ffffff;border-radius:16px;overflow:hidden;">
            <div style="background:#0f172a;padding:30px;text-align:center;">
              <h1 style="margin:0;color:#ffffff;font-size:30px;">
                <span style="color:#ef4444;">+</span> MedRelay
              </h1>
              <p style="color:#cbd5e1;font-size:13px;">
                Emergency Ambulance & Dispatch System
              </p>
            </div>

            <div style="padding:36px;">
              <div style="color:#15803d;font-size:13px;font-weight:bold;">
                SYSTEM VERIFICATION
              </div>

              <h2 style="color:#0f172a;font-size:24px;">
                Email service connected
              </h2>

              <p style="color:#475569;font-size:16px;line-height:1.7;">
                Your MedRelay email service has been successfully configured.
                Gmail SMTP authentication and secure email transmission are working.
              </p>

              <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:18px;color:#166534;">
                Email delivery test successful
              </div>

              <p style="color:#64748b;font-size:14px;line-height:1.6;">
                This is an automated development test.
                No action is required.
              </p>
            </div>

            <div style="background:#f8fafc;padding:22px;text-align:center;color:#64748b;font-size:12px;">
              &copy; ${new Date().getFullYear()} MedRelay.
              All rights reserved.
            </div>
          </div>
        </body>
      </html>
    `,
  });

  console.log("Email accepted by Gmail: PASSED");
  console.log("Check your inbox and spam folder.");
  console.log("========================================");
}

main().catch((error: unknown) => {
  console.error("SMTP verification failed.");

  if (error instanceof Error && "code" in error) {
    console.error("Error code:", error.code);
  }

  process.exitCode = 1;
});
