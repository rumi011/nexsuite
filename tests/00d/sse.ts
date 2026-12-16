import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Pool } from "pg";
import type { SseHint } from "./outbox-relay.ts";

interface ClientStream {
  tenantId: string;
  sessionToken: string;
  res: ServerResponse;
}

export class TenantSseServer {
  private server: Server;
  private clients = new Set<ClientStream>();
  private runtimePool: Pool;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private maxPerTenant: number;

  constructor(runtimePool: Pool, maxPerTenant = 10) {
    this.runtimePool = runtimePool;
    this.maxPerTenant = maxPerTenant;
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
  }

  private async verifySession(
    tenantId: string,
    sessionToken: string,
  ): Promise<boolean> {
    const client = await this.runtimePool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('nex.tenant', $1, true), set_config('nex.session', $2, true)",
        [tenantId, sessionToken],
      );
      const { rows } = await client.query<{
        ok: boolean;
      }>(
        `SELECT (
          authority.current_tenant() = $1::uuid
          AND coalesce((authority.facts('travel.booking.read', NULL)->>'active')::boolean, false)
        ) AS ok`,
        [tenantId],
      );
      await client.query("COMMIT");
      return Boolean(rows[0]?.ok);
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      return false;
    } finally {
      client.release();
    }
  }

  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (req.url !== "/api/v1/events" || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    const tenantId = String(req.headers["x-tenant-id"] ?? "");
    const sessionToken = String(req.headers["x-session-token"] ?? "");
    if (!tenantId || !sessionToken) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "UNAUTHORIZED" }));
      return;
    }

    const valid = await this.verifySession(tenantId, sessionToken);
    if (!valid) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "ACTION_FORBIDDEN" }));
      return;
    }

    const activeForTenant = [...this.clients].filter(
      (c) => c.tenantId === tenantId,
    ).length;
    if (activeForTenant >= this.maxPerTenant) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "SSE_CONNECTION_LIMIT" }));
      return;
    }

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    const stream: ClientStream = { tenantId, sessionToken, res };
    this.clients.add(stream);

    const lastEventId = req.headers["last-event-id"];
    if (lastEventId) {
      // Instruct client to refetch /me/context on reconnect
      res.write(
        `event: context.sync\ndata: ${JSON.stringify({ refetch: true, afterEventId: String(lastEventId) })}\n\n`,
      );
    } else {
      res.write(": connected\n\n");
    }

    req.on("close", () => {
      this.clients.delete(stream);
    });
  }

  publishHint(hint: SseHint): void {
    // Minimal refresh hint only: no PII, no business payload
    const payload = JSON.stringify({
      eventId: hint.eventId,
      type: hint.type,
      version: hint.version,
    });
    const frame = `id: ${hint.eventId}\nevent: access.changed\ndata: ${payload}\n\n`;
    for (const client of this.clients) {
      if (client.tenantId === hint.tenantId) {
        client.res.write(frame);
      }
    }
  }

  async revalidateAll(): Promise<void> {
    for (const client of [...this.clients]) {
      const ok = await this.verifySession(client.tenantId, client.sessionToken);
      if (!ok) {
        client.res.write(
          `event: session.revoked\ndata: ${JSON.stringify({ refetch: true })}\n\n`,
        );
        client.res.end();
        this.clients.delete(client);
      }
    }
  }

  activeCount(tenantId?: string): number {
    if (!tenantId) return this.clients.size;
    return [...this.clients].filter((c) => c.tenantId === tenantId).length;
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, "127.0.0.1", () => resolve());
    });
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        client.res.write(": heartbeat\n\n");
      }
    }, 5000);
    const addr = this.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Invalid SSE server address");
    }
    return addr.port;
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      client.res.end();
    }
    this.clients.clear();
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}
