import { startReview, verifyBrowser, freePort } from "./browser.mjs";
import runtimePool from "../../apps/api/dist/core/db.js";
import runtime from "../../apps/api/dist/core/identity.js";
import transactions from "../../apps/api/dist/core/tenant-transaction.js";
const { IdentityService } = runtime;
const { runTenantTransaction } = transactions;
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import primitives from "../../apps/api/dist/core/auth-crypto.js";

export async function verifyAuth(
  pool,
  base,
  password,
  tenant,
  runtimePassword,
  otherTenant,
) {
  await pool.query("UPDATE authority.company SET status='ACTIVE' WHERE id=$1", [
    tenant,
  ]);
  const user = (
    await pool.query(
      "INSERT INTO identity.company_user(email,mobile,status) VALUES('local@example.invalid','0000000000','ACTIVE') RETURNING id",
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO identity.membership(tenant_id,user_id,login,status) VALUES($1,$2,'local-user','ACTIVE')",
    [tenant, user],
  );
  const secret = randomBytes(20),
    key = randomBytes(32),
    pass = primitives.opaqueToken();
  const encoded = await primitives.hashPassword(pass);
  assert.match(encoded, /^\$argon2id\$/);
  const credential = (
    await pool.query(
      "INSERT INTO identity.credential(company_user_id,password_hash) VALUES($1,$2) RETURNING id",
      [user, encoded],
    )
  ).rows[0].id;
  await pool.query(
    "INSERT INTO identity.mfa(credential_id,encrypted_secret) VALUES($1,$2)",
    [credential, primitives.sealMfa(secret, key, credential)],
  );

  async function provision(label, realm, role) {
    const password = primitives.opaqueToken(),
      secret = randomBytes(20);
    const encoded = await primitives.hashPassword(password);
    let id;
    if (realm === "platform") {
      const user = (
        await pool.query(
          "INSERT INTO authority.platform_user(email,role) VALUES($1,$2) RETURNING id",
          [label, role],
        )
      ).rows[0];
      id = (
        await pool.query(
          "INSERT INTO identity.credential(platform_user_id,password_hash) VALUES($1,$2) RETURNING id",
          [user.id, encoded],
        )
      ).rows[0].id;
    } else {
      const user = (
        await pool.query(
          "INSERT INTO identity.company_user(email,mobile,status) VALUES($1,'0000000000','ACTIVE') RETURNING id",
          [label + "@local.invalid"],
        )
      ).rows[0];
      await pool.query(
        "INSERT INTO identity.membership(tenant_id,user_id,login,status,role) VALUES($1,$2,$3,'ACTIVE',$4)",
        [tenant, user.id, label, role],
      );
      id = (
        await pool.query(
          "INSERT INTO identity.credential(company_user_id,password_hash) VALUES($1,$2) RETURNING id",
          [user.id, encoded],
        )
      ).rows[0].id;
    }
    await pool.query(
      "INSERT INTO identity.mfa(credential_id,encrypted_secret) VALUES($1,$2)",
      [id, primitives.sealMfa(secret, key, id)],
    );
    const enrollmentCode = primitives.opaqueToken(),
      resetCode = primitives.opaqueToken();
    if (process.argv.includes("--review")) {
      await pool.query(
        "INSERT INTO identity.mfa_enrollment(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')",
        [primitives.digest(enrollmentCode), id],
      );
      await pool.query(
        "INSERT INTO identity.password_reset(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')",
        [primitives.digest(resetCode), id],
      );
    }
    return {
      enrollmentCode,
      resetCode,
      account: {
        realm,
        company: realm === "company" ? "alpha-travels" : "",
        login: label,
        password,
      },
      secret,
    };
  }

  const portServer = createServer();
  await new Promise((resolve) => portServer.listen(0, "127.0.0.1", resolve));
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  const url = new URL(
    "postgres://127.0.0.1:" + base.port + "/" + base.database,
  );
  url.username = "identity_service";
  url.password = password;
  const review = process.argv.includes("--review");
  if (review && !process.stdout.isTTY)
    throw new Error("Run review from a private interactive terminal");
  const reviewPort = review ? 3110 : await freePort();
  const origin =
    review || process.env.NEX_UAT_EDGE
      ? "http://127.0.0.1:" + reviewPort
      : "http://localhost:3000";
  const child = spawn(process.execPath, ["dist/main.js"], {
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      API_PORT: String(port),
      NEX_IDENTITY_DATABASE_URL: url.href,
      NEX_MFA_KEY: key.toString("hex"),
      NEX_WEB_ORIGIN: origin,
    },
  });
  const request = (
    path,
    { method = "GET", body, cookie = "", requestOrigin = origin } = {},
  ) =>
    fetch("http://127.0.0.1:" + port + "/api/v1/auth/" + path, {
      method,
      headers: {
        origin: requestOrigin,
        cookie,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const cookie = (res) =>
    res.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        ready = (await fetch("http://127.0.0.1:" + port + "/api/v1/health")).ok;
      } catch {}
      if (ready) break;
      await delay(100);
    }
    assert.ok(ready, "API startup");

    if (review) {
      const preview = await startReview(port, reviewPort);
      try {
        const profiles = [
          await provision(
            "super-admin@local.invalid",
            "platform",
            "SUPER_ADMIN",
          ),
          await provision("company-admin", "company", "ADMIN"),
          await provision("company-user", "company", "USER"),
        ];
        console.log("Open " + preview.origin + "/login");
        console.log(
          "One-time review fixture. Keep this terminal private. Add each setup key to a TOTP authenticator.",
        );
        for (const { account, secret, enrollmentCode, resetCode } of profiles)
          console.log({
            ...account,
            authenticatorSetupKey: primitives.base32(secret),
            enrollmentCode,
            resetCode,
          });
        await new Promise((resolve) => {
          process.once("SIGINT", resolve);
          process.once("SIGTERM", resolve);
        });
      } finally {
        preview.close();
      }
      return;
    }
    if (process.env.NEX_UAT_EDGE) {
      const preview = await startReview(port, reviewPort);
      try {
        const { account, secret } = await provision(
          "browser-user",
          "company",
          "USER",
        );
        await verifyBrowser(
          process.env.NEX_UAT_EDGE,
          preview.origin,
          account,
          () => primitives.totp(secret, Math.floor(Date.now() / 30000)),
        );
      } finally {
        preview.close();
      }
    }

    const data = {
      realm: "company",
      company: "alpha-travels",
      login: "local-user",
      password: pass,
      code: primitives.totp(secret, Math.floor(Date.now() / 30000)),
    };
    const login = (body = data, requestOrigin = origin) =>
      request("login", { method: "POST", body, requestOrigin });
    assert.equal((await login(data, "http://untrusted.invalid")).status, 401);
    assert.equal((await login({ ...data, code: "invalid" })).status, 401);
    assert.equal((await login({ ...data, company: "beta-tours" })).status, 401);
    const response = await login();
    assert.equal(response.status, 200);
    assert.ok(
      response.headers
        .getSetCookie()
        .every((value) => /HttpOnly; SameSite=Strict/i.test(value)),
    );
    const first = cookie(response);
    assert.equal((await login()).status, 401);
    const context = await request("context", { cookie: first });
    assert.deepEqual(await context.json(), {
      realm: "company",
      company: "alpha-travels",
      role: "USER",
    });

    const runtime = runtimePool.createRolePool({
      ...base,
      user: "tenant_runtime",
      password: runtimePassword,
      max: 1,
    });
    process.env.NEX_IDENTITY_DATABASE_URL = url.href;
    process.env.NEX_MFA_KEY = key.toString("hex");
    const identity = new IdentityService();
    const access = first.match(/nex_access=([A-Za-z0-9_-]+)/)[1];
    try {
      assert.equal(
        await identity.inTenant(
          access,
          runtime,
          async (tx) =>
            (await tx.query("SELECT authority.current_tenant() AS tenant"))
              .rows[0].tenant,
        ),
        tenant,
      );
      await assert.rejects(
        runTenantTransaction(
          runtime,
          { tenantId: otherTenant, sessionToken: access },
          () => Promise.resolve(),
        ),
        /Invalid tenant membership/,
      );
      await pool.query(
        "UPDATE identity.membership SET status='REVOKED' WHERE user_id=$1",
        [user],
      );
      assert.equal((await request("context", { cookie: first })).status, 401);
      await assert.rejects(
        identity.inTenant(access, runtime, () => Promise.resolve()),
      );
      await pool.query(
        "UPDATE identity.membership SET status='ACTIVE' WHERE user_id=$1",
        [user],
      );
      assert.equal(
        (await runtime.query("SELECT authority.current_tenant() AS tenant"))
          .rows[0].tenant,
        null,
      );
    } finally {
      await runtime.end();
      await identity.onModuleDestroy();
    }

    const rotated = await request("refresh", { method: "POST", cookie: first });
    assert.equal(rotated.status, 200);
    assert.equal((await request("context", { cookie: first })).status, 401);
    const second = cookie(rotated);
    assert.equal((await request("context", { cookie: second })).status, 200);
    assert.equal(
      (await request("refresh", { method: "POST", cookie: first })).status,
      401,
    );
    assert.equal((await request("context", { cookie: second })).status, 401);
    console.log(
      "PASS real NestJS login, MFA replay rejection, company selection, CSRF, scoped cookies and refresh-family revocation",
    );

    const platform = (
      await pool.query(
        "INSERT INTO authority.platform_user(email,role) VALUES('review-platform@example.invalid','SUPER_ADMIN') RETURNING id",
      )
    ).rows[0].id;
    const platformCredential = (
      await pool.query(
        "INSERT INTO identity.credential(platform_user_id,password_hash) VALUES($1,$2) RETURNING id",
        [platform, encoded],
      )
    ).rows[0].id;
    const enrollment = primitives.opaqueToken();
    await pool.query(
      "INSERT INTO identity.mfa_enrollment(digest,credential_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '5 minutes')",
      [primitives.digest(enrollment), platformCredential],
    );
    const post = (path, body, cookie = "") =>
      request(path, { method: "POST", body, cookie });
    assert.equal(
      (await post("mfa/enroll", { token: primitives.opaqueToken() })).status,
      401,
    );
    const start = await post("mfa/enroll", { token: enrollment });
    assert.equal(start.status, 200);
    assert.match((await start.json()).secret, /^[A-Z2-7]{32}$/);
    const factor = (
      await pool.query(
        "SELECT pending_secret FROM identity.mfa_enrollment WHERE digest=$1",
        [primitives.digest(enrollment)],
      )
    ).rows[0];
    const factorSecret = primitives.openMfa(
      factor.pending_secret,
      key,
      platformCredential,
    );
    assert.equal(
      (await post("mfa/enroll", { token: enrollment, code: "invalid" })).status,
      401,
    );
    const confirm = await post("mfa/enroll", {
      token: enrollment,
      code: primitives.totp(factorSecret, Math.floor(Date.now() / 30000)),
    });
    assert.equal(confirm.status, 200);
    const { recoveryCodes } = await confirm.json();
    assert.equal(recoveryCodes.length, 8);
    assert.equal((await post("mfa/enroll", { token: enrollment })).status, 401);
    const platformLogin = {
      realm: "platform",
      company: "",
      login: "review-platform@example.invalid",
      password: pass,
      code: recoveryCodes[0],
    };
    const platformSession = await login(platformLogin);
    assert.equal(platformSession.status, 200);
    assert.equal((await login(platformLogin)).status, 401);
    const platformCookie = cookie(platformSession);
    assert.deepEqual(
      await (await request("context", { cookie: platformCookie })).json(),
      { realm: "platform", company: null, role: "SUPER_ADMIN" },
    );
    await pool.query(
      "UPDATE authority.platform_user SET status='DISABLED' WHERE id=$1",
      [platform],
    );
    assert.equal(
      (await request("context", { cookie: platformCookie })).status,
      401,
    );
    assert.equal(
      (await login({ ...platformLogin, code: recoveryCodes[7] })).status,
      401,
    );
    await pool.query(
      "UPDATE authority.platform_user SET status='ACTIVE' WHERE id=$1",
      [platform],
    );
    const replacement = primitives.opaqueToken();
    assert.equal(
      (
        await post(
          "password/change",
          { current: pass, password: replacement },
          platformCookie,
        )
      ).status,
      204,
    );
    assert.equal(
      (await request("context", { cookie: platformCookie })).status,
      401,
    );
    const reset = primitives.opaqueToken(),
      expired = primitives.opaqueToken();
    await pool.query(
      "INSERT INTO identity.password_reset(digest,credential_id,expires_at) VALUES ($1,$3,clock_timestamp()+interval '5 minutes'),($2,$3,clock_timestamp()-interval '1 second')",
      [
        primitives.digest(reset),
        primitives.digest(expired),
        platformCredential,
      ],
    );
    assert.equal(
      (await post("password/reset", { token: expired, password: pass })).status,
      401,
    );
    const races = await Promise.all(
      Array.from({ length: 2 }, () =>
        post("password/reset", { token: reset, password: pass }),
      ),
    );
    assert.deepEqual(races.map((r) => r.status).sort(), [204, 401]);
    const resumed = await login({ ...platformLogin, code: recoveryCodes[1] });
    assert.equal(resumed.status, 200);
    assert.equal((await post("logout", {}, cookie(resumed))).status, 204);
    assert.equal(
      (await request("context", { cookie: cookie(resumed) })).status,
      401,
    );
    console.log(
      "PASS platform MFA enrollment, single-use recovery, password change, reset race, and logout",
    );

    const adminFixture = await provision(
      "admin-verification",
      "company",
      "ADMIN",
    );
    const adminData = {
      ...adminFixture.account,
      code: primitives.totp(
        adminFixture.secret,
        Math.floor(Date.now() / 30000),
      ),
    };
    const adminSession = await login(adminData);
    assert.equal(adminSession.status, 200);
    const adminCookie = cookie(adminSession);
    assert.deepEqual(
      await (await request("context", { cookie: adminCookie })).json(),
      { realm: "company", company: "alpha-travels", role: "ADMIN" },
    );
    const adminAccess = adminCookie.match(/nex_access=([A-Za-z0-9_-]+)/)[1];
    await pool.query(
      "UPDATE identity.session SET idle_expires_at=clock_timestamp()-interval '1 second' WHERE digest=$1",
      [primitives.digest(adminAccess)],
    );
    assert.equal(
      (await request("context", { cookie: adminCookie })).status,
      401,
    );
    assert.equal((await post("refresh", {}, adminCookie)).status, 401);

    const limited = await provision("limited-verification", "company", "USER");
    const limitedData = {
      ...limited.account,
      code: primitives.totp(limited.secret, Math.floor(Date.now() / 30000)),
    };
    const badKnown = await login({
      ...limitedData,
      password: "incorrect-password",
    });
    const badUnknown = await login({
      ...limitedData,
      login: "unknown-verification",
      password: "incorrect-password",
    });
    assert.equal(badKnown.status, 401);
    assert.deepEqual(await badKnown.json(), await badUnknown.json());
    for (let i = 0; i < 4; i++)
      assert.equal(
        (await login({ ...limitedData, password: "incorrect-password" }))
          .status,
        401,
      );
    assert.equal((await login(limitedData)).status, 401);
    console.log(
      "PASS company administrator, session expiry, generic failures, and login throttling",
    );
  } finally {
    child.kill();
  }
}
