import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { Pool } from "pg";

type Event = { company_id: string; access_version: number };
const queueName = "license-refresh";

export function startLicenseOutbox() {
  const {
    NEX_OUTBOX_DATABASE_URL,
    NEX_TENANT_WORKER_DATABASE_URL,
    NEX_REDIS_QUEUE_URL,
  } = process.env;
  if (
    !NEX_OUTBOX_DATABASE_URL &&
    !NEX_TENANT_WORKER_DATABASE_URL &&
    !NEX_REDIS_QUEUE_URL
  )
    return;
  if (
    !NEX_OUTBOX_DATABASE_URL ||
    !NEX_TENANT_WORKER_DATABASE_URL ||
    !NEX_REDIS_QUEUE_URL
  )
    throw new Error("License outbox requires all three scoped connections.");

  const pools = [NEX_OUTBOX_DATABASE_URL, NEX_TENANT_WORKER_DATABASE_URL].map(
    (connectionString) =>
      new Pool({
        connectionString,
        max: 2,
        connectionTimeoutMillis: 1500,
        statement_timeout: 2000,
      }),
  );
  const [dispatcher, delivery] = pools as [Pool, Pool];
  for (const pool of pools)
    pool.on("error", () =>
      console.error("License outbox database unavailable"),
    );
  const publishing = new Redis(NEX_REDIS_QUEUE_URL, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  const consuming = new Redis(NEX_REDIS_QUEUE_URL, {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue<Event>(queueName, { connection: publishing });
  const worker = new Worker<Event>(
    queueName,
    async ({ data }) => {
      await delivery.query("SELECT authority.deliver_license_event($1,$2)", [
        data.company_id,
        data.access_version,
      ]);
    },
    { connection: consuming },
  );
  const queueUnavailable = () =>
    console.error("License refresh queue unavailable");
  publishing.on("error", queueUnavailable);
  consuming.on("error", queueUnavailable);
  queue.on("error", queueUnavailable);
  worker.on("error", queueUnavailable);
  worker.on("failed", () => console.error("License refresh delivery failed"));

  let running = false;
  const timer = setInterval(async () => {
    if (running || publishing.status !== "ready") return;
    running = true;
    try {
      const { rows } = await dispatcher.query<Event>(
        "SELECT * FROM authority.pending_license_events()",
      );
      if (rows.length)
        await queue.addBulk(
          rows.map((event) => ({
            name: "refresh",
            data: event,
            opts: {
              jobId: event.company_id + "-" + event.access_version,
              attempts: 8,
              backoff: { type: "exponential", delay: 1000 },
              removeOnComplete: { age: 3600, count: 1000 },
              removeOnFail: false,
            },
          })),
        );
    } catch {
      console.error("License outbox relay will retry");
    } finally {
      running = false;
    }
  }, 1000);
  timer.unref();
}
