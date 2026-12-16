import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./.local/client/client.ts";
import {
  tenantTransaction,
  postBooking,
  submitBooking,
} from "./tenant-transaction.ts";

export async function verify(config, a, b) {
  const db = (n) =>
    new PrismaClient({
      adapter: new PrismaPg({ ...config("tenant_runtime"), max: n }),
    });
  const one = db(1),
    two = db(2);
  const peers = [];
  const check = async (name, fn) => {
    await fn();
    console.log("PASS", name);
  };
  async function connect(role) {
    const client = new Client(config(role));
    await client.connect();
    peers.push(client);
    return client;
  }
  const run = (ctx, fn, client = one) => tenantTransaction(client, ctx, fn);
  const book = (ctx, id, seat = ctx.seat) =>
    submitBooking(one, ctx, { id, seat, amount: "10.37" });
  function race(ctx, ids) {
    let arrived = 0;
    let release;
    const ready = new Promise((resolve) => {
      release = resolve;
    });
    return ids.map((id) =>
      run(
        ctx,
        async (tx) => {
          if (++arrived === 2) release();
          await ready;
          return postBooking(tx, ctx.tenant, {
            id,
            seat: ctx.last,
            amount: "10.37",
          });
        },
        two,
      ),
    );
  }
  const first = randomUUID(),
    second = randomUUID();
  try {
    const runtime = await connect("tenant_runtime"),
      worker = await connect("tenant_worker"),
      dispatcher = await connect("outbox_dispatcher");
    await check(
      "restricted principals, no membership escalation, ownership or TRUNCATE; five FORCE RLS tables",
      async () => {
        for (const role of [
          "tenant_runtime",
          "tenant_worker",
          "outbox_dispatcher",
          "identity_service",
          "platform_service",
          "billing_service",
        ]) {
          const c = role === "tenant_runtime" ? runtime : await connect(role);
          const info = (
            await c.query(
              "SELECT current_user,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolinherit FROM pg_roles WHERE rolname=current_user",
            )
          ).rows[0];
          assert.equal(info.current_user, role);
          assert.ok(
            Object.values(info)
              .slice(1)
              .every((x) => x === false),
          );
          assert.equal(
            (
              await c.query(
                "SELECT count(*)::int AS n FROM pg_auth_members WHERE member=current_user::regrole",
              )
            ).rows[0].n,
            0,
          );
          const rows = (
            await c.query(
              "SELECT relrowsecurity,relforcerowsecurity,relowner::regrole::text AS owner,has_table_privilege(oid,'TRUNCATE') AS trunc FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'",
            )
          ).rows;
          assert.equal(rows.length, 5);
          assert.ok(
            rows.every(
              (r) =>
                r.relrowsecurity &&
                r.relforcerowsecurity &&
                r.owner === "migration_role" &&
                !r.trunc,
            ),
          );
          const ownFacts = {
            identity_service: "session_grant",
            platform_service: "company",
            billing_service: "subscription_reference",
          };
          for (const table of Object.values(ownFacts)) {
            const query = "SELECT 1 FROM authority." + table + " LIMIT 1";
            if (ownFacts[role] === table) await c.query(query);
            else await assert.rejects(c.query(query), { code: "42501" });
          }
          if (role !== "tenant_runtime")
            await assert.rejects(
              c.query("SELECT amount FROM public.entry LIMIT 1"),
              { code: "42501" },
            );
        }
        const roles = (
          await runtime.query(
            "SELECT rolcanlogin FROM pg_roles WHERE rolname IN ('migration_role','backup_role')",
          )
        ).rows;
        assert.equal(roles.length, 2);
        assert.ok(roles.every((r) => !r.rolcanlogin));
      },
    );
    await check(
      "missing authority, unknown session and mismatched membership deny",
      async () => {
        assert.equal(
          (await runtime.query("SELECT * FROM public.seat LIMIT 1")).rowCount,
          0,
        );
        await assert.rejects(
          runtime.query("INSERT INTO public.booking VALUES($1,$2,$3,1)", [
            a.tenant,
            first,
            a.seat,
          ]),
          { code: "42501" },
        );
        for (const ctx of [
          { ...a, tenant: b.tenant },
          { ...b, session: randomUUID() },
        ])
          await assert.rejects(
            run(ctx, (tx) => tx.booking.count()),
            /Invalid tenant membership/,
          );
      },
    );
    await check(
      "atomic source, decimal voucher and outbox under two restricted memberships",
      async () => {
        assert.equal(await book(a, first), "posted");
        assert.equal(await book(b, second), "posted");
        for (const [ctx, id] of [
          [a, first],
          [b, second],
        ]) {
          const rows = await run(ctx, (tx) =>
            tx.booking.findMany({
              take: 5,
              include: { voucher: { include: { lines: true } } },
            }),
          );
          assert.equal(rows.length, 1);
          assert.equal(rows[0].id, id);
          assert.equal(rows[0].tenant, ctx.tenant);
          assert.deepEqual(
            rows[0].voucher.lines
              .map((l) => [l.side, l.amount.toFixed(2)])
              .sort(),
            [
              ["credit", "10.37"],
              ["debit", "10.37"],
            ],
          );
          const events = await run(
            ctx,
            (tx) => tx.$queryRaw`SELECT tenant,id FROM outbox LIMIT 2`,
          );
          assert.deepEqual(events, [{ tenant: ctx.tenant, id }]);
        }
      },
    );
    await check(
      "context cleared on identical pooled backend after commit and rollback",
      async () => {
        const pid = async (tx) =>
          (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;
        const committed = await run(a, pid);
        await assert.rejects(
          run(b, async (tx) => {
            assert.equal(await pid(tx), committed);
            throw new Error("synthetic rollback");
          }),
          /synthetic rollback/,
        );
        assert.equal(await pid(one), committed);
        assert.equal(await one.booking.count(), 0);
        assert.equal(await run(b, pid), committed);
        assert.equal(await one.booking.count(), 0);
      },
    );
    await check(
      "RLS write checks, foreign-company reference, ledger immutability and row filtering",
      async () => {
        await runtime.query("BEGIN");
        await runtime.query(
          "SELECT set_config('nex.session',$1,true),set_config('nex.tenant',$2,true)",
          [a.session, a.tenant],
        );
        for (const [sql, args, code] of [
          [
            "INSERT INTO booking VALUES($1,$2,$3,1)",
            [b.tenant, randomUUID(), b.seat],
            "42501",
          ],
          [
            "INSERT INTO booking VALUES($1,$2,$3,1)",
            [a.tenant, randomUUID(), b.seat],
            "23503",
          ],
          [
            "UPDATE public.seat SET tenant=$1 WHERE id=$2",
            [b.tenant, a.seat],
            "42501",
          ],
          ["DELETE FROM public.voucher WHERE id=$1", [first], "42501"],
          ["UPDATE public.entry SET amount=0 WHERE id=$1", [first], "42501"],
        ]) {
          await runtime.query("SAVEPOINT negative_case");
          await assert.rejects(runtime.query(sql, args), { code });
          await runtime.query("ROLLBACK TO negative_case");
        }
        assert.equal(
          (
            await runtime.query("UPDATE seat SET remaining=0 WHERE tenant=$1", [
              b.tenant,
            ])
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await runtime.query("SELECT id FROM booking WHERE tenant=$1", [
              b.tenant,
            ])
          ).rowCount,
          0,
        );
        await runtime.query("ROLLBACK");
      },
    );
    await check(
      "deferred unbalanced journal rejects commit and restores source, capacity, ledger and event",
      async () => {
        const id = randomUUID();
        const before = await run(
          a,
          (tx) =>
            tx.$queryRaw`SELECT remaining FROM seat WHERE id=${a.seat}::uuid`,
        );
        await assert.rejects(
          run(a, async (tx) => {
            await tx.booking.create({
              data: { tenant: a.tenant, id, amount: "12.34", seat: a.seat },
            });
            await tx.$executeRaw`UPDATE seat SET remaining=remaining-1 WHERE id=${a.seat}::uuid`;
            await tx.voucher.create({ data: { tenant: a.tenant, id } });
            await tx.entry.createMany({
              data: [
                { tenant: a.tenant, id, side: "debit", amount: "12.34" },
                { tenant: a.tenant, id, side: "credit", amount: "12.33" },
              ],
            });
            await tx.$executeRaw`INSERT INTO outbox(tenant,id) VALUES(${a.tenant}::uuid,${id}::uuid)`;
          }),
          (e) =>
            /unbalanced posting|23514|constraint/i.test(
              String(e) + JSON.stringify(e.meta ?? {}),
            ),
        );
        await run(a, async (tx) => {
          assert.equal(await tx.booking.count({ where: { id } }), 0);
          assert.equal(await tx.voucher.count({ where: { id } }), 0);
          assert.equal(await tx.entry.count({ where: { id } }), 0);
          assert.deepEqual(
            await tx.$queryRaw`SELECT id FROM outbox WHERE id=${id}::uuid`,
            [],
          );
          assert.deepEqual(
            await tx.$queryRaw`SELECT remaining FROM seat WHERE id=${a.seat}::uuid`,
            before,
          );
        });
      },
    );
    await check(
      "two concurrent connections cannot consume the final seat twice; concurrent replay posts once",
      async () => {
        const winners = await Promise.allSettled(
          race(a, [randomUUID(), randomUUID()]),
        );
        assert.equal(winners.filter((r) => r.status === "fulfilled").length, 1);
        assert.match(
          String(winners.find((r) => r.status === "rejected").reason),
          /Capacity unavailable/,
        );
        const id = randomUUID();
        assert.deepEqual((await Promise.all(race(b, [id, id]))).sort(), [
          "posted",
          "replayed",
        ]);
        await assert.rejects(book(b, id, b.seat), /Conflicting source replay/);
        for (const ctx of [a, b])
          await run(ctx, async (tx) => {
            assert.equal(
              await tx.booking.count({ where: { seat: ctx.last } }),
              1,
            );
            assert.deepEqual(
              await tx.$queryRaw`SELECT remaining FROM seat WHERE id=${ctx.last}::uuid`,
              [{ remaining: 0 }],
            );
            assert.equal(await tx.voucher.count(), 2);
            assert.equal(await tx.entry.count(), 4);
            assert.equal(
              (await tx.$queryRaw`SELECT event FROM outbox LIMIT 3`).length,
              2,
            );
          });
      },
    );
    await check(
      "dispatcher projection, conditional claim, worker event and company binding",
      async () => {
        const events = (
          await dispatcher.query(
            "SELECT tenant,event,kind,state FROM outbox WHERE state='pending' ORDER BY event LIMIT 5",
          )
        ).rows;
        assert.equal(events.length, 4);
        await assert.rejects(
          dispatcher.query("SELECT id FROM outbox LIMIT 1"),
          { code: "42501" },
        );
        const job = events.find((e) => e.tenant === a.tenant);
        assert.equal(
          (await worker.query("SELECT event FROM outbox LIMIT 1")).rowCount,
          0,
        );
        assert.equal(
          (
            await dispatcher.query(
              "UPDATE outbox SET state='claimed' WHERE event=$1 AND state='pending'",
              [job.event],
            )
          ).rowCount,
          1,
        );
        await worker.query("BEGIN");
        await worker.query(
          "SELECT set_config('nex.tenant',$1,true),set_config('nex.event',$2,true)",
          [b.tenant, job.event],
        );
        assert.equal(
          (await worker.query("SELECT event FROM outbox LIMIT 1")).rowCount,
          0,
        );
        await worker.query("SELECT set_config('nex.tenant',$1,true)", [
          a.tenant,
        ]);
        assert.deepEqual(
          (await worker.query("SELECT event FROM outbox LIMIT 2")).rows,
          [{ event: job.event }],
        );
        assert.equal(
          (
            await worker.query(
              "UPDATE outbox SET state='done' WHERE event=$1",
              [job.event],
            )
          ).rowCount,
          1,
        );
        assert.equal(
          (
            await worker.query(
              "UPDATE outbox SET state='done' WHERE event=$1",
              [job.event],
            )
          ).rowCount,
          0,
        );
        await worker.query("COMMIT");
        assert.equal(
          (await worker.query("SELECT event FROM outbox LIMIT 1")).rowCount,
          0,
        );
      },
    );
    await check(
      "bounded pool under concurrent alternating company reads",
      async () => {
        const timings = [],
          waits = [],
          pids = new Set();
        const start = performance.now();
        for (let batch = 0; batch < 10; batch++)
          await Promise.all(
            Array.from({ length: 8 }, async (_, i) => {
              const ctx = i % 2 ? a : b;
              const begin = performance.now();
              await run(
                ctx,
                async (tx) => {
                  waits.push(performance.now() - begin);
                  const rows =
                    await tx.$queryRaw`SELECT tenant,pg_backend_pid() AS pid FROM booking ORDER BY id LIMIT 5`;
                  assert.equal(rows.length, 2);
                  assert.ok(rows.every((r) => r.tenant === ctx.tenant));
                  pids.add(rows[0].pid);
                },
                two,
              );
              timings.push(performance.now() - begin);
            }),
          );
        const elapsed = performance.now() - start;
        const p95 = (values) =>
          Number(
            values
              .sort((x, y) => x - y)
              [Math.ceil(values.length * 0.95) - 1].toFixed(2),
          );
        assert.equal(pids.size, 2);
        const deadlocks = (
          await runtime.query(
            "SELECT deadlocks::int FROM pg_stat_database WHERE datname=current_database()",
          )
        ).rows[0].deadlocks;
        assert.equal(deadlocks, 0);
        console.log(
          JSON.stringify({
            reads: timings.length,
            concurrency: 8,
            poolLimit: 2,
            backends: pids.size,
            p95Milliseconds: p95(timings),
            p95WaitIncludingBindingMs: p95(waits),
            readsPerSecond: Math.round(80000 / elapsed),
            deadlocks,
          }),
        );
      },
    );
    await check(
      "PostgreSQL rolls back one conflicting transaction and both client connections recover",
      async () => {
        const clients = [runtime, await connect("tenant_runtime")];
        for (const c of clients) {
          await c.query("BEGIN");
          await c.query(
            "SELECT set_config('nex.session',$1,true),set_config('nex.tenant',$2,true)",
            [a.session, a.tenant],
          );
        }
        // Two synthetic batch bookings request the same pair of seat rows in opposite order.
        const seats = [a.seat, a.last];
        const lock = (c, seat) =>
          c.query("SELECT id FROM seat WHERE tenant=$1 AND id=$2 FOR UPDATE", [
            a.tenant,
            seat,
          ]);
        await Promise.all(clients.map((c, i) => lock(c, seats[i])));
        const outcomes = await Promise.allSettled(
          clients.map((c, i) => lock(c, seats[1 - i])),
        );
        for (const c of clients) await c.query("ROLLBACK");
        assert.equal(
          outcomes.filter((r) => r.status === "fulfilled").length,
          1,
        );
        assert.equal(
          outcomes.find((r) => r.status === "rejected")?.reason.code,
          "40P01",
        );
        for (const c of clients)
          assert.equal(
            (await c.query("SELECT id FROM seat LIMIT 1")).rowCount,
            0,
          );
        assert.equal(await book(a, first), "replayed");
      },
    );
  } finally {
    await Promise.all([
      one.$disconnect(),
      two.$disconnect(),
      ...peers.map((c) => c.end()),
    ]);
  }
}
