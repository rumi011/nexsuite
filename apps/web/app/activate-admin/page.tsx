"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AuthFrame, Button, Feedback, Field } from "../components/admin-ui";

export default function ActivateAdminPage() {
  const [code, setCode] = useState("");
  const [team, setTeam] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const fragment = location.hash.slice(1);
    const token = fragment.startsWith("team.") ? fragment.slice(5) : fragment;
    setTeam(fragment.startsWith("team."));
    if (/^[A-Za-z0-9_-]{43}$/.test(token)) setCode(token);
    if (token) history.replaceState(null, "", location.pathname);
  }, []);
  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = form.get("password");
    setError("");
    if (password !== form.get("confirm")) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(
        team
          ? "/api/v1/auth/team/activate"
          : "/api/v1/auth/initial-admin/activate",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, password }),
        },
      );
      if (!response.ok) throw new Error();
      setCode("");
      setDone(true);
    } catch {
      setError(
        "Activation failed. Check with the administrator who invited you.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame
      title="Activate your account"
      description={
        team
          ? "Set a password for your company account."
          : "Set a password for your company administrator account."
      }
    >
      {error && <Feedback error>{error}</Feedback>}
      {done ? (
        <Feedback>
          Account activated. Sign in using your registered email.
        </Feedback>
      ) : code ? (
        <form method="post" onSubmit={activate}>
          <Field label="New password">
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={1024}
              required
            />
          </Field>
          <Field label="Confirm password">
            <input
              type="password"
              name="confirm"
              autoComplete="new-password"
              minLength={12}
              maxLength={1024}
              required
            />
          </Field>
          <Button disabled={busy}>Activate account</Button>
        </form>
      ) : (
        <p>Open the private activation link from your administrator.</p>
      )}
      <Link href="/login">Sign in to NexSuite</Link>
    </AuthFrame>
  );
}
