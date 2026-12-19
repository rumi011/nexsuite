import { ownedDockerRun } from "./docker-run.ts";
import { Queue } from "bullmq";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import Redis from "ioredis";
import { Client, Pool } from "pg";
import {
  computeBlindIndex,
  CryptoError,
  decryptSensitiveField,
  encryptSensitiveField,
  rotateSensitiveField,
} from "./crypto.ts";
import { OutboxRelay, createTenantWorker } from "./outbox-relay.ts";
import { runPitrDrill } from "./pitr-drill.ts";
import { TenantSseServer } from "./sse.ts";
import {
  createSignedObjectUrl,
  extractTrustedHost,
  verifySignedObjectUrl,
} from "./storage-brand.ts";

const secret = () => randomBytes(32).toString("hex");
const bootstrap = secret();
const cachePass = secret();
const queuePass = secret();
const roles = [
  "identity_service",
  "platform_service",
  "billing_service",
  "tenant_runtime",
  "tenant_worker",
  "outbox_dispatcher",
];
const passwords = Object.fromEntries(roles.map((r) => [r, secret()]));
const id = randomUUID();
const pgName = `nexsuite-00d-pg-${id}`;
const cacheName = `nexsuite-00d-cache-${id}`;
const queueName = `nexsuite-00d-queue-${id}`;
const queueVol = `nexsuite-00d-qvol-${id}`;

const docker = (envExtra, ...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...envExtra },
  }).trim();

const check = async (label, fn) => {
  await fn();
  console.log("PASS", label);
};

const owned = ownedDockerRun(id, (...args) => docker({}, ...args));

