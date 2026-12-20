import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { SessionContext } from "../../components/workspace";
export async function currentSession(): Promise<SessionContext | null> {
  const cookie = (await cookies()).get("nex_access")?.value;
  if (!cookie) return null;
  const result = await fetch(
    "http://127.0.0.1:" +
      (process.env.API_PORT ?? "4000") +
      "/api/v1/auth/context",
    {
      headers: { Cookie: "nex_access=" + cookie },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    },
  );
  if (result.status === 401) return null;
  if (!result.ok) throw new Error("Session authority is currently unavailable");
  return (await result.json()) as SessionContext;
}
export async function requireSession() {
  return (await currentSession()) ?? redirect("/login");
}
