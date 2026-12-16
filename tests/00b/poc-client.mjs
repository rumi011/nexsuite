import { PrismaClient } from "./.local/client/client.ts";
import { PrismaPg } from "@prisma/adapter-pg";
export function pocClient(config, max = 4) {
  return new PrismaClient({
    adapter: new PrismaPg({ ...config, max, connectionTimeoutMillis: 1200 }),
  });
}
