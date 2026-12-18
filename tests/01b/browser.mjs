import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

async function waitFor(probe) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const result = await probe();
      if (result) return result;
    } catch {}
    await delay(150);
  }
  throw new Error("Timed out waiting for the local review service");
}
async function listen(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server.address().port;
}
export async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
export async function startReview(apiPort, port) {
  const webPort = await freePort();
  const web = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(webPort),
    ],
    {
      cwd: fileURLToPath(new URL("../../apps/web/", import.meta.url)),
      windowsHide: true,
      stdio: "ignore",
    },
  );
  const proxy = createServer((incoming, response) => {
    const target = incoming.url.startsWith("/api/v1/auth/") ? apiPort : webPort;
    const upstream = request(
      {
        hostname: "127.0.0.1",
        port: target,
        path: incoming.url,
        method: incoming.method,
        headers: incoming.headers,
      },
      (res) => {
        response.writeHead(res.statusCode, res.headers);
        res.pipe(response);
      },
    );
    upstream.on("error", () => {
      response.writeHead(502).end();
    });
    incoming.pipe(upstream);
  });
  try {
    await listen(proxy, port);
    const origin = "http://127.0.0.1:" + port;
    await waitFor(
      async () =>
        (await fetch(origin + "/login", { signal: AbortSignal.timeout(2500) }))
          .ok,
    );
    return {
      origin,
      close() {
        proxy.closeAllConnections();
        proxy.close();
        web.kill();
      },
    };
  } catch (error) {
    proxy.close();
    web.kill();
    throw error;
  }
}
export async function verifyBrowser(edge, origin, account, code) {
  const debuggingPort = await freePort();
  const profile = await mkdtemp(join(tmpdir(), "nexsuite-edge-"));
  const browser = spawn(
    edge,
    [
      "--headless",
      "--disable-gpu",
      "--no-first-run",
      "--window-size=1280,900",
      "--user-data-dir=" + profile,
      "--remote-debugging-port=" + debuggingPort,
      origin + "/login",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  let socket;
  try {
    const tab = await waitFor(async () => {
      const list = await (
        await fetch("http://127.0.0.1:" + debuggingPort + "/json/list")
      ).json();
      return list.find(
        (candidate) =>
          candidate.type === "page" && candidate.url.startsWith(origin),
      );
    });
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let id = 0;
    const pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const reply = pending.get(message.id);
      if (reply) {
        pending.delete(message.id);
        reply(message);
      }
    });
    async function cdp(method, params = {}) {
      const seq = ++id;
      const message = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(seq);
          reject(new Error("Browser command timeout"));
        }, 6000);
        pending.set(seq, (value) => {
          clearTimeout(timeout);
          resolve(value);
        });
        socket.send(JSON.stringify({ id: seq, method, params }));
      });
      assert.ok(!message.error, "Browser command failed");
      return message.result;
    }
    async function evaluate(expression) {
      const result = await cdp("Runtime.evaluate", {
        expression,
        returnByValue: true,
      });
      assert.ok(!result.exceptionDetails, "Browser evaluation failed");
      return result.result.value;
    }
    async function screenshot(name) {
      const dir = fileURLToPath(
        new URL("../../.local/01b-browser/", import.meta.url),
      );
      await mkdir(dir, { recursive: true });
      const shot = await cdp("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      await writeFile(
        join(dir, name + ".png"),
        Buffer.from(shot.data, "base64"),
      );
    }
    await waitFor(() =>
      evaluate(
        "document.querySelector('form button:not([disabled])') !== null",
      ),
    );
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp("Page.navigate", { url: origin + "/security" });
    await waitFor(() =>
      evaluate(
        "document.querySelector('h1')?.textContent === 'Account security'",
      ),
    );
    await screenshot("account-security");
    await cdp("Page.navigate", { url: origin + "/login" });
    await waitFor(() =>
      evaluate(
        "document.querySelector('form button:not([disabled])') !== null",
      ),
    );
    await screenshot("login");
    await evaluate(`(() => {
     const values=${JSON.stringify({ ...account, code: code() })};
     for(const name of ['company','login','password','code']){
       const field=document.querySelector('input[name="'+name+'"]');
       Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,values[name]);
       field.dispatchEvent(new Event('input',{bubbles:true}));
     }
     document.querySelector('form').requestSubmit();
   })()`);
    await waitFor(() =>
      evaluate("document.querySelector('h1')?.textContent === 'Your session'"),
    );
    await screenshot("session");
    await evaluate(
      "Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Sign out').click()",
    );
    await waitFor(() =>
      evaluate("document.querySelector('h1')?.textContent === 'Sign in'"),
    );
    await screenshot("logout");
    console.log("PASS Edge login, TOTP, authenticated landing and logout");
  } finally {
    socket?.close();
    browser.kill();
  }
}
