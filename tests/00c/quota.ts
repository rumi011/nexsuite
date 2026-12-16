import { Denied, type Guard, type Target } from "./access.ts";
import type { MembershipContext } from "../00b/tenant-transaction.ts";
export function quota(
  guard: Guard,
  ctx: MembershipContext,
  record: string,
  id: string,
  quantity: number,
  operation: "reserve" | "consume" | "release",
  ttlSeconds = 30,
) {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > 3600
  )
    throw new Denied("INVALID_RESERVATION", 400);
  const target: Target = { action: "team.seat.reserve", record, fields: [] };
  return guard.write(ctx, target, async (tx, f) => {
    const [usage] = await tx.$queryRaw<
      { used: number; reserved: number }[]
    >`SELECT used,reserved FROM quota_usage WHERE tenant=${f.tenant}::uuid FOR UPDATE`;
    if (!usage) throw new Denied("QUOTA_EXCEEDED");
    await tx.$executeRaw`WITH expired AS(UPDATE reservation SET state='expired' WHERE tenant=${f.tenant}::uuid AND state='reserved' AND ends<=clock_timestamp() RETURNING quantity) UPDATE quota_usage SET reserved=reserved-(SELECT coalesce(sum(quantity),0) FROM expired) WHERE tenant=${f.tenant}::uuid`;
    const [prior] = await tx.$queryRaw<
      { actor: string; quantity: number; state: string }[]
    >`SELECT actor,quantity,state FROM reservation WHERE tenant=${f.tenant}::uuid AND id=${id}::uuid`;
    if (prior && (prior.actor !== f.actor || prior.quantity !== quantity))
      throw new Denied("RESERVATION_CONFLICT", 409);
    if (operation === "reserve") {
      if (prior) return prior.state;
      const updated =
        await tx.$executeRaw`UPDATE quota_usage SET reserved=reserved+${quantity}::int WHERE tenant=${f.tenant}::uuid AND used::bigint+reserved+${quantity}::bigint<=${f.limit}::int`;
      if (!updated) throw new Denied("QUOTA_EXCEEDED", 409);
      await tx.$executeRaw`INSERT INTO reservation VALUES(${f.tenant}::uuid,${id}::uuid,${f.actor}::uuid,${quantity}::int,clock_timestamp()+${ttlSeconds}::int*interval '1 second','reserved')`;
      return "reserved";
    }
    if (!prior) throw new Denied("RESERVATION_CONFLICT", 409);
    if (prior.state !== "reserved") return prior.state;
    const state = operation === "consume" ? "used" : "released";
    const changed =
      await tx.$executeRaw`UPDATE reservation SET state=${state} WHERE tenant=${f.tenant}::uuid AND id=${id}::uuid AND ends>clock_timestamp()`;
    if (!changed) throw new Denied("RESERVATION_EXPIRED", 409);
    await tx.$executeRaw`UPDATE quota_usage SET reserved=reserved-${quantity}::int,used=used+${state === "used" ? quantity : 0}::int WHERE tenant=${f.tenant}::uuid`;
    return state;
  });
}
