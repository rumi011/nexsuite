"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AuthFrame, Button, Feedback } from "../components/admin-ui";
import { useRouter } from "next/navigation";

export default function Login() {
  const [realm, setRealm] = useState("company");
  const router = useRouter();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/v1/auth/context", { cache: "no-store" })
      .then(async (r) => {
        if (r.ok) router.replace("/dashboard");
      })
      .catch(() => setError("Could not check your session."))
      .finally(() => setBusy(false));
  }, [router]);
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
      router.replace("/dashboard");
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
    <AuthFrame
      title="Sign in"
      description="Use your NexSuite account and authenticator to continue."
    >
      {error && <Feedback error>{error}</Feedback>}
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
        <Button disabled={busy}>{busy ? "Please wait..." : "Sign in"}</Button>
      </form>
      <p className="ns-auth-link">
        <Link href="/security">Account security</Link>
      </p>
    </AuthFrame>
  );
}
