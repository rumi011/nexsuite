import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Feedback, PageHeading } from "../components/admin-ui";

export default async function LicenseDetailsPage() {
  const token = (await cookies()).get("nex_access")?.value;
  if (!token) redirect("/login");
  const response = await fetch(
    "http://127.0.0.1:" +
      (process.env.API_PORT ?? "4000") +
      "/api/v1/auth/license-summary",
    {
      headers: { Cookie: "nex_access=" + token },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    },
  );
  if (response.status === 401 || response.status === 403)
    redirect("/dashboard");
  const license = response.ok ? await response.json() : null;
  return (
    <main className="ns-workspace">
      <PageHeading
        parent="Company"
        title="License details"
        description="Current company license status."
      />
      <Link href="/dashboard">Back to workspace</Link>
      {license ? (
        <section className="ns-card">
          <p>Status: {license.state}</p>
          {license.endsAt && (
            <p>Term ends: {new Date(license.endsAt).toLocaleString()}</p>
          )}
        </section>
      ) : (
        <Feedback error>License authority is unavailable.</Feedback>
      )}
    </main>
  );
}
