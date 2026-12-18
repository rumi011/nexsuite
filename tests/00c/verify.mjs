import os from "node:os";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import Redis from "ioredis";
import { pocClient } from "../00b/poc-client.mjs";
import { tenantTransaction, postBooking } from "../00b/tenant-transaction.ts";
import { accessGuard } from "./access.ts";
import { quota } from "./quota.ts";
import { grants } from "./fixture.mjs";
export { setup } from "./fixture.mjs";

export async function verifyLicense(
  config,
  a,
  b,
  { maker, checker },
  stopDatabase,
  databaseContainer,
) {
  const pass = randomBytes(32).toString("hex");
  const docker = (...args) =>
    execFileSync("docker", args, {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, REDISCLI_AUTH: pass },
    }).trim();
  let container = docker(
    "run",
    "--rm",
    "-d",
    "--memory",
    "128m",
    "-p",
    "127.0.0.1::6379",
    "-e",
    "REDISCLI_AUTH",
    "redis:7.4.8-alpine",
    "sh",
    "-ec",
    'umask 077; printf "requirepass %s\\n" "$REDISCLI_AUTH" >/tmp/redis.conf; chown redis:redis /tmp/redis.conf; exec docker-entrypoint.sh redis-server /tmp/redis.conf --maxmemory 32mb --maxmemory-policy allkeys-lru --save ""',
  );
  const redis = new Redis({
    host: "127.0.0.1",
    port: Number(docker("port", container, "6379/tcp").split(":").at(-1)),
    password: pass,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: 350,
    retryStrategy: () => 100,
  });
  redis.on("error", () => {});
  // Observe the pg error before the Prisma adapter translates it. No SQL,
  // connection strings, error messages or query parameters enter the log.
  class AuthorityPool extends Pool {
    async query(...args) {
      try {
        return await super.query(...args);
      } catch (error) {
        const message = String(error.message);
        let category = "unclassified";
        if (/timeout exceeded when trying to connect/i.test(message)) {
          category = "pool-wait-timeout";
        } else if (/timeout expired|connection timeout/i.test(message)) {
          category = "connection-timeout";
        } else if (
          /^[A-Z0-9]{5}$|^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE)$/.test(
            error.code ?? "",
          )
        ) {
          category = error.code;
        }
        console.error(
          "pg authority query failure",
          JSON.stringify({
            category,
            connections: this.totalCount,
            idle: this.idleCount,
            waiting: this.waitingCount,
          }),
        );
        throw error;
      }
    }
  }
  const db = pocClient(config("tenant_runtime"), 4, AuthorityPool);
  const platform = new Pool(config("platform_service"));
  platform.on("error", () => {});
  const guard = accessGuard(db, redis, randomBytes(32));
  const token = (
    ctx,
    action = "travel.booking.read",
    record = ctx.record,
    fields = ["name"],
  ) => ({ action, record, fields });
  const read = (ctx, action, record, fields) =>
    guard.read(ctx, token(ctx, action, record, fields));
  const versions = new Map([
    [a.tenant, 1],
    [b.tenant, 1],
  ]);
  const propose = async (
    ctx,
    body,
    expected = versions.get(ctx.tenant),
    id = randomUUID(),
  ) => {
    await platform.query("SELECT authority.propose($1,$2,$3,$4,$5,$6)", [
      maker,
      id,
      ctx.tenant,
      expected,
      "synthetic verification",
      body,
    ]);
    return id;
  };
  const approve = async (ctx, id, client = platform) => {
    const { rows } = await client.query(
      "SELECT authority.approve($1,$2) AS version",
      [checker, id],
    );
    versions.set(ctx.tenant, rows[0].version);
    return rows[0].version;
  };
  const apply = async (ctx, body) => {
    const id = await propose(ctx, body);
    await approve(ctx, id);
    return id;
  };
  const renew = (ctx, starts, ends, grace, extra = {}) => ({
    kind: "renew",
    contract: ctx.contract,
    starts,
    ends,
    grace,
    grants,
    limit: 2,
    ...extra,
  });
  const now = async () =>
    Number(
      (
        await platform.query(
          "SELECT extract(epoch from clock_timestamp())*1000 AS n",
        )
      ).rows[0].n,
    );
  const iso = (n) => new Date(n).toISOString();
  const until = async (n) => {
    await platform.query(
      "SELECT pg_sleep(greatest(0,($1::numeric-extract(epoch FROM clock_timestamp())*1000)/1000)::float8)",
      [n],
    );
  };
  const deny = (operation, code) =>
    assert.rejects(
      operation,
      (e) =>
        e.message === code &&
        e.status ===
          (code === "AUTHORITY_UNAVAILABLE"
            ? 503
            : code === "QUOTA_EXCEEDED"
              ? 409
              : 403),
    );
  const check = async (label, fn) => {
    await fn();
    console.log("PASS", label);
  };
  const write = (ctx, id = randomUUID()) =>
    guard.write(ctx, token(ctx, "travel.booking.post"), (tx) =>
      postBooking(tx, ctx.tenant, { id, seat: ctx.seat, amount: "5.00" }),
    );
  const count = (ctx) => tenantTransaction(db, ctx, (tx) => tx.booking.count());
  const lockWait = async () => {
    for (let i = 0; i < 100; i++) {
      if (
        (
          await platform.query(
            "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=1001 AND NOT granted LIMIT 1",
          )
        ).rowCount
      )
        return;
      await delay(8);
    }
    throw new Error("Missing lock waiter");
  };
  let warmP95;
  try {
    for (let i = 0; redis.status !== "ready" && i < 80; i++) await delay(50);
    assert.equal(await redis.ping(), "PONG");
    await check(
      "Exact PostgreSQL microsecond vectors use the same state function as live decisions",
      async () => {
        const { rows } =
          await platform.query(`WITH base AS(SELECT timestamptz '2031-01-01 00:00:00+00' AS t)
 SELECT offset_us,authority.license_state(t+offset_us*interval '1 microsecond',NULL,NULL,t,t+interval '10 microseconds',t+interval '20 microseconds',false,false,NULL,true) state
 FROM base,unnest(ARRAY[-1,0,1,9,10,11,19,20,21]) offset_us ORDER BY offset_us`);
        assert.deepEqual(
          rows.map((r) => r.state),
          [
            "SCHEDULED",
            "ACTIVE",
            "ACTIVE",
            "ACTIVE",
            "GRACE",
            "GRACE",
            "GRACE",
            "EXPIRED",
            "EXPIRED",
          ],
        );
        const hosted =
          await platform.query(`WITH base AS(SELECT timestamptz '2031-01-01 00:00:00+00' AS t)
 SELECT offset_us,authority.license_state(t+offset_us*interval '1 microsecond',NULL,NULL,t,NULL,NULL,false,false,t+interval '10 microseconds',false) state
 FROM base,unnest(ARRAY[0,9,10,11]) offset_us ORDER BY offset_us`);
        assert.deepEqual(
          hosted.rows.map((r) => r.state),
          ["ACTIVE", "ACTIVE", "EXPIRED", "EXPIRED"],
        );
      },
    );
    const n = await now();
    const longTerm = renew(a, iso(n - 1000), iso(n + 3600000), null, {
      payment: "local-receipt-1",
    });
    await check(
      "Pending, independent approval, payment dedupe, immutable intervals, prerequisite checks and audit/outbox",
      async () => {
        await deny(read(a), "FEATURE_NOT_LICENSED");
        const rid = await propose(a, longTerm);
        await deny(read(a), "FEATURE_NOT_LICENSED");
        await assert.rejects(
          platform.query("SELECT authority.approve($1,$2)", [maker, rid]),
          { code: "P0002" },
        );
        await approve(a, rid);
        assert.equal(await approve(a, rid), 2);
        assert.equal(await propose(a, longTerm, 1, rid), rid);
        await assert.rejects(propose(a, longTerm), { code: "23505" });
        const duplicate = await propose(a, { ...longTerm, payment: "another" });
        await assert.rejects(approve(a, duplicate), { code: "23P01" });
        const bad = await propose(a, {
          ...longTerm,
          payment: "bad",
          grants: ["travel.booking.post"],
        });
        await assert.rejects(approve(a, bad), /dependencies/);
        const missingEnd = await propose(b, renew(b, iso(n), null, null));
        await assert.rejects(approve(b, missingEnd), /perpetual/);
        const stale = await propose(a, { kind: "suspend" }, 1);
        await assert.rejects(approve(a, stale), /stale version/);
        for (const table of ["change_audit", "change_outbox"])
          assert.equal(
            (
              await platform.query(
                "SELECT count(*)::int n FROM authority." + table,
              )
            ).rows[0].n,
            1,
          );
      },
    );
    await check(
      "Granular entitlements, explicit user deny, role revoke, membership revoke and live scope",
      async () => {
        const initial = await read(a);
        assert.equal(initial.source, "database");
        await tenantTransaction(db, b, async (tx) => {
          const [scoped] =
            await tx.$queryRaw`SELECT f->>'tenant' AS tenant FROM authority.read_authority(${a.session},${a.tenant}::uuid,'travel.booking.read',${a.record}::uuid,false)`;
          assert.equal(scoped.tenant, a.tenant);
          const [restored] =
            await tx.$queryRaw`SELECT authority.current_tenant() AS tenant`;
          assert.equal(restored.tenant, b.tenant);
        });
        assert.equal((await read(a)).source, "cache");
        await deny(read({ ...a, tenant: b.tenant }), "ACTION_FORBIDDEN");
        await deny(read(a, "unknown.action"), "ACTION_FORBIDDEN");
        await deny(read(a, undefined, a.foreignBranch), "ACTION_FORBIDDEN");
        await deny(read(a, undefined, b.record), "ACTION_FORBIDDEN");
        await deny(
          read(a, undefined, a.record, ["salary"]),
          "ACTION_FORBIDDEN",
        );
        for (const principal of [a.actor, "agent"]) {
          await apply(a, {
            kind: "role",
            principal,
            action: "travel.booking.read",
            allow: false,
          });
          await deny(read(a), "ACTION_FORBIDDEN");
          await apply(a, {
            kind: "role",
            principal,
            action: "travel.booking.read",
            allow: true,
          });
          assert.equal((await read(a)).state, "ACTIVE");
        }
        await apply(a, { kind: "membership", actor: a.actor, active: false });
        await deny(read(a), "ACTION_FORBIDDEN");
        await apply(a, { kind: "membership", actor: a.actor, active: true });
        assert.equal((await read(a)).state, "ACTIVE");
        await apply(a, { kind: "scope", record: a.record, branch: "south" });
        await deny(read(a), "ACTION_FORBIDDEN");
        await apply(a, { kind: "scope", record: a.record, branch: "north" });
      },
    );
    await check(
      "Concurrent quota reservations, idempotent conversion, release and expiry",
      async () => {
        const claim = (id, qty, op, ttl) =>
          quota(guard, a, a.record, id, qty, op, ttl);
        const ids = [randomUUID(), randomUUID()];
        const attempts = await Promise.allSettled(
          ids.map((id) => claim(id, 2, "reserve")),
        );
        assert.equal(
          attempts.filter((x) => x.status === "fulfilled").length,
          1,
        );
        assert.equal(
          attempts.find((x) => x.status === "rejected").reason.message,
          "QUOTA_EXCEEDED",
        );
        const win = ids[attempts.findIndex((x) => x.status === "fulfilled")];
        assert.equal(await claim(win, 2, "reserve"), "reserved");
        assert.equal(await claim(win, 2, "release"), "released");
        assert.equal(await claim(win, 2, "release"), "released");
        const exp = randomUUID();
        await claim(exp, 2, "reserve", 1);
        await delay(1050);
        const used = randomUUID();
        await claim(used, 1, "reserve");
        assert.equal(await claim(exp, 2, "consume"), "expired");
        assert.equal(await claim(used, 1, "consume"), "used");
        assert.equal(await claim(used, 1, "consume"), "used");
      },
    );
    await check(
      "Shared write first and exclusive revoke first serialize on namespace 1001",
      async () => {
        const suspend = await propose(a, { kind: "suspend" });
        let release, entered;
        const gate = new Promise((r) => (release = r)),
          inside = new Promise((r) => (entered = r));
        const first = guard.write(
          a,
          token(a, "travel.booking.post"),
          async (tx) => {
            entered();
            await gate;
            return postBooking(tx, a.tenant, {
              id: randomUUID(),
              seat: a.seat,
              amount: "1.00",
            });
          },
        );
        await inside;
        const revoke = approve(a, suspend);
        try {
          await lockWait();
        } finally {
          release();
        }
        await first;
        await revoke;
        await deny(write(a), "LICENSE_SUSPENDED");
        await apply(a, { kind: "lift" });
        const controller = await platform.connect();
        try {
          await controller.query("BEGIN");
          await approve(a, await propose(a, { kind: "suspend" }), controller);
          const subsequent = deny(write(a), "LICENSE_SUSPENDED");
          await lockWait();
          await controller.query("COMMIT");
          await subsequent;
        } finally {
          await controller.query("ROLLBACK");
          controller.release();
        }
        assert.equal(await count(a), 1);
        await apply(a, { kind: "lift" });
      },
    );
    await check(
      "Cold rebuild and warm hit timings for the access guard alone",
      async () => {
        const sample = await read(a);
        for (const cold of [true, false]) {
          const times = [];
          const cpu = os.cpus().map((c) => c.times);
          const processCpu = process.cpuUsage();
          const wall = performance.now();
          for (let i = 0; i < 60; i++) {
            if (cold) await redis.del(sample.key);
            const start = performance.now();
            const decision = await read(a);
            times.push(performance.now() - start);
            assert.equal(decision.source, cold ? "database" : "cache");
          }
          const elapsed = performance.now() - wall;
          const cpuDelta = os
            .cpus()
            .map((c, i) =>
              Object.fromEntries(
                Object.entries(c.times).map(([k, v]) => [k, v - cpu[i][k]]),
              ),
            );
          const idle = cpuDelta.reduce((s, c) => s + c.idle, 0),
            total = cpuDelta.reduce(
              (s, c) => s + Object.values(c).reduce((x, y) => x + y, 0),
              0,
            );
          const usage = process.cpuUsage(processCpu);
          times.sort((x, y) => x - y);
          if (!cold) warmP95 = times[56];
          console.log(
            JSON.stringify({
              cache: cold ? "cold" : "warm",
              samples: times.length,
              throughputPerSecond: +(60000 / elapsed).toFixed(1),
              hitRatio: cold ? 0 : 1,
              hostCpuPercent: +(100 * (1 - idle / total)).toFixed(1),
              processCpuPercent: +(
                (usage.user + usage.system) /
                (10 * elapsed)
              ).toFixed(1),
              freeMiB: Math.round(os.freemem() / 1048576),
              rssMiB: Math.round(process.memoryUsage().rss / 1048576),
              p50ms: +times[29].toFixed(2),
              p95ms: +times[56].toFixed(2),
              p99ms: +times[59].toFixed(2),
            }),
          );
        }
      },
    );
    if (process.env.NEX_PROFILE_GUARD === "1") {
      const pool = new Pool({ ...config("tenant_runtime"), max: 4 });
      const samples = {
        acquire: [],
        roundtrip: [],
        redis: [],
        transaction: [],
        dbExecution: [],
      };
      try {
        for (let i = 0; i < 20; i++) {
          let start = performance.now();
          const c = await pool.connect();
          samples.acquire.push(performance.now() - start);
          try {
            start = performance.now();
            await c.query("SELECT 1");
            samples.roundtrip.push(performance.now() - start);
            await c.query("BEGIN");
            await c.query(
              "SELECT set_config('nex.tenant',$1,true),set_config('nex.session',$2,true)",
              [a.tenant, a.session],
            );
            const plan = await c.query(
              "EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT authority.facts($1,$2)",
              ["travel.booking.read", a.record],
            );
            samples.dbExecution.push(
              plan.rows[0]["QUERY PLAN"][0]["Execution Time"],
            );
            await c.query("ROLLBACK");
          } finally {
            c.release();
          }
          start = performance.now();
          await redis.ping();
          samples.redis.push(performance.now() - start);
          start = performance.now();
          await tenantTransaction(db, a, (tx) => tx.$queryRaw`SELECT 1`);
          samples.transaction.push(performance.now() - start);
        }
        console.log(
          "PROFILE p95ms",
          JSON.stringify(
            Object.fromEntries(
              Object.entries(samples).map(([k, v]) => [
                k,
                +v.sort((x, y) => x - y)[18].toFixed(2),
              ]),
            ),
          ),
        );
        console.log(
          "PROFILE resources",
          docker(
            "stats",
            "--no-stream",
            "--format",
            "{{.Name}} {{.CPUPerc}} {{.MemUsage}}",
            container,
            databaseContainer,
          ),
        );
      } finally {
        await pool.end();
      }
    }
    await check(
      "Future trial, renewal, snapshot downgrade, live expiry during posting, grace and owner history",
      async () => {
        const base = await now(),
          start = base + 900,
          end = start + 2200,
          expiry = end + 1800,
          grace = expiry + 2500;
        await apply(b, renew(b, iso(start), iso(end), null, { trial: true }));
        const downgrade = grants.filter((x) => x !== "travel.booking.export");
        await apply(
          b,
          renew(b, iso(end), iso(expiry), iso(grace), {
            grants: downgrade,
            limit: 0,
          }),
        );
        await deny(read(b), "FEATURE_NOT_LICENSED");
        await until(start);
        assert.equal((await read(b)).state, "TRIAL");
        const old = await read(b, "travel.booking.export");
        assert.ok(old.deadline <= end);
        assert.ok((await redis.pttl(old.key)) <= end - (await now()) + 10);
        const res = randomUUID();
        await quota(guard, b, b.record, res, 1, "reserve");
        await quota(guard, b, b.record, res, 1, "consume");
        await until(end);
        assert.equal((await read(b)).state, "ACTIVE");
        await deny(read(b, "travel.booking.export"), "FEATURE_NOT_LICENSED");
        await deny(
          quota(guard, b, b.record, randomUUID(), 1, "reserve"),
          "QUOTA_EXCEEDED",
        );
        await deny(
          guard.write(b, token(b, "travel.booking.post"), async (tx) => {
            await postBooking(tx, b.tenant, {
              id: randomUUID(),
              seat: b.seat,
              amount: "1.00",
            });
            await tx.$executeRaw`SELECT pg_sleep(greatest(0,(${expiry}::numeric-extract(epoch FROM clock_timestamp())*1000)/1000)::float8)`;
          }),
          "LICENSE_GRACE_READ_ONLY",
        );
        assert.equal(await count(b), 0);
        assert.equal((await read(b)).state, "GRACE");
        await deny(
          read(b, "finance.payment.settle"),
          "LICENSE_GRACE_READ_ONLY",
        );
        await apply(b, {
          kind: "exception",
          actor: b.actor,
          record: b.record,
          action: "finance.payment.settle",
          starts: iso(expiry),
          ends: iso(grace),
        });
        assert.equal((await read(b, "finance.payment.settle")).state, "GRACE");
        await deny(
          read(b, "finance.payment.settle", b.other),
          "LICENSE_GRACE_READ_ONLY",
        );
        await until(grace);
        await deny(write(b), "LICENSE_EXPIRED");
        assert.equal((await read(b)).state, "EXPIRED");
        await deny(read({ ...b, session: b.staff }), "LICENSE_EXPIRED");
        await deny(read(b, undefined, b.other), "LICENSE_EXPIRED");
      },
    );
    await check(
      "Lapse, cancellation at paid end, perpetual hosting lapse and closed priority",
      async () => {
        const base = await now(),
          start = base + 500,
          end = base + 1600;
        const term = await apply(
          b,
          renew(b, iso(start), iso(end), iso(end + 10000)),
        );
        assert.equal((await read(b)).state, "EXPIRED");
        await apply(b, { kind: "cancel", term });
        await until(start);
        assert.equal((await read(b)).state, "ACTIVE");
        await until(end);
        assert.equal((await read(b)).state, "EXPIRED");
        const p = await now();
        await apply(b, renew(b, iso(p), null, null, { contract: b.perpetual }));
        assert.equal((await read(b)).state, "ACTIVE");
        await apply(b, { kind: "suspend" });
        await deny(read(b), "LICENSE_SUSPENDED");
        await apply(b, { kind: "close" });
        await deny(read(b), "LICENSE_CLOSED");
      },
    );
    await check(
      "Redis outage reconstructs live permissions, primary outage denies even with a warm entry",
      async () => {
        const warm = await read(a);
        assert.ok(await redis.exists(warm.key));
        // Pause only this disposable cache, then restore it without clearing its contents.
        docker("pause", container);
        try {
          assert.equal((await read(a)).source, "database");
          await apply(a, {
            kind: "role",
            principal: "agent",
            action: "travel.booking.post",
            allow: false,
          });
          await deny(read(a, "travel.booking.post"), "ACTION_FORBIDDEN");
        } finally {
          docker("unpause", container);
        }
        const restored = await read(a);
        assert.equal((await read(a)).source, "cache");
        assert.ok(await redis.exists(restored.key));
        stopDatabase();
        await deny(read(a), "AUTHORITY_UNAVAILABLE");
        await deny(write(a), "AUTHORITY_UNAVAILABLE");
      },
    );
    assert.ok(warmP95 <= 50, "D14 warm guard p95 exceeded 50 ms: " + warmP95);
  } finally {
    redis.disconnect();
    await Promise.all([db.$disconnect(), platform.end()]);
    docker("stop", container);
  }
}
