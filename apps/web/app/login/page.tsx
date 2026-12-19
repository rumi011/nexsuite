"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useState, type FormEvent } from "react";
import { Button, Feedback, Field } from "../components/admin-ui";
import styles from "./login.module.css";

const emailKey = "nexsuite.remembered-email";
type Company = { id: string; name: string };

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(emailKey);
      if (saved) {
        setEmail(saved);
        setRemember(true);
      }
    } catch {}
    setReady(true);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/v1/auth/context", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => {
        if (response.ok && !controller.signal.aborted)
          window.location.replace("/dashboard");
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    const membership = form.get("membership");
    const submittedEmail = String(form.get("email") ?? email);
    const submittedPassword = String(form.get("password") ?? password);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: submittedEmail,
          password: submittedPassword,
          ...(membership ? { membership } : {}),
        }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (Array.isArray(result.companies)) {
        setEmail(submittedEmail);
        setPassword(submittedPassword);
        setCompanies(result.companies);
        return;
      }
      try {
        if (remember) localStorage.setItem(emailKey, submittedEmail.trim());
        else localStorage.removeItem(emailKey);
      } catch {}
      setPassword("");
      window.location.replace("/dashboard");
    } catch {
      setError("Sign-in failed. Check your email and password and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.surface}>
      <section className={styles.card} aria-labelledby="login-heading">
        <Image
          className={styles.brand}
          src="/nexsuite-logo.png"
          alt="NexSuite"
          width={2020}
          height={768}
          sizes="(max-width: 480px) 210px, 240px"
        />
        <h1 id="login-heading">
          {companies.length ? "Choose a company" : "Sign in to NexSuite"}
        </h1>
        {error && <Feedback error>{error}</Feedback>}
        <form method="post" onSubmit={submit}>
          {companies.length ? (
            <Field label="Company">
              <select name="membership" required>
                <option value="">Select a company</option>
                {companies.map((company) => (
                  <option key={company.id} value={company.id}>
                    {company.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <>
              <Field label="Email">
                <input
                  name="email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  maxLength={254}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </Field>
              <Field label="Password">
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  maxLength={1024}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </Field>
              <div className={styles.options}>
                <label>
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(event) => {
                      setRemember(event.target.checked);
                      if (!event.target.checked) {
                        try {
                          localStorage.removeItem(emailKey);
                        } catch {}
                      }
                    }}
                  />{" "}
                  Remember my email
                </label>
                <Link href="/security">Forgot password?</Link>
              </div>
            </>
          )}
          <Button disabled={!ready || busy}>
            {busy ? "Signing in…" : companies.length ? "Continue" : "Sign in"}
          </Button>
          {companies.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCompanies([]);
                setPassword("");
                setError("");
              }}
            >
              Back to sign in
            </button>
          )}
        </form>
      </section>
    </main>
  );
}
