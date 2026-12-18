import { PrismaClient } from "./.local/client/client.ts";
import { PrismaPg } from "@prisma/adapter-pg";
export function pocClient(config, max = 4, PoolClass) {
  const options = { ...config, max, connectionTimeoutMillis: 1200 };
  return new PrismaClient({
    adapter: PoolClass
      ? new PrismaPg(new PoolClass(options), { disposeExternalPool: true })
      : new PrismaPg(options),
  });
}
