import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import {
  computeBlindIndex,
  decryptSensitiveField,
  encryptSensitiveField,
  type KeyRing,
} from "./crypto.ts";

export interface PitrResult {
  rpoArchiveLagMs: number;
  rtoRestoreMs: number;
  recoveredBookings: number;
  excludedPostTargetBookings: number;
  reconciledVouchers: number;
  decryptedIdentities: number;
}

export async function runPitrDrill(): Promise<PitrResult> {
  const id = randomUUID().slice(0, 8);
  const walVol = `nexsuite-pitr-wal-${id}`;
  const bakVol = `nexsuite-pitr-bak-${id}`;
  const primaryName = `nexsuite-pitr-src-${id}`;
  const recoveryName = `nexsuite-pitr-rec-${id}`;
  const password = randomBytes(24).toString("hex");

  const docker = (...args: string[]) =>
    execFileSync("docker", args, {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, POSTGRES_PASSWORD: password },
    }).trim();

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const seatA = randomUUID();
  const seatB = randomUUID();
  const bookingT1 = randomUUID();
  const bookingT2 = randomUUID();
  const bookingT3 = randomUUID();
  const identityId = randomUUID();
  const objectId = randomUUID();
  const passportPlain = "A12345678";

  const ring: KeyRing = {
    currentKeyVersion: 1,
    keks: new Map([[1, randomBytes(32)]]),
    searchMasterKey: randomBytes(32),
  };

  let primaryStarted = false;
  let recoveryStarted = false;

  try {
    docker("volume", "create", walVol);
    docker("volume", "create", bakVol);

    docker(
      "run",
      "-d",
      "--rm",
      "--name",
      primaryName,
      "--memory",
      "384m",
      "-e",
      "POSTGRES_PASSWORD",
      "-v",
      `${walVol}:/wal_archive`,
      "-v",
      `${bakVol}:/backup`,
      "-p",
      "127.0.0.1::5432",
      "postgres:17.9-alpine",
      "-c",
      "wal_level=replica",
      "-c",
      "archive_mode=on",
      "-c",
      "archive_command=test ! -f /wal_archive/%f && cp %p /wal_archive/%f",
      "-c",
      "max_wal_senders=3",
    );
    primaryStarted = true;

    const primaryPort = Number(
      docker("port", primaryName, "5432/tcp").split(":").at(-1),
    );
    for (let i = 0; ; i++) {
      try {
        docker("exec", primaryName, "pg_isready", "-h", "127.0.0.1");
        break;
      } catch (e) {
        if (i === 60) throw e;
        await delay(250);
      }
    }
    docker(
      "exec",
      "-u",
      "root",
      primaryName,
      "sh",
      "-ec",
      "mkdir -p /wal_archive /backup && chown -R postgres:postgres /wal_archive /backup",
    );

    const primary = new Client({
      host: "127.0.0.1",
      port: primaryPort,
      database: "postgres",
      user: "postgres",
      password,
    });
    await primary.connect();

    try {
      // Bootstrap roles & migrations 00B + 00C + 00D
      const roles = [
        "identity_service",
        "platform_service",
        "billing_service",
        "tenant_runtime",
        "tenant_worker",
        "outbox_dispatcher",
      ];
      await primary.query("BEGIN");
      for (const role of roles) {
        await primary.query(
          `CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${randomBytes(16).toString("hex")}'`,
        );
      }
      await primary.query(
        "CREATE ROLE migration_role NOLOGIN NOINHERIT; CREATE ROLE backup_role NOLOGIN NOINHERIT; GRANT CREATE ON DATABASE postgres TO migration_role; ALTER SCHEMA public OWNER TO migration_role; SET LOCAL ROLE migration_role",
      );
      await primary.query("CREATE EXTENSION btree_gist");
      for (const rel of [
        "../../infra/postgres/00b/schema.sql",
        "../../infra/postgres/00c/license.sql",
        "../../infra/postgres/00c/changes.sql",
        "../../infra/postgres/00d/outbox_identity.sql",
      ]) {
        await primary.query(
          await readFile(new URL(rel, import.meta.url), "utf8"),
        );
      }
      await primary.query("RESET ROLE");

      for (const [t, s] of [
        [tenantA, seatA],
        [tenantB, seatB],
      ]) {
        await primary.query("INSERT INTO authority.company VALUES ($1)", [t]);
        await primary.query("INSERT INTO public.seat VALUES ($1, $2, 10)", [
          t,
          s,
        ]);
      }

      // T1: Initial booking + balanced voucher + outbox + encrypted identity + private object
      const insertTx = async (
        tenant: string,
        seat: string,
        bookingId: string,
        amount: string,
      ) => {
        await primary.query("BEGIN");
        await primary.query(
          "INSERT INTO public.booking VALUES ($1, $2, $3, $4)",
          [tenant, bookingId, seat, amount],
        );
        await primary.query("INSERT INTO public.voucher VALUES ($1, $2)", [
          tenant,
          bookingId,
        ]);
        await primary.query(
          "INSERT INTO public.entry VALUES ($1, $2, 'debit', $3), ($1, $2, 'credit', $3)",
          [tenant, bookingId, amount],
        );
        await primary.query(
          "INSERT INTO public.outbox (tenant, id) VALUES ($1, $2)",
          [tenant, bookingId],
        );
        await primary.query("COMMIT");
      };

      await insertTx(tenantA, seatA, bookingT1, "150.00");

      const enc = encryptSensitiveField(
        passportPlain,
        { tenantId: tenantA, recordId: identityId, fieldName: "passport" },
        ring,
      );
      const bidx = computeBlindIndex(
        tenantA,
        "passport",
        passportPlain,
        "BGD",
        ring.searchMasterKey,
      );
      await primary.query(
        `INSERT INTO public.identity_record
         (tenant, id, doc_type, issuing_country, ciphertext, nonce, auth_tag, key_version, wrapped_dek, blind_index, index_version)
         VALUES ($1, $2, 'passport', 'BGD', $3, $4, $5, $6, $7, $8, 1)`,
        [
          tenantA,
          identityId,
          enc.ciphertext,
          enc.nonce,
          enc.authTag,
          enc.keyVersion,
          enc.wrappedDek,
          bidx,
        ],
      );
      await primary.query(
        `INSERT INTO public.private_object (tenant, id, object_key, content_type, byte_size, sha256, uploaded_by)
         VALUES ($1, $2, $3, 'application/pdf', 2048, $4, $5)`,
        [
          tenantA,
          objectId,
          `tenants/${tenantA}/${objectId}.pdf`,
          "a".repeat(64),
          randomUUID(),
        ],
      );
      await primary.query("COMMIT").catch(() => {});

      // Base backup
      docker(
        "exec",
        "-u",
        "postgres",
        primaryName,
        "pg_basebackup",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-D",
        "/backup/base",
        "-Fp",
        "-Xs",
      );

      // T2: Post-backup transaction before recovery target
      await insertTx(tenantB, seatB, bookingT2, "275.50");
      await delay(50);
      const targetRow = (
        await primary.query<{ ts: string }>(
          "SELECT clock_timestamp()::text AS ts",
        )
      ).rows[0];
      assert.ok(targetRow, "Missing clock_timestamp row");
      const targetTime = targetRow.ts;
      await delay(50);

      // T3: Post-target transaction (must be excluded by PITR)
      await insertTx(tenantA, seatA, bookingT3, "999.99");

      const walStart = performance.now();
      await primary.query("SELECT pg_switch_wal()");
      await primary.query("SELECT pg_switch_wal()");
      // Wait for at least 1 archived WAL segment
      for (let i = 0; i < 40; i++) {
        const count = Number(
          docker(
            "exec",
            primaryName,
            "sh",
            "-ec",
            "ls -1 /wal_archive | wc -l",
          ),
        );
        if (count >= 1) break;
        await delay(100);
      }
      const rpoArchiveLagMs = Math.round(performance.now() - walStart);

      // Start isolated recovery container and measure RTO
      const rtoStart = performance.now();
      const recoveryScript = [
        "rm -rf /var/lib/postgresql/data/*",
        "cp -a /backup/base/. /var/lib/postgresql/data/",
        "chmod 700 /var/lib/postgresql/data",
        "chown -R postgres:postgres /var/lib/postgresql/data",
        "touch /var/lib/postgresql/data/recovery.signal",
        `printf "restore_command = 'cp /wal_archive/%%f %%p'\\nrecovery_target_time = '%s'\\nrecovery_target_action = 'promote'\\n" "${targetTime}" >> /var/lib/postgresql/data/postgresql.auto.conf`,
        "chown postgres:postgres /var/lib/postgresql/data/recovery.signal /var/lib/postgresql/data/postgresql.auto.conf",
        "exec docker-entrypoint.sh postgres",
      ].join(" && ");

      docker(
        "run",
        "-d",
        "--rm",
        "--name",
        recoveryName,
        "--memory",
        "384m",
        "-e",
        "POSTGRES_PASSWORD",
        "-v",
        `${walVol}:/wal_archive:ro`,
        "-v",
        `${bakVol}:/backup:ro`,
        "-p",
        "127.0.0.1::5432",
        "postgres:17.9-alpine",
        "sh",
        "-ec",
        recoveryScript,
      );
      recoveryStarted = true;

      const recPort = Number(
        docker("port", recoveryName, "5432/tcp").split(":").at(-1),
      );
      for (let i = 0; ; i++) {
        try {
          docker("exec", recoveryName, "pg_isready", "-h", "127.0.0.1");
          break;
        } catch (e) {
          if (i === 80) throw e;
          await delay(250);
        }
      }

      const recovered = new Client({
        host: "127.0.0.1",
        port: recPort,
        database: "postgres",
        user: "postgres",
        password,
      });
      await recovered.connect();
      try {
        // Wait until promoted out of recovery
        for (let i = 0; i < 60; i++) {
          const { rows } = await recovered.query<{ rec: boolean }>(
            "SELECT pg_is_in_recovery() AS rec",
          );
          if (!rows[0]?.rec) break;
          await delay(100);
        }

        const bookings = await recovered.query<{ id: string }>(
          "SELECT id FROM public.booking ORDER BY id",
        );
        const ids = bookings.rows.map((r) => r.id);
        assert.ok(ids.includes(bookingT1), "T1 booking must be recovered");
        assert.ok(ids.includes(bookingT2), "T2 booking must be recovered");
        assert.ok(
          !ids.includes(bookingT3),
          "T3 post-target booking must be excluded by PITR",
        );

        const unbalanced = await recovered.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.booking b
           WHERE NOT EXISTS (
             SELECT 1 FROM public.entry d, public.entry c
             WHERE (d.tenant, d.id) = (b.tenant, b.id) AND d.side = 'debit'
               AND (c.tenant, c.id) = (b.tenant, b.id) AND c.side = 'credit'
               AND d.amount = b.amount AND c.amount = b.amount
           )`,
        );
        assert.equal(unbalanced.rows[0]?.n, 0);

        const outboxCount = await recovered.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.outbox",
        );
        assert.equal(outboxCount.rows[0]?.n, 2);

        const idRows = await recovered.query<{
          tenant: string;
          id: string;
          ciphertext: Buffer;
          nonce: Buffer;
          auth_tag: Buffer;
          key_version: number;
          wrapped_dek: Buffer;
        }>("SELECT * FROM public.identity_record");
        const r = idRows.rows[0];
        assert.ok(r, "Missing recovered identity record");
        assert.ok(
          !r.ciphertext.toString("utf8").includes(passportPlain),
          "No plaintext PII in recovered DB",
        );
        const decrypted = decryptSensitiveField(
          {
            ciphertext: r.ciphertext,
            nonce: r.nonce,
            authTag: r.auth_tag,
            keyVersion: r.key_version,
            wrappedDek: r.wrapped_dek,
          },
          { tenantId: r.tenant, recordId: r.id, fieldName: "passport" },
          ring,
        );
        assert.equal(decrypted, passportPlain);

        const objCount = await recovered.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.private_object",
        );
        assert.equal(objCount.rows[0]?.n, 1);

        const rtoRestoreMs = Math.round(performance.now() - rtoStart);
        return {
          rpoArchiveLagMs,
          rtoRestoreMs,
          recoveredBookings: ids.length,
          excludedPostTargetBookings: 1,
          reconciledVouchers: ids.length,
          decryptedIdentities: 1,
        };
      } finally {
        await recovered.end();
      }
    } finally {
      await primary.end();
    }
  } finally {
    if (recoveryStarted) {
      try {
        docker("stop", recoveryName);
      } catch {}
    }
    if (primaryStarted) {
      try {
        docker("stop", primaryName);
      } catch {}
    }
    try {
      docker("volume", "rm", "-f", walVol, bakVol);
    } catch {}
  }
}
