import type { Pool, PoolClient } from "pg";

export interface TenantContext {
  tenantId: string;
  sessionToken: string;
}

export class TenantContextError extends Error {
  constructor(message = "Invalid tenant membership") {
    super(message);
    this.name = "TenantContextError";
  }
}

export async function runTenantTransaction<T>(
  pool: Pool,
  ctx: TenantContext,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!ctx.tenantId || !ctx.sessionToken) {
    throw new TenantContextError("Missing tenant context");
  }
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT set_config('nex.tenant', $1, true), set_config('nex.session', $2, true)",
      [ctx.tenantId, ctx.sessionToken],
    );
    const check = await client.query<{ tenant_id: string | null }>(
      "SELECT authority.current_tenant() AS tenant_id",
    );
    if (check.rows[0]?.tenant_id !== ctx.tenantId) {
      throw new TenantContextError("Invalid tenant membership");
    }
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw err;
  } finally {
    client.release(discard);
  }
}
