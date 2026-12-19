"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AuthFrame, Button, DetailTable } from "../components/admin-ui";

const labels = {
  reset: "Reset password",
  change: "Change password",
} as const;
type Mode = keyof typeof labels;
export default function Security() {
  const [session, setSession] = useState<{
    realm: string;
    company: string | null;
    role: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/auth/context", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.ok) setSession(await response.json());
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const [mode, setMode] = useState<Mode>("reset");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/v1/auth/password/" + mode, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error();
      form.reset();
      setStatus("Password updated. Sign in again.");
    } catch {
      setStatus(
        "Request rejected. Check your details or request a fresh code from your administrator.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame
      title="Account security"
      description="Manage your password or use the one-time reset code from your administrator."
    >
      <form key={mode} onSubmit={submit}>
        <label>
          Action
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as Mode);
              setStatus("");
            }}
          >
            {Object.entries(labels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {mode === "change" ? (
          <label>
            Current password
            <input
              required
              name="current"
              type="password"
              autoComplete="current-password"
            />
          </label>
        ) : (
          <label>
            Reset code
            <input
              required
              name="token"
              type="password"
              autoComplete="off"
              minLength={43}
              maxLength={43}
            />
          </label>
        )}
        <label>
          New password
          <input
            required
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={1024}
          />
        </label>

        <Button disabled={busy}>
          {busy ? "Please wait..." : labels[mode]}
        </Button>
      </form>
      <p role="status">{status}</p>

      {session && (
        <section>
          <h2>Session details</h2>
          <DetailTable
            rows={[
              ["Realm", session.realm],
              ["Role", session.role ?? "User"],
              ...(session.company
                ? [["Company", session.company] as const]
                : []),
            ]}
          />
        </section>
      )}
      <p className="ns-auth-link">
        <Link href="/login">Back to NexSuite</Link>
      </p>
    </AuthFrame>
  );
}
