import { sendEmail } from "./email.service.js";

export async function sendVerificationEmail(email: string, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error("Invalid verification token format");
  }

  const text = [
    "Welcome to MedRelay",
    "",
    "Please verify your email address.",
    "",
    "Your verification code:",
    token,
    "",
    "This code expires in 24 hours.",
    "Never share this code with anyone.",
    "",
    "If you did not register, ignore this email.",
    "",
    "MedRelay",
    "Emergency Ambulance & Dispatch System",
  ].join("\n");

  const html = `
    <!DOCTYPE html>
    <html lang="en">
      <body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;">
        <div style="max-width:580px;margin:32px auto;background:#ffffff;border-radius:16px;overflow:hidden;">

          <div style="background:#0f172a;padding:32px;text-align:center;">
            <h1 style="margin:0;color:#ffffff;font-size:30px;">
              <span style="color:#ef4444;">+</span> MedRelay
            </h1>

            <p style="color:#cbd5e1;font-size:13px;">
              Emergency Ambulance & Dispatch System
            </p>
          </div>

          <div style="padding:36px;">

            <p style="color:#dc2626;font-size:12px;font-weight:bold;letter-spacing:2px;">
              EMAIL VERIFICATION
            </p>

            <h2 style="color:#0f172a;font-size:25px;">
              Welcome to MedRelay
            </h2>

            <p style="color:#475569;font-size:16px;line-height:1.7;">
              Thank you for creating your MedRelay account.
              Please use the verification code below to confirm
              your email address.
            </p>

            <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:22px;text-align:center;">
              <p style="color:#64748b;font-size:12px;font-weight:bold;">
                YOUR VERIFICATION CODE
              </p>

              <div style="font-family:monospace;font-size:15px;color:#0f172a;word-break:break-all;line-height:1.8;">
                ${token}
              </div>
            </div>

            <p style="color:#475569;font-size:14px;line-height:1.7;">
              This verification code expires in
              <strong>24 hours</strong>.
            </p>

            <div style="background:#fff7ed;border-left:4px solid #f97316;padding:16px;">
              <p style="margin:0;color:#9a3412;font-size:13px;line-height:1.6;">
                Never share this code with anyone.
                MedRelay will never ask for your verification code
                through a phone call or message.
              </p>
            </div>

            <p style="color:#64748b;font-size:13px;line-height:1.6;">
              If you did not create this account, please ignore
              this email.
            </p>

          </div>

          <div style="background:#f8fafc;padding:22px;text-align:center;color:#64748b;font-size:12px;">
            &copy; ${new Date().getFullYear()} MedRelay.
            All rights reserved.
          </div>

        </div>
      </body>
    </html>
  `;

  return sendEmail({
    to: email,
    subject: "Verify your email address | MedRelay",
    html,
    text,
  });
}
