import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Redis } from "ioredis";
import type { Prisma, PrismaClient } from "../00b/.local/client/client.ts";
import {
  tenantTransaction,
  type MembershipContext,
} from "../00b/tenant-transaction.ts";

export class Denied extends Error {
  status: number;
  constructor(code: string, status = 403) {
    super(code);
    this.status = status;
  }
}
type Facts = {
  licensed: boolean;
  tenant: string;
  actor: string;
  active: boolean;
  owner: boolean;
  state: string;
  snapshot: string | null;
  limit: number;
  version: number;
  roleVersion: number;
  memberVersion: number;
  branch: string;
  fields: string[];
  recordBranch: string | null;
  historical: boolean;
  operation: string | null;
  exception: boolean;
  deadline: number;
};
export type Target = { action: string; record: string; fields: string[] };
type Tx = Prisma.TransactionClient;
function eligibility(f: Facts | null, target: Target): asserts f is Facts {
  if (!f?.active) throw new Denied("ACTION_FORBIDDEN");
  if (f.state === "CLOSED" || f.state === "SUSPENDED")
    throw new Denied("LICENSE_" + f.state);
  if (
    !f.operation ||
    f.recordBranch !== f.branch ||
    target.fields.some((field) => !f.fields.includes(field))
  )
    throw new Denied("ACTION_FORBIDDEN");
  const read = ["READ", "EXPORT"].includes(f.operation);
  if (f.state === "EXPIRED" && !(f.owner && f.historical && read))
    throw new Denied("LICENSE_EXPIRED");
  if (
    f.state === "GRACE" &&
    !read &&
    !(f.operation === "SETTLE" && f.exception)
  )
    throw new Denied("LICENSE_GRACE_READ_ONLY");
  if (
    !["ACTIVE", "TRIAL", "GRACE", "EXPIRED"].includes(f.state) ||
    !f.snapshot ||
    !f.licensed
  )
    throw new Denied("FEATURE_NOT_LICENSED");
}
async function facts(tx: Tx, t: Target, compile: boolean) {
  const rows = compile
    ? await tx.$queryRaw<
        { f: Facts | null; grants: string[] }[]
      >`WITH live AS MATERIALIZED(SELECT authority.facts(${t.action},${t.record}::uuid) f) SELECT f,authority.compiled((f->>'snapshot')::uuid) grants FROM live`
    : await tx.$queryRaw<
        { f: Facts | null; grants?: string[] }[]
      >`SELECT authority.facts(${t.action},${t.record}::uuid) f`;
  const row = rows[0];
  if (!row) throw new Denied("ACTION_FORBIDDEN");
  eligibility(row.f, t);
  return { f: row.f, grants: row.grants };
}
function checkGrant(grants: string[] | undefined, target: Target) {
  if (!grants?.includes(target.action)) throw new Denied("ACTION_FORBIDDEN");
}
async function authority<T>(stage: string, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Denied) throw error;
    if (error instanceof Error && error.message === "Invalid tenant membership")
      throw new Denied("ACTION_FORBIDDEN");
    console.error(
      "PostgreSQL authority failure",
      stage,
      error instanceof Error &&
        "code" in error &&
        /^P[0-9]{4}$/.test(String(error.code))
        ? error.code
        : "unclassified",
    );
    throw new Denied("AUTHORITY_UNAVAILABLE", 503);
  }
}
export function accessGuard(db: PrismaClient, redis: Redis, key: Buffer) {
  function cacheKey(f: Facts) {
    return [
      "perm",
      "v1",
      f.tenant,
      f.actor,
      f.version,
      f.snapshot,
      f.roleVersion,
      f.memberVersion,
      createHash("sha256")
        .update(JSON.stringify([f.branch, f.fields]))
        .digest("hex"),
    ].join(":");
  }
  function mac(k: string, data: string) {
    return createHmac("sha256", key)
      .update(k + "\n" + data)
      .digest("hex");
  }
  async function readAuthority(
    ctx: MembershipContext,
    t: Target,
    compile: boolean,
  ) {
    const [row] = await db.$queryRaw<
      { f: Facts | null; grants: string[] | null }[]
    >`SELECT f,grants FROM authority.read_authority(${ctx.session},${ctx.tenant}::uuid,${t.action},${t.record}::uuid,${compile})`;
    const f = row?.f ?? null;
    eligibility(f, t);
    return { f, grants: row?.grants ?? [] };
  }
  async function read(ctx: MembershipContext, t: Target) {
    let { f } = await authority("live-facts", () =>
      readAuthority(ctx, t, false),
    );
    let k = cacheKey(f);
    try {
      const value = await redis.get(k);
      if (value) {
        const [signature, data] = [value.slice(0, 64), value.slice(64)];
        if (
          signature.length === 64 &&
          timingSafeEqual(Buffer.from(signature), Buffer.from(mac(k, data)))
        ) {
          const grants: string[] = JSON.parse(data);
          checkGrant(grants, t);
          return {
            state: f.state,
            source: "cache",
            key: k,
            deadline: f.deadline,
          };
        }
      }
    } catch (error) {
      if (error instanceof Denied) throw error;
    }
    const fresh = await authority("grant-rebuild", () =>
      readAuthority(ctx, t, true),
    );
    f = fresh.f;
    k = cacheKey(f);
    const data = JSON.stringify(fresh.grants);
    try {
      await redis.set(k, mac(k, data) + data, "PXAT", f.deadline);
    } catch {
      /* Redis is optional. */
    }
    checkGrant(fresh.grants, t);
    return { state: f.state, source: "database", key: k, deadline: f.deadline };
  }
  async function write<T>(
    ctx: MembershipContext,
    t: Target,
    mutate: (tx: Tx, f: Facts) => Promise<T>,
  ) {
    return authority("write", () =>
      tenantTransaction(db, ctx, async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='2s'`;
        await tx.$executeRaw`SELECT authority.lock_write()`;
        const live = await facts(tx, t, true);
        checkGrant(live.grants, t);
        if (!["WRITE", "SETTLE"].includes(live.f.operation ?? ""))
          throw new Denied("ACTION_FORBIDDEN");
        const result = await mutate(tx, live.f);
        checkGrant((await facts(tx, t, true)).grants, t);
        return result;
      }),
    );
  }
  return { read, write };
}
export type Guard = ReturnType<typeof accessGuard>;
