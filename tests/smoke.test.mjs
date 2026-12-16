import assert from "node:assert/strict";
import test from "node:test";
const origin = (port) => "http://127.0.0.1:" + port;
test("web serves the workspace status page", async () => {
  const response = await fetch(origin(process.env.PORT ?? 3000));
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Workspace status/);
});
for (const [service, port, path] of [
  ["api", process.env.API_PORT ?? 4000, "/api/v1/health"],
  ["worker", process.env.WORKER_PORT ?? 4001, "/health"],
]) {
  test(service + " reports its own process identity", async () => {
    const response = await fetch(origin(port) + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { service, status: "up" });
  });
}
test("API readiness authenticates to PostgreSQL", async () => {
  const response = await fetch(
    origin(process.env.API_PORT ?? 4000) + "/api/v1/ready",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ready" });
});
