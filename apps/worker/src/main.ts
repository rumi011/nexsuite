import { createServer } from "node:http";
import type { ProcessHealth } from "@nexsuite/contracts";
import { startLicenseOutbox } from "./license-outbox";
startLicenseOutbox();
const health: ProcessHealth = { service: "worker", status: "up" };
createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/health") {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify(health));
}).listen(Number(process.env.WORKER_PORT ?? 4001), "127.0.0.1");
