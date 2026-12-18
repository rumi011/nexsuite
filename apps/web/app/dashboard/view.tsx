"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  CompanyLayout,
  PlatformLayout,
  type SessionContext,
} from "../components/workspace";
export function DashboardClient({ context }: { context: SessionContext }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const router = useRouter();
  async function logout() {
    setBusy(true);
    try {
      const result = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!result.ok) throw new Error();
      router.replace("/login");
      router.refresh();
    } catch {
      setError("Could not sign out. Try again.");
      setBusy(false);
    }
  }
  const Layout = context.realm === "platform" ? PlatformLayout : CompanyLayout;
  return (
    <Layout
      context={context}
      busy={busy}
      error={error}
      logout={() => void logout()}
    />
  );
}
