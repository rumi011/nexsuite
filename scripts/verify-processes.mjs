import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
const local = parseEnv(readFileSync(".env", "utf8"));
const children = [];
async function start(args, cwd, env, url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(500) });
    throw new Error("Port already serving " + url);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Port already"))
      throw error;
  }
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
    windowsHide: true,
  });
  children.push(child);
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error("Process exited in " + cwd);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return;
    } catch {}
    await delay(150);
  }
  throw new Error("Startup timed out in " + cwd);
}
try {
  await start(
    ["dist/main.js"],
    "apps/api",
    { PROBE_PASSWORD: local.PROBE_PASSWORD },
    "http://127.0.0.1:" + (process.env.API_PORT ?? 4000) + "/api/v1/health",
  );
  await start(
    ["dist/main.js"],
    "apps/worker",
    {},
    "http://127.0.0.1:" + (process.env.WORKER_PORT ?? 4001) + "/health",
  );
  await start(
    ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1"],
    "apps/web",
    {},
    "http://127.0.0.1:" + (process.env.PORT ?? 3000),
  );
  const runner = spawn(process.execPath, ["--test", "tests/smoke.test.mjs"], {
    stdio: "inherit",
    windowsHide: true,
  });
  const [code] = await once(runner, "exit");
  process.exitCode = code ?? 1;
} finally {
  for (const child of children) child.kill();
}
