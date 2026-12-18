import { Pool, type PoolConfig } from "pg";

export function createRolePool(config: PoolConfig): Pool {
  return new Pool({
    max: 10,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 3_000,
    ...config,
  });
}
