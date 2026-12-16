import { Panel } from "@nexsuite/ui";
export const dynamic = "force-dynamic";
export default async function Home() {
  const response = await fetch(
    "http://127.0.0.1:" + (process.env.API_PORT ?? "4000") + "/api/v1/ready",
    { cache: "no-store", signal: AbortSignal.timeout(2500) },
  ).catch(() => null);
  return (
    <>
      <header>
        <strong>NexSuite</strong>
        <span>Local development</span>
      </header>
      <main>
        <h1>Workspace status</h1>
        <Panel>
          <h2>Service availability</h2>
          <dl>
            <div>
              <dt>Web application</dt>
              <dd>Available</dd>
            </div>
            <div>
              <dt>API and database</dt>
              <dd>{response?.ok ? "Ready" : "Unavailable"}</dd>
            </div>
          </dl>
        </Panel>
      </main>
    </>
  );
}