try {
  owned.volume(queueVol);
  docker(
    { POSTGRES_PASSWORD: bootstrap },
    "run",
    "-d",
    "--label",
    owned.label,
    "--name",
    pgName,
    "--memory",
    "384m",
    "--tmpfs",
    "/var/lib/postgresql/data",
    "-e",
    "POSTGRES_PASSWORD",
    "-p",
    "127.0.0.1::5432",
    "postgres:17.9-alpine",
  );

  docker(
    { REDISCLI_AUTH: cachePass },
    "run",
    "-d",
    "--label",
    owned.label,
    "--name",
    cacheName,
    "--memory",
    "128m",
    "-e",
    "REDISCLI_AUTH",
    "-p",
    "127.0.0.1::6379",
    "redis:7.4.8-alpine",
    "sh",
    "-ec",
    'umask 077; printf "requirepass %s\\n" "$REDISCLI_AUTH" >/tmp/redis.conf; chown redis:redis /tmp/redis.conf; exec docker-entrypoint.sh redis-server /tmp/redis.conf --maxmemory 32mb --maxmemory-policy allkeys-lru --appendonly no --save ""',
  );

  const startQueueContainer = () => {
    return docker(
      { REDISCLI_AUTH: queuePass },
      "run",
      "-d",
      "--label",
      owned.label,
      "--name",
      queueName,
      "--memory",
      "128m",
      "-e",
      "REDISCLI_AUTH",
      "-v",
      `${queueVol}:/data`,
      "-p",
      "127.0.0.1::6379",
      "redis:7.4.8-alpine",
      "sh",
      "-ec",
      'umask 077; printf "requirepass %s\\n" "$REDISCLI_AUTH" >/tmp/redis.conf; chown redis:redis /tmp/redis.conf; exec docker-entrypoint.sh redis-server /tmp/redis.conf --maxmemory 64mb --maxmemory-policy noeviction --appendonly yes --save ""',
    );
  };
  const firstQueue = startQueueContainer();

  const pgPort = Number(
    docker({}, "port", pgName, "5432/tcp").split(":").at(-1),
  );
  const cachePort = Number(
    docker({}, "port", cacheName, "6379/tcp").split(":").at(-1),
  );
  const getQueuePort = () =>
    Number(docker({}, "port", queueName, "6379/tcp").split(":").at(-1));

  for (let i = 0; ; i++) {
    try {
      docker({}, "exec", pgName, "pg_isready", "-h", "127.0.0.1");
      break;
    } catch (e) {
      if (i === 60) throw e;
      await delay(250);
    }
  }

  const basePg = {
    host: "127.0.0.1",
    port: pgPort,
    database: "postgres",
    connectionTimeoutMillis: 3000,
  };

  const a = {
    tenant: randomUUID(),
    session: secret(),
    actor: randomUUID(),
    contract: randomUUID(),
    record: randomUUID(),
    seat: randomUUID(),
  };
  const b = {
    tenant: randomUUID(),
    session: secret(),
    actor: randomUUID(),
    contract: randomUUID(),
    record: randomUUID(),
    seat: randomUUID(),
  };

  const admin = new Client({
    ...basePg,
    user: "postgres",
    password: bootstrap,
  });
  await admin.connect();
  try {
    await admin.query("BEGIN");
    await admin.query(
      "REVOKE ALL ON DATABASE postgres FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC",
    );
    for (const role of roles) {
      await admin.query(
        `CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${passwords[role]}'`,
      );
      await admin.query(`GRANT CONNECT ON DATABASE postgres TO ${role}`);
    }
    await admin.query(
      "CREATE ROLE migration_role NOLOGIN NOINHERIT; CREATE ROLE backup_role NOLOGIN NOINHERIT; GRANT CREATE ON DATABASE postgres TO migration_role; ALTER SCHEMA public OWNER TO migration_role; SET LOCAL ROLE migration_role",
    );
    await admin.query("CREATE EXTENSION btree_gist");
    for (const rel of [
      "../../infra/postgres/00b/schema.sql",
      "../../infra/postgres/migrations/007_license_state.sql",
      "../../infra/postgres/00c/license.sql",
      "../../infra/postgres/00c/changes.sql",
      "../../infra/postgres/00d/outbox_identity.sql",
    ]) {
      await admin.query(await readFile(new URL(rel, import.meta.url), "utf8"));
    }
    await admin.query("RESET ROLE");

    const grants = [
      "travel",
      "travel.booking",
      "travel.booking.read",
      "travel.booking.post",
    ];
    for (const ctx of [a, b]) {
      await admin.query("INSERT INTO authority.company VALUES ($1)", [
        ctx.tenant,
      ]);
      await admin.query(
        "INSERT INTO authority.access_control(tenant) VALUES ($1)",
        [ctx.tenant],
      );
      await admin.query(
        "INSERT INTO authority.session_grant VALUES (sha256(convert_to($1,'UTF8')), $2, true, now() + interval '1 hour')",
        [ctx.session, ctx.tenant],
      );
      await admin.query(
        "INSERT INTO authority.contract VALUES ($1, $2, 'plan.v1', false, false, NULL, NULL, true)",
        [ctx.tenant, ctx.contract],
      );
      const snap = randomUUID();
      await admin.query(
        "INSERT INTO authority.snapshot VALUES ($1, $2, $3, 10)",
        [ctx.tenant, snap, grants],
      );
      await admin.query(
        "INSERT INTO authority.term VALUES ($1, $2, $3, $4, clock_timestamp() - interval '1 minute', clock_timestamp() + interval '1 hour', NULL, false, false)",
        [ctx.tenant, randomUUID(), ctx.contract, snap],
      );
      await admin.query(
        "INSERT INTO authority.member_policy(tenant, actor, session_digest, role_name, owner_access, branch, fields) VALUES ($1, $2, sha256(convert_to($3,'UTF8')), 'agent', true, 'north', ARRAY['name'])",
        [ctx.tenant, ctx.actor, ctx.session],
      );
      await admin.query(
        "INSERT INTO authority.permission VALUES ($1, 'agent', 'travel.booking.post', true), ($1, 'agent', 'travel.booking.read', true)",
        [ctx.tenant],
      );
      await admin.query(
        "INSERT INTO authority.record_scope VALUES ($1, $2, 'north', false)",
        [ctx.tenant, ctx.record],
      );
      await admin.query("INSERT INTO public.seat VALUES ($1, $2, 20)", [
        ctx.tenant,
        ctx.seat,
      ]);
    }
    await admin.query(
      "INSERT INTO authority.tenant_domain VALUES ('erp.alpha.test', $1, true, true, true), ('pending.alpha.test', $1, false, false, false), ('erp.beta.test', $2, true, true, true)",
      [a.tenant, b.tenant],
    );
    await admin.query(
      "INSERT INTO authority.tenant_branding VALUES ($1, 'Alpha Travels', '#1D4ED8', true, false), ($2, 'Beta Tours', '#047857', false, true)",
      [a.tenant, b.tenant],
    );
    await admin.query("COMMIT");
  } finally {
    await admin.end();
  }

  const runtimePool = new Pool({
    ...basePg,
    user: "tenant_runtime",
    password: passwords.tenant_runtime,
    max: 6,
  });
  const dispatcherPool = new Pool({
    ...basePg,
    user: "outbox_dispatcher",
    password: passwords.outbox_dispatcher,
    max: 3,
  });
  const workerPool = new Pool({
    ...basePg,
    user: "tenant_worker",
    password: passwords.tenant_worker,
    max: 4,
  });

  const cacheRedis = new Redis({
    host: "127.0.0.1",
    port: cachePort,
    password: cachePass,
    maxRetriesPerRequest: null,
  });
  const queueRedis = new Redis({
    host: "127.0.0.1",
    port: getQueuePort(),
    password: queuePass,
    maxRetriesPerRequest: null,
  });

  let relay, worker;
  const sseServer = new TenantSseServer(runtimePool, 5);
  const ssePort = await sseServer.listen();

  try {
    await check(
      "Separate Redis Cache (allkeys-lru) and Redis Queue (noeviction, AOF) verified",
      async () => {
        const [, cPolicy] = await cacheRedis.config("GET", "maxmemory-policy");
        const [, cAof] = await cacheRedis.config("GET", "appendonly");
        const [, qPolicy] = await queueRedis.config("GET", "maxmemory-policy");
        const [, qAof] = await queueRedis.config("GET", "appendonly");
        assert.equal(cPolicy, "allkeys-lru");
        assert.equal(cAof, "no");
        assert.equal(qPolicy, "noeviction");
        assert.equal(qAof, "yes");
      },
    );

    const insertBookingWithOutbox = async (ctx, bookingId) => {
      const client = await runtimePool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT set_config('nex.tenant', $1, true), set_config('nex.session', $2, true)",
          [ctx.tenant, ctx.session],
        );
        await client.query(
          "INSERT INTO public.booking VALUES ($1, $2, $3, 25.00)",
          [ctx.tenant, bookingId, ctx.seat],
        );
        await client.query("INSERT INTO public.voucher VALUES ($1, $2)", [
          ctx.tenant,
          bookingId,
        ]);
        await client.query(
          "INSERT INTO public.entry VALUES ($1, $2, 'debit', 25.00), ($1, $2, 'credit', 25.00)",
          [ctx.tenant, bookingId],
        );
        const out = await client.query(
          "INSERT INTO public.outbox (tenant, id) VALUES ($1, $2) RETURNING event",
          [ctx.tenant, bookingId],
        );
        await client.query("COMMIT");
        return out.rows[0].event;
      } finally {
        client.release();
      }
    };

    const metaMap = new Map();
    const sideEffects = new Map();
    const deniedEvents = [];

    relay = new OutboxRelay(dispatcherPool, queueRedis);
    worker = createTenantWorker(workerPool, queueRedis, {
      onSideEffect: (job) => {
        sideEffects.set(job.eventId, (sideEffects.get(job.eventId) ?? 0) + 1);
      },
      onSseHint: (hint) => sseServer.publishHint(hint),
      onDenied: (job, code) =>
        deniedEvents.push({ eventId: job.eventId, code }),
    });
    worker.on("failed", (job, err) => {
      console.error("WORKER_FAILED", job?.id, err);
    });

    await check(
      "Durable outbox relay, isolated BullMQ worker, idempotent receipt and cache eviction independence",
      async () => {
        const b1 = randomUUID();
        const ev1 = await insertBookingWithOutbox(a, b1);
        metaMap.set(ev1, {
          actorId: a.actor,
          actionCode: "travel.booking.post",
          recordId: a.record,
        });

        // Dispatcher cannot read booking/identity tables
        await assert.rejects(
          dispatcherPool.query("SELECT * FROM public.booking"),
          { code: "42501" },
        );

        await cacheRedis.set("perm:v1:ephemeral", "1");
        await cacheRedis.flushdb();

        const { claimed } = await relay.pollOnce((eid) => metaMap.get(eid));
        assert.equal(claimed, 1);

        for (let i = 0; i < 40 && (sideEffects.get(ev1) ?? 0) === 0; i++) {
          await delay(50);
        }
        assert.equal(sideEffects.get(ev1), 1);

        // Re-enqueue duplicate jobId / replay -> worker_receipt prevents duplicate side effect
        const { claimed: replayClaimed } = await relay.pollOnce((eid) =>
          metaMap.get(eid),
        );
        assert.equal(replayClaimed, 0);
        assert.equal(sideEffects.get(ev1), 1);
      },
    );

    await check(
      "Pending outbox survives queue container restart and worker revalidates revoked access at execution",
      async () => {
        const b2 = randomUUID();
        const ev2 = await insertBookingWithOutbox(b, b2);
        metaMap.set(ev2, {
          actorId: b.actor,
          actionCode: "travel.booking.post",
          recordId: b.record,
        });

        // Simulate queue container restart
        await worker.close();
        assert.equal(
          (await relay.pollOnce((eid) => metaMap.get(eid))).claimed,
          1,
        );
        async function assertWaiting(connection) {
          const queue = new Queue("nexsuite-outbox", { connection });
          try {
            assert.equal(await queue.getJobState(ev2), "waiting");
          } finally {
            await queue.close();
          }
        }
        await assertWaiting(queueRedis);
        await relay.close();
        worker = undefined;
        relay = undefined;
        queueRedis.disconnect();
        owned.removeContainer(firstQueue);
        const replacement = startQueueContainer();
        assert.notEqual(replacement, firstQueue);

        const restartedQueueRedis = new Redis({
          host: "127.0.0.1",
          port: getQueuePort(),
          password: queuePass,
          maxRetriesPerRequest: null,
        });
        for (let i = 0; i < 40; i++) {
          try {
            if ((await restartedQueueRedis.ping()) === "PONG") break;
          } catch {
            await delay(100);
          }
        }

        // Suspend tenant B before worker executes ev2
        const admin2 = new Client({
          ...basePg,
          user: "postgres",
          password: bootstrap,
        });
        await admin2.connect();
        await admin2.query(
          "UPDATE authority.access_control SET suspended = clock_timestamp() WHERE tenant = $1",
          [b.tenant],
        );
        await admin2.end();

        await assertWaiting(restartedQueueRedis);
        const worker2 = createTenantWorker(workerPool, restartedQueueRedis, {
          onSideEffect: (job) => {
            sideEffects.set(
              job.eventId,
              (sideEffects.get(job.eventId) ?? 0) + 1,
            );
          },
          onDenied: (job, code) =>
            deniedEvents.push({ eventId: job.eventId, code }),
        });
        worker2.on("failed", (job, err) => {
          console.error("WORKER2_FAILED", job?.id, err);
        });

        try {
          // Consume the surviving job without republishing it from PostgreSQL.
          for (let i = 0; i < 80 && deniedEvents.length === 0; i++) {
            await delay(50);
          }
          assert.equal(sideEffects.get(ev2) ?? 0, 0);
          assert.equal(deniedEvents[0]?.eventId, ev2);
          assert.equal(deniedEvents[0]?.code, "LICENSE_SUSPENDED");
        } finally {
          await worker2.close();

          restartedQueueRedis.disconnect();
        }
      },
    );

    await check(
      "SSE refresh hints enforce tenant authentication, isolation, Last-Event-ID and revocation cleanup",
      async () => {
        const unauth = await fetch(`http://127.0.0.1:${ssePort}/api/v1/events`);
        assert.equal(unauth.status, 401);

        const crossTenant = await fetch(
          `http://127.0.0.1:${ssePort}/api/v1/events`,
          {
            headers: {
              "x-tenant-id": b.tenant,
              "x-session-token": a.session,
            },
          },
        );
        assert.equal(crossTenant.status, 403);

        const ctrlA = new AbortController();
        const ctrlB = new AbortController();
        const resA = await fetch(`http://127.0.0.1:${ssePort}/api/v1/events`, {
          headers: {
            "x-tenant-id": a.tenant,
            "x-session-token": a.session,
          },
          signal: ctrlA.signal,
        });
        const resB = await fetch(`http://127.0.0.1:${ssePort}/api/v1/events`, {
          headers: {
            "x-tenant-id": b.tenant,
            "x-session-token": b.session,
          },
          signal: ctrlB.signal,
        });
        assert.equal(resA.status, 200);
        assert.equal(resB.status, 200);

        const readerA = resA.body.getReader();
        const readerB = resB.body.getReader();
        const dec = new TextDecoder();
        // Consume initial ": connected"
        await readerA.read();
        await readerB.read();

        const hintId = randomUUID();
        sseServer.publishHint({
          eventId: hintId,
          tenantId: a.tenant,
          type: "booking.posted",
          version: 3,
        });

        const chunkA = dec.decode((await readerA.read()).value);
        assert.ok(chunkA.includes(hintId));
        assert.ok(chunkA.includes('"version":3'));
        assert.ok(!chunkA.includes("passport"));

        // Tenant B should not receive Tenant A's hint
        const raceB = await Promise.race([
          readerB.read().then(() => "received"),
          delay(120).then(() => "quiet"),
        ]);
        assert.equal(raceB, "quiet");

        // Reconnect with Last-Event-ID
        ctrlA.abort();
        ctrlB.abort();
        const ctrlReconnect = new AbortController();
        const resRec = await fetch(
          `http://127.0.0.1:${ssePort}/api/v1/events`,
          {
            headers: {
              "x-tenant-id": a.tenant,
              "x-session-token": a.session,
              "last-event-id": hintId,
            },
            signal: ctrlReconnect.signal,
          },
        );
        const recReader = resRec.body.getReader();
        const recText = dec.decode((await recReader.read()).value);
        assert.ok(recText.includes("event: context.sync"));
        assert.ok(recText.includes('"refetch":true'));

        // Revoke A's membership -> revalidateAll closes SSE stream
        const adminRev = new Client({
          ...basePg,
          user: "postgres",
          password: bootstrap,
        });
        await adminRev.connect();
        await adminRev.query(
          "UPDATE authority.member_policy SET active = false WHERE tenant = $1",
          [a.tenant],
        );
        await adminRev.end();

        await sseServer.revalidateAll();
        const revText = dec.decode((await recReader.read()).value);
        assert.ok(revText.includes("event: session.revoked"));
        assert.equal(sseServer.activeCount(a.tenant), 0);
        ctrlReconnect.abort();
      },
    );

    await check(
      "AES-256-GCM field encryption, tamper/AAD replay rejection, blind index isolation and key rotation",
      async () => {
        const ring = {
          currentKeyVersion: 1,
          keks: new Map([
            [1, randomBytes(32)],
            [2, randomBytes(32)],
          ]),
          searchMasterKey: randomBytes(32),
        };
        const recordId = randomUUID();
        const passport = "B98765432";
        const ctx = {
          tenantId: a.tenant,
          recordId,
          fieldName: "passport",
        };
        const enc = encryptSensitiveField(passport, ctx, ring);
        const idxA = computeBlindIndex(
          a.tenant,
          "passport",
          " b987-65432 ",
          "bgd",
          ring.searchMasterKey,
        );
        const idxB = computeBlindIndex(
          b.tenant,
          "passport",
          passport,
          "BGD",
          ring.searchMasterKey,
        );
        assert.ok(!idxA.equals(idxB), "Blind indexes must be tenant-isolated");

        const client = await runtimePool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            "SELECT set_config('nex.tenant', $1, true), set_config('nex.session', $2, true)",
            [a.tenant, a.session],
          );
          await client.query(
            `INSERT INTO public.identity_record
             (tenant, id, doc_type, issuing_country, ciphertext, nonce, auth_tag, key_version, wrapped_dek, blind_index, index_version)
             VALUES ($1, $2, 'passport', 'BGD', $3, $4, $5, $6, $7, $8, 1)`,
            [
              a.tenant,
              recordId,
              enc.ciphertext,
              enc.nonce,
              enc.authTag,
              enc.keyVersion,
              enc.wrappedDek,
              idxA,
            ],
          );

          // Exact-match blind index search within Tenant A
          const found = await client.query(
            "SELECT ciphertext, nonce, auth_tag, key_version, wrapped_dek FROM public.identity_record WHERE tenant = $1 AND doc_type = 'passport' AND issuing_country = 'BGD' AND blind_index = $2",
            [a.tenant, idxA],
          );
          assert.equal(found.rows.length, 1);
          assert.ok(
            !found.rows[0].ciphertext.toString("utf8").includes(passport),
          );

          // Tamper detection
          const tampered = {
            ...enc,
            ciphertext: Buffer.from(enc.ciphertext),
          };
          tampered.ciphertext[0] ^= 0xff;
          assert.throws(
            () => decryptSensitiveField(tampered, ctx, ring),
            CryptoError,
          );

          // Cross-tenant AAD replay rejection
          assert.throws(
            () =>
              decryptSensitiveField(enc, { ...ctx, tenantId: b.tenant }, ring),
            CryptoError,
          );

          // Key rotation v1 -> v2
          ring.currentKeyVersion = 2;
          const rotated = rotateSensitiveField(enc, ctx, ring);
          assert.equal(rotated.keyVersion, 2);
          await client.query(
            "UPDATE public.identity_record SET ciphertext=$1, nonce=$2, auth_tag=$3, key_version=$4, wrapped_dek=$5 WHERE tenant=$6 AND id=$7",
            [
              rotated.ciphertext,
              rotated.nonce,
              rotated.authTag,
              rotated.keyVersion,
              rotated.wrappedDek,
              a.tenant,
              recordId,
            ],
          );
          // Retire v1 KEK
          ring.keks.delete(1);
          assert.equal(decryptSensitiveField(rotated, ctx, ring), passport);
          assert.throws(
            () => decryptSensitiveField(enc, ctx, ring),
            CryptoError,
          );
          await client.query("COMMIT");
        } finally {
          client.release();
        }
      },
    );

    await check(
      "Private object store signed URL scope and custom domain / white-label isolation",
      async () => {
        const signingKey = randomBytes(32);
        const keyA = `tenants/${a.tenant}/${randomUUID()}.pdf`;
        assert.throws(
          () =>
            createSignedObjectUrl(
              a.tenant,
              `tenants/${b.tenant}/leak.pdf`,
              60,
              signingKey,
            ),
          /OBJECT_SCOPE_VIOLATION/,
        );
        const url = createSignedObjectUrl(a.tenant, keyA, 60, signingKey, 1000);
        const verified = verifySignedObjectUrl(url, a.tenant, signingKey, 5000);
        assert.equal(verified.objectKey, keyA);
        assert.throws(
          () => verifySignedObjectUrl(url, b.tenant, signingKey, 5000),
          /CROSS_TENANT_STORAGE_DENIED/,
        );
        assert.throws(
          () => verifySignedObjectUrl(url, a.tenant, signingKey, 70000),
          /SIGNED_URL_EXPIRED/,
        );
        assert.throws(
          () =>
            verifySignedObjectUrl(
              url.replace("sig=", "sig=00"),
              a.tenant,
              signingKey,
              5000,
            ),
          /SIGNED_URL_TAMPERED/,
        );

        // Domain & white-label routing isolation
        assert.equal(
          extractTrustedHost("erp.alpha.test", "erp.beta.test", false),
          "erp.alpha.test",
        );
        const client = await runtimePool.connect();
        try {
          const alpha = (
            await client.query(
              "SELECT authority.resolve_host('ERP.ALPHA.TEST') AS r",
            )
          ).rows[0].r;
          assert.equal(alpha.tenant, a.tenant);
          assert.equal(alpha.displayName, "Alpha Travels");
          assert.equal(alpha.showNexsuiteCredit, false);

          const pending = (
            await client.query(
              "SELECT authority.resolve_host('pending.alpha.test') AS r",
            )
          ).rows[0].r;
          assert.equal(pending, null);

          const beta = (
            await client.query(
              "SELECT authority.resolve_host('erp.beta.test') AS r",
            )
          ).rows[0].r;
          assert.equal(beta.tenant, b.tenant);
          assert.equal(beta.displayName, "NexSuite");
          assert.equal(beta.showNexsuiteCredit, true);
        } finally {
          client.release();
        }
      },
    );

    await check(
      "PostgreSQL WAL archiving, base backup, isolated PITR restore drill and reconciliation",
      async () => {
        const res = await runPitrDrill();
        console.log(JSON.stringify({ pitr: res }));
        assert.equal(res.recoveredBookings, 2);
        assert.equal(res.excludedPostTargetBookings, 1);
        assert.equal(res.reconciledVouchers, 2);
        assert.equal(res.decryptedIdentities, 1);
      },
    );
  } finally {
    await worker?.close();
    await relay?.close();
    await sseServer.close();
    cacheRedis.disconnect();
    queueRedis.disconnect();
    await Promise.all([
      runtimePool.end(),
      dispatcherPool.end(),
      workerPool.end(),
    ]);
  }
} finally {
  owned.cleanup();
}
