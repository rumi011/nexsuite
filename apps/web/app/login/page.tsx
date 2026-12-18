"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Panel } from "@nexsuite/ui";

type Context = { realm: string; company: string | null; role: string | null };
export default function Login() {
  const [realm, setRealm] = useState("company");
  const [context, setContext] = useState<Context | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/v1/auth/context", { cache: "no-store" })
      .then(async (r) => {
        if (r.ok) setContext(await r.json());
      })
      .catch(() => setError("Could not check your session."))
      .finally(() => setBusy(false));
  }, []);
  async function action(
    path: string,
    input?: Record<string, FormDataEntryValue>,
  ) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(input ? { body: JSON.stringify(input) } : {}),
      });
      if (!response.ok) throw new Error();
      if (path === "logout") {
        setContext(null);
        return;
      }
      const current = await fetch("/api/v1/auth/context", {
        cache: "no-store",
      });
      if (!current.ok) throw new Error();
      setContext(await current.json());
    } catch {
      setError(
        path === "login"
          ? "Sign-in failed. Check your details and authenticator code, then try again."
          : "Could not update your session.",
      );
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    void action("login", { company: "", ...data });
  }
  return (
    <>
      <header>
        <strong>NexSuite</strong>
      </header>
      <main className="auth">
        <h1>{context ? "Your session" : "Sign in"}</h1>
        <Panel>
          <p>
            <Link href="/security">Account security</Link>
          </p>
          {error && <p role="alert">{error}</p>}
          {context ? (
            <>
              <p>
                {context.company ?? "Platform"}
                {context.role ? " / " + context.role.replaceAll("_", " ") : ""}
              </p>
              <button disabled={busy} onClick={() => void action("logout")}>
                Sign out
              </button>
            </>
          ) : (
            <form onSubmit={submit}>
              <label>
                Account type
                <select
                  name="realm"
                  value={realm}
                  onChange={(e) => setRealm(e.target.value)}
                >
                  <option value="company">Company</option>
                  <option value="platform">Platform</option>
                </select>
              </label>
              {realm === "company" && (
                <label>
                  Company code
                  <input name="company" required maxLength={63} />
                </label>
              )}
              <label>
                {realm === "company" ? "Login" : "Email"}
                <input
                  name="login"
                  required
                  autoComplete="username"
                  maxLength={254}
                />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  maxLength={1024}
                />
              </label>
              <label>
                Authenticator or recovery code
                <input
                  name="code"
                  required

                  autoComplete="one-time-code"
                  maxLength={43}
                />
              </label>
              <button disabled={busy}>
                {busy ? "Please wait..." : "Sign in"}
              </button>
            </form>
          )}
        </Panel>
      </main>
    </>
  );
}
