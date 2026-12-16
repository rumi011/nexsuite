import { Queue, Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

export interface OutboxJobPayload {
  eventId: string;
  tenantId: string;
  kind: string;
  version: number;
  actorId: string;
  actionCode: string;
  recordId: string;
}

export interface SseHint {
  eventId: string;
  tenantId: string;
  type: string;
  version: number;
}

export class WorkerAuthorizationError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "WorkerAuthorizationError";
    this.code = code;
  }
}

export class OutboxRelay {
  private dispatcherPool: Pool;
  private queue: Queue<OutboxJobPayload>;
  private maxAttempts: number;

  constructor(
    dispatcherPool: Pool,
    queueRedis: Redis,
    queueName = "nexsuite-outbox",
    maxAttempts = 3,
  ) {
    this.dispatcherPool = dispatcherPool;
    this.maxAttempts = maxAttempts;
    this.queue = new Queue<OutboxJobPayload>(queueName, {
      connection: queueRedis,
      defaultJobOptions: {
        attempts: maxAttempts,
        backoff: { type: "exponential", delay: 50 },
        removeOnComplete: 50,
        removeOnFail: 50,
      },
    });
  }

  async pollOnce(
    metadataResolver: (
      eventId: string,
      tenantId: string,
    ) => { actorId: string; actionCode: string; recordId: string },
  ): Promise<{ claimed: number; deadLettered: number }> {
    const client = await this.dispatcherPool.connect();
    let claimed = 0;
    let deadLettered = 0;
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{
        tenant: string;
        event: string;
        kind: string;
        attempts: number;
        version: string;
      }>(
        `SELECT tenant, event, kind, attempts, version
         FROM public.outbox
         WHERE (state = 'pending' AND next_attempt_at <= clock_timestamp())
            OR (state = 'claimed' AND claimed_at < clock_timestamp() - interval '5 seconds')
         ORDER BY next_attempt_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 20`,
      );

      for (const row of rows) {
        if (row.attempts >= this.maxAttempts) {
          await client.query(
            `UPDATE public.outbox
             SET state = 'dead', last_error = 'MAX_ATTEMPTS_EXCEEDED'
             WHERE event = $1::uuid`,
            [row.event],
          );
          deadLettered++;
          continue;
        }
        await client.query(
          `UPDATE public.outbox
           SET state = 'claimed', claimed_at = clock_timestamp(), attempts = attempts + 1
           WHERE event = $1::uuid`,
          [row.event],
        );
        const meta = metadataResolver(row.event, row.tenant);
        await this.queue.add(
          row.kind,
          {
            eventId: row.event,
            tenantId: row.tenant,
            kind: row.kind,
            version: Number(row.version),
            actorId: meta.actorId,
            actionCode: meta.actionCode,
            recordId: meta.recordId,
          },
          { jobId: row.event },
        );
        claimed++;
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return { claimed, deadLettered };
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export function createTenantWorker(
  workerPool: Pool,
  queueRedis: Redis,
  options: {
    queueName?: string;
    onSideEffect: (job: OutboxJobPayload) => Promise<void> | void;
    onSseHint?: (hint: SseHint) => void;
    onDenied?: (job: OutboxJobPayload, code: string) => void;
  },
): Worker<OutboxJobPayload> {
  const queueName = options.queueName ?? "nexsuite-outbox";
  return new Worker<OutboxJobPayload>(
    queueName,
    async (job: Job<OutboxJobPayload>) => {
      const data = job.data;
      const client = await workerPool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT set_config('nex.tenant', $1, true), set_config('nex.event', $2, true)",
          [data.tenantId, data.eventId],
        );

        // 1. Live authorization recheck at job execution time
        const authRes = await client.query<{
          auth: { authorized: boolean; code: string; version?: number };
        }>(
          "SELECT authority.worker_authorized($1::uuid, $2::uuid, $3, $4::uuid) AS auth",
          [data.tenantId, data.actorId, data.actionCode, data.recordId],
        );
        const auth = authRes.rows[0]?.auth;
        if (!auth?.authorized) {
          const code = auth?.code ?? "ACTION_FORBIDDEN";
          await client.query(
            `UPDATE public.outbox
             SET state = 'dead', last_error = $1
             WHERE tenant = $2::uuid AND event = $3::uuid AND state = 'claimed'`,
            [code, data.tenantId, data.eventId],
          );
          await client.query("COMMIT");
          options.onDenied?.(data, code);
          return;
        }

        // 2. Idempotent receipt guard
        const receipt = await client.query(
          `INSERT INTO public.worker_receipt (tenant, event, actor)
           VALUES ($1::uuid, $2::uuid, $3::uuid)
           ON CONFLICT (tenant, event) DO NOTHING`,
          [data.tenantId, data.eventId, data.actorId],
        );

        if ((receipt.rowCount ?? 0) > 0) {
          await options.onSideEffect(data);

          // 3. Revalidate before delivery/completion
          const deliveryAuth = await client.query<{
            auth: { authorized: boolean; code: string; version?: number };
          }>(
            "SELECT authority.worker_authorized($1::uuid, $2::uuid, $3, $4::uuid) AS auth",
            [data.tenantId, data.actorId, data.actionCode, data.recordId],
          );
          if (!deliveryAuth.rows[0]?.auth.authorized) {
            const code = deliveryAuth.rows[0]?.auth.code ?? "ACTION_FORBIDDEN";
            await client.query("ROLLBACK");
            options.onDenied?.(data, code);
            throw new WorkerAuthorizationError(code);
          }
        }

        await client.query(
          `UPDATE public.outbox
           SET state = 'done', completed_at = clock_timestamp(), last_error = NULL
           WHERE tenant = $1::uuid AND event = $2::uuid AND state = 'claimed'`,
          [data.tenantId, data.eventId],
        );
        await client.query("COMMIT");

        options.onSseHint?.({
          eventId: data.eventId,
          tenantId: data.tenantId,
          type: data.kind,
          version: auth.version ?? data.version,
        });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    {
      connection: queueRedis,
      concurrency: 4,
    },
  );
}
