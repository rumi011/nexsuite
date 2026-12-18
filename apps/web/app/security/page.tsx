"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Panel } from "@nexsuite/ui";

const labels = {
  enroll: "Enroll authenticator",
  reset: "Reset password",
  change: "Change password",
} as const;
type Mode = keyof typeof labels;
export default function Security() {
  const [mode, setMode] = useState<Mode>("enroll");
  const [secret, setSecret] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch(
        "/api/v1/auth/" +
          (mode === "enroll" ? "mfa/enroll" : "password/" + mode),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) throw new Error();
      if (mode === "enroll") {
        const result = await response.json();
        if (result.secret) setSecret(result.secret);
        else {
          setSecret("");
          setCodes(result.recoveryCodes);
          form.reset();
          setStatus(
            "Authenticator enrolled. Save your recovery codes privately.",
          );
        }
      } else {
        form.reset();
        setStatus("Password updated. Sign in again.");
      }
    } catch {
      setStatus(
        "Request rejected. Check your details or request a fresh code from your administrator.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header>
        <strong>NexSuite</strong>
        <Link href="/login">Sign in</Link>
      </header>
      <main className="auth">
        <h1>Account security</h1>
        <Panel>
          <form key={mode} onSubmit={submit}>
            <label>
              Action
              <select
                value={mode}
                onChange={(event) => {
                  setMode(event.target.value as Mode);
                  setSecret("");
                  setCodes([]);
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
                {mode === "enroll" ? "Enrollment code" : "Reset code"}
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
            {mode !== "enroll" && (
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
            )}
            {secret && (
              <>
                <p>Enter this setup key in your authenticator.</p>
                <code className="auth-code">{secret}</code>
                <label>
                  Authenticator code
                  <input
                    required
                    name="code"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                  />
                </label>
              </>
            )}
            <button disabled={busy}>
              {busy
                ? "Please wait..."
                : secret
                  ? "Confirm authenticator"
                  : labels[mode]}
            </button>
          </form>
          <p role="status">{status}</p>
          {codes.length > 0 && (
            <ul className="auth-code">
              {codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          )}
        </Panel>
      </main>
    </>
  );
}
