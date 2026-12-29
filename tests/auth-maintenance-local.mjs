import assert from "node:assert/strict";
import { readSmtp } from "../src/app/config/smtp.ts";
import { checkTarget } from "../src/scripts/auth-retention.ts";
const smtp = {
  SMTP_HOST: "smtp.gmail.com",
  SMTP_PORT: "465",
  SMTP_USER: "test@example.com",
  SMTP_PASS: "abcdefghijklmnop",
  SMTP_FROM_NAME: "MedRelay",
};
assert.equal(readSmtp(smtp).SMTP_PORT, 465);
for (const key of Object.keys(smtp))
  assert.throws(() => readSmtp({ ...smtp, [key]: undefined }), new RegExp(key));
assert.throws(
  () => readSmtp({ ...smtp, SMTP_PASS: "private" }),
  (e) => e.message.includes("SMTP_PASS") && !e.message.includes("private"),
);
assert.throws(() => readSmtp({ ...smtp, SMTP_FROM_NAME: "a\r\nb" }));
const url =
  "postgresql://dummy:dummy@ep-twilight-wildflower-bmnjtjt2.c-18.us-east-1.aws.neon.tech/neondb?sslmode=require";
const dev = { NODE_ENV: "development", DATABASE_URL: url, DIRECT_URL: url };
const apply = ["--apply-development"];
assert.equal(checkTarget(dev, []), false);
assert.equal(checkTarget(dev, apply), true);
assert.throws(() => checkTarget(dev, ["--apply"]));
for (const change of [
  { NODE_ENV: "production" },
  { VERCEL: "1" },
  { DIRECT_URL: url + "&host=other" },
  { DATABASE_URL: url.replace("wildflower", "other") },
  { DATABASE_URL: url + "&options=other" },
])
  assert.throws(() => checkTarget({ ...dev, ...change }, apply));
console.log("SMTP and cleanup guard tests passed");
