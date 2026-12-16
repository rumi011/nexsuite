import type { Prisma, PrismaClient } from "./.local/client/client.ts";

export interface MembershipContext {
  tenant: string;
  session: string;
}
export interface Posting {
  id: string;
  seat: string;
  amount: string;
}

export function tenantTransaction<T>(
  client: PrismaClient,
  context: MembershipContext,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return client.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('nex.session', ${context.session}, true), set_config('nex.tenant', ${context.tenant}, true)`;
      const [verified] = await tx.$queryRaw<
        { tenant: string | null }[]
      >`SELECT authority.current_tenant()::text AS tenant`;
      if (!verified?.tenant || verified.tenant !== context.tenant)
        throw new Error("Invalid tenant membership");
      return run(tx);
    },
    { isolationLevel: "ReadCommitted", maxWait: 3000, timeout: 5000 },
  );
}

export async function postBooking(
  tx: Prisma.TransactionClient,
  tenant: string,
  posting: Posting,
) {
  const { id, seat, amount } = posting;
  if (!/^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(amount) || amount === "0.00")
    throw new Error("Invalid amount");
  const created = await tx.booking.createMany({
    data: [{ tenant, id, seat, amount }],
    skipDuplicates: true,
  });
  if (!created.count) {
    const prior = await tx.booking.findUniqueOrThrow({
      where: { tenant_id: { tenant, id } },
    });
    if (prior.seat !== seat || prior.amount.toFixed(2) !== amount)
      throw new Error("Conflicting source replay");
    return "replayed";
  }
  const reserved =
    await tx.$executeRaw`UPDATE public.seat SET remaining=remaining-1 WHERE tenant=${tenant}::uuid AND id=${seat}::uuid AND remaining>0`;
  if (reserved !== 1) throw new Error("Capacity unavailable");
  await tx.voucher.create({ data: { tenant, id } });
  await tx.entry.createMany({
    data: ["debit", "credit"].map((side) => ({ tenant, id, side, amount })),
  });
  await tx.$executeRaw`INSERT INTO public.outbox(tenant,id) VALUES(${tenant}::uuid,${id}::uuid)`;
  return "posted";
}

/** Retry only an idempotent posting whose transaction PostgreSQL rolled back. */
export async function submitBooking(
  client: PrismaClient,
  context: MembershipContext,
  posting: Posting,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tenantTransaction(client, context, (tx) =>
        postBooking(tx, context.tenant, posting),
      );
    } catch (error) {
      if (
        attempt >= 3 ||
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "P2034"
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
    }
  }
}
