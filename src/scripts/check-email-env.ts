import "../app/config/env.js";
import { readSmtp } from "../app/config/smtp.js";

readSmtp(process.env);
console.log("Core and Gmail configuration validated. No email sent.");
