import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
export const keys = [
  "DB_ADMIN_PASSWORD",
  "PROBE_PASSWORD",
  "CACHE_PASSWORD",
  "QUEUE_PASSWORD",
  "STORE_PASSWORD",
];
export function localEnvironment() {
  return (
    keys.map((key) => key + "=" + randomBytes(32).toString("hex")).join("\n") +
    "\n"
  );
}
if (process.argv.includes("--create"))
  writeFileSync(".env", localEnvironment(), { flag: "wx", mode: 0o600 });
