import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
process.env.PROBE_PASSWORD = parseEnv(
  readFileSync(".env", "utf8"),
).PROBE_PASSWORD;
await import("../apps/api/dist/main.js");
