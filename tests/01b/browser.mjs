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
      env: { ...process.env, API_PORT: String(apiPort) },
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
        if (response.destroyed) {
          res.destroy();
          return;
        }
        response.writeHead(res.statusCode, res.headers);
        res.on("error", () => response.destroy());
        res.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (response.destroyed) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.on("close", () => upstream.destroy());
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
export async function verifyBrowser(
  edge,
  origin,
  account,
  _code,
  role,
  authOnly = false,
) {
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
    async function verifyPlatformWorkspace() {
      const routes = [
        ["/companies", "Companies", ".ns-table"],
        ["/catalog", "Catalog and plans", ".ns-table"],
        ["/team", "Company user seats", ".ns-seat-summary"],
        ["/licenses", "Company licenses", ".ns-state-badge"],
        ["/billing", "Subscription billing", "input[name=start]"],
        ["/initial-admin", "Initial company administrator", ".ns-state-badge"],
      ];
      const selectCompany =
        "const select=document.querySelector('.ns-company-picker select'); select.selectedIndex=1; select.dispatchEvent(new Event('change',{bubbles:true}));";
      await evaluate(
        "void (window.reviewShell = document.querySelector('.ns-shell'))",
      );
      for (const [width, height, mobile] of [
        [1280, 900, false],
        [390, 844, true],
      ]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile,
        });
        for (const [route, title, selector] of routes) {
          if (mobile)
            await evaluate(
              "document.querySelector('.ns-mobile-toggle').click()",
            );
          await evaluate(
            "document.querySelector(" +
              JSON.stringify('.ns-sidebar a[href="' + route + '"]') +
              ").click()",
          );
          await waitFor(() =>
            evaluate(
              "location.pathname === " +
                JSON.stringify(route) +
                " && document.querySelector('h1')?.textContent === " +
                JSON.stringify(title) +
                " && !!document.querySelector('.ns-sidebar a[aria-current=page]')",
            ),
          );
          if (
            ["/team", "/licenses", "/billing", "/initial-admin"].includes(route)
          ) {
            await waitFor(() =>
              evaluate(
                "document.querySelector('.ns-company-picker select')?.options.length > 1 && document.querySelector('.ns-empty')?.textContent.includes('Select a company')",
              ),
            );
            await evaluate("(() => {" + selectCompany + "})()");
          }
          await waitFor(() =>
            evaluate(
              "Boolean(document.querySelector(" +
                JSON.stringify(selector) +
                "))",
            ),
          );
          assert.ok(
            await evaluate(
              "window.reviewShell === document.querySelector('.ns-shell') && Boolean(document.querySelector('.ns-sidebar img[alt=NexSuite]')?.naturalWidth) && Boolean(document.querySelector('.ns-profile summary')) && document.documentElement.scrollWidth <= innerWidth && !document.querySelector('.ns-shell.ns-drawer-open')",
            ),
            "Shared shell, branding, profile and viewport fit: " +
              route +
              " at " +
              width,
          );
        }
      }
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate(
        "document.querySelector(" +
          JSON.stringify('.ns-sidebar a[href="/dashboard"]') +
          ").click()",
      );
      await waitFor(() =>
        evaluate(
          "document.querySelector('h1')?.textContent === 'Platform overview'",
        ),
      );
      console.log(
        "PASS desktop and mobile platform workspace navigation and selected company content",
        role,
      );
    }
    async function screenshot(name) {
      if (authOnly || process.env.NEX_UAT_SKIP_SCREENSHOTS === "1") return;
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
        "location.pathname === '/login' && document.querySelector('input[name=email]') !== null && document.querySelector('form button[type=submit]:not([disabled]), form button:not([type]):not([disabled])') !== null",
      ),
    );
    await screenshot("login-" + role.toLowerCase());
    await evaluate(`(() => {
     const values=${JSON.stringify({ email: account.email, password: account.password })};
     for(const name of ['email','password']){
       const field=document.querySelector('input[name="'+name+'"]');
       if(!field)continue;
       Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,values[name]);
       field.dispatchEvent(new Event('input',{bubbles:true}));
     }
     document.querySelector('form').requestSubmit();
   })()`);
    await waitFor(() =>
      evaluate(
        "/^(Platform|Company) overview$/.test(document.querySelector('h1')?.textContent)",
      ),
    );
    assert.ok(
      await evaluate(
        `document.querySelector('.ns-profile summary').textContent.toLowerCase().includes(${JSON.stringify(role === "PLAN_CHECKER" ? "super admin" : role.replaceAll("_", " ").toLowerCase())})`,
      ),
      "Expected authenticated role",
    );
    assert.equal(await evaluate("location.pathname"), "/dashboard");
    await screenshot("session-" + role.toLowerCase());
    if (role === "PLAN_CHECKER") {
      await verifyPlatformWorkspace();
    } else if (!authOnly) {
      if (!authOnly && role === "SUPER_ADMIN") {
        await evaluate(
          "Array.from(document.querySelectorAll('main a')).find(a=>a.getAttribute('href')==='/companies').click()",
        );
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Companies' && document.querySelector('.ns-table') !== null",
          ),
        );
        await screenshot("company-registry");
        await evaluate(
          "Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Register company').click()",
        );
        await waitFor(() =>
          evaluate("document.querySelector('input[name=code]') !== null"),
        );
        await screenshot("company-onboarding");
        await evaluate(`(() => {
        const values={code:"browser-onboarding",legal:"Browser Agency Ltd",name:"Browser Agency",owner:"Review Owner",phone:"+8801700000000",email:"owner@example.invalid",address:"Synthetic office",adminEmail:"admin@example.invalid"};
        for(const [name,value] of Object.entries(values)){
          const field=document.querySelector('input[name="'+name+'"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);
          field.dispatchEvent(new Event('input',{bubbles:true}));
        }
        document.querySelector('input[name=verticals][value=TOUR]').click();
        document.querySelector('.ns-registry-form').requestSubmit();
      })()`);
        await waitFor(() =>
          evaluate(
            "document.querySelector('.ns-table')?.textContent.includes('Browser Agency')",
          ),
        );
        await screenshot("company-registry-saved");
        await cdp("Page.navigate", { url: origin + "/catalog" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Catalog and plans' && document.querySelector('input[name=code]') !== null",
          ),
        );
        await evaluate(`(() => {
        document.querySelector('input[name=code]').value='browser-travel';
        document.querySelector('input[name=name]').value='Browser Travel';
        document.querySelector('select[name=category]').value='VERTICAL';
        document.querySelector('.ns-registry-form').requestSubmit();
      })()`);
        await waitFor(() =>
          evaluate(
            "document.querySelector('.ns-table')?.textContent.includes('Browser Travel')",
          ),
        );
        await screenshot("catalog");
        await evaluate(`(() => {
        const select=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='draft'));
        select.value='draft';
        select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
        await waitFor(() =>
          evaluate(
            "document.querySelector('input[name=effectiveFrom]') !== null",
          ),
        );
        await screenshot("plan-version");

        await evaluate(`(() => {
        const choose=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='feature'));
        choose.value="feature";
        choose.dispatchEvent(new Event("change",{bubbles:true}));
      })()`);
        await waitFor(() =>
          evaluate("document.querySelector('select[name=module]') !== null"),
        );
        await evaluate(`(() => {
        const form=document.querySelector('.ns-registry-form');
        form.elements.code.value='browser-travel.overview';
        form.elements.name.value='Browser travel overview';
        form.elements.module.value='browser-travel';
        form.querySelector('input[name=actions][value=View]').click();
        form.requestSubmit();
      })()`);
        await waitFor(() =>
          evaluate(
            "document.querySelector('.ns-table')?.textContent.includes('browser-travel.overview')",
          ),
        );
        await evaluate(`(() => {
        const choose=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='draft'));
        choose.value="draft";
        choose.dispatchEvent(new Event("change",{bubbles:true}));
      })()`);
        await waitFor(() =>
          evaluate(
            "document.querySelector('input[name=effectiveFrom]') !== null",
          ),
        );
        await evaluate(`(() => {
        const form=document.querySelector('.ns-registry-form');
        form.elements.name.value='Browser draft plan';
        form.elements.effectiveFrom.value='2032-01-01';
        form.elements.effectiveTo.value='2032-12-31';
        form.elements.amount0.value='19.50';
        form.querySelector('input[name=modules][value=browser-travel]').click();
        form.querySelector('input[name="action:browser-travel.overview"]').click();
        form.requestSubmit();
      })()`);
        await waitFor(() =>
          evaluate(
            "Array.from(document.querySelectorAll('table')).some(table=>table.textContent.includes('Browser draft plan'))",
          ),
        );
        await screenshot("plan-version-saved");

        await cdp("Page.navigate", { url: origin + "/licenses" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Company licenses' && document.querySelector('select')?.options.length > 1",
          ),
        );
        await evaluate(`(() => {
        const company = document.querySelector('select');
        company.selectedIndex = 1;
        company.dispatchEvent(new Event('change', {bubbles: true}));
      })()`);
        await waitFor(() =>
          evaluate(
            "Array.from(document.querySelectorAll('h2')).some(heading => heading.textContent === 'No license issued')",
          ),
        );
        await screenshot("company-licenses");
        assert.equal(
          await evaluate(
            "Array.from(document.querySelectorAll('option')).some(option=>option.value==='EMERGENCY')",
          ),
          false,
        );

        await cdp("Page.navigate", { url: origin + "/billing" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Subscription billing' && document.querySelector('select')?.options.length > 1",
          ),
        );
        await evaluate(`(() => {
          const company = document.querySelector('select');
          company.selectedIndex = 1;
          company.dispatchEvent(new Event('change', {bubbles: true}));
        })()`);
        await waitFor(() =>
          evaluate("Boolean(document.querySelector('input[name=start]'))"),
        );

        await cdp("Page.navigate", { url: origin + "/initial-admin" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Initial company administrator' && document.querySelector('select')?.options.length > 1",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/team" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Company user seats' && document.querySelector('select')?.options.length > 1",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/dashboard" });
        await waitFor(() =>
          evaluate(
            "document.querySelector('h1')?.textContent === 'Platform overview'",
          ),
        );
        await verifyPlatformWorkspace();
      } else {
        await cdp("Page.navigate", { url: origin + "/team" });
        await waitFor(() =>
          evaluate(
            role === "ADMIN"
              ? "document.querySelector('h1')?.textContent === 'Company users' && document.querySelector('[role=alert]')?.textContent.includes('Live company access')"
              : "location.pathname === '/dashboard' && document.querySelector('h1')?.textContent === 'Company overview'",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/initial-admin" });
        await waitFor(() =>
          evaluate(
            "location.pathname === '/dashboard' && document.querySelector('h1')?.textContent === 'Company overview'",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/billing" });
        await waitFor(() =>
          evaluate(
            "location.pathname === '/dashboard' && document.querySelector('h1')?.textContent === 'Company overview'",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/licenses" });
        await waitFor(() =>
          evaluate(
            "location.pathname === '/dashboard' && document.querySelector('h1')?.textContent === 'Company overview'",
          ),
        );
        await cdp("Page.navigate", { url: origin + "/companies" });
        await waitFor(() =>
          evaluate(
            "location.pathname === '/dashboard' && document.querySelector('h1')?.textContent === 'Company overview'",
          ),
        );
      }
      await evaluate("document.querySelector('.ns-desktop-toggle').click()");
      await waitFor(() =>
        evaluate(
          "document.querySelector('.ns-shell').classList.contains('ns-collapsed')",
        ),
      );
      await evaluate("document.querySelector('.ns-search input').focus()");
      await waitFor(() =>
        evaluate(
          "document.querySelector('.ns-search nav')?.textContent.includes('Account security')",
        ),
      );
      await evaluate(
        "Array.from(document.querySelectorAll('.ns-search nav a')).find(link=>link.textContent.includes('Account security')).click()",
      );
      await waitFor(() =>
        evaluate(
          "document.querySelector('h1')?.textContent === 'Account security'",
        ),
      );
      await evaluate(
        "Array.from(document.querySelectorAll('main a')).find(link=>link.textContent==='Back to NexSuite').click()",
      );
      await waitFor(() =>
        evaluate(
          "/^(Platform|Company) overview$/.test(document.querySelector('h1')?.textContent)",
        ),
      );
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 820,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      assert.ok(
        await evaluate("document.documentElement.scrollWidth <= innerWidth"),
      );
      await screenshot("tablet-" + role.toLowerCase());
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      assert.ok(
        await evaluate("document.documentElement.scrollWidth <= innerWidth"),
      );
      await evaluate("document.querySelector('.ns-mobile-toggle').click()");
      await waitFor(() =>
        evaluate(
          "document.querySelector('.ns-shell').classList.contains('ns-drawer-open')",
        ),
      );
      await screenshot("mobile-" + role.toLowerCase());
      await evaluate(
        "document.querySelector('.ns-mobile-toggle').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
      );
      await waitFor(() =>
        evaluate(
          "!document.querySelector('.ns-shell').classList.contains('ns-drawer-open')",
        ),
      );
    }
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate(
      "document.querySelector('.ns-profile summary').click(); Array.from(document.querySelectorAll('.ns-profile button')).find(button=>button.textContent==='Sign out').click(); Array.from(document.querySelectorAll('dialog button')).find(button=>button.textContent==='Sign out').click()",
    );
    await waitFor(() =>
      evaluate(
        "document.querySelector('h1')?.textContent === 'Sign in to NexSuite'",
      ),
    );
    await screenshot("logout");
    console.log(
      "PASS Edge email login, authenticated landing and logout",
      role,
    );
  } finally {
    socket?.close();
    browser.kill();
  }
}
