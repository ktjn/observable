import { Button } from "../components/ui/button";
import { useRuntime } from "../hooks/useRuntime";
import { useSearch } from "@tanstack/react-router";
import { useEffect } from "react";

const ERROR_MESSAGES: Record<string, string> = {
  session_expired: "Your sign-in session expired. Please try again.",
  auth_failed: "Sign-in failed. Please try again.",
  no_access: "Your account has no access to this workspace.",
  provider_error: "The identity provider is unavailable. Try again shortly.",
  server_error: "An internal error occurred. Please try again.",
};

export default function LoginPage() {
  const runtime = useRuntime();
  const { error } = useSearch({ from: "/login" });
  const errorMessage = error ? (ERROR_MESSAGES[error] ?? "Sign-in failed. Please try again.") : null;

  useEffect(() => {
    if (!error) {
      runtime.auth.login();
    }
  }, [error, runtime]);

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-[var(--bg)] text-[var(--text)] p-8 gap-6">
      <div className="text-center space-y-2">
        <h1 className="text-4xl font-bold tracking-tight">Observable</h1>
        <p className="text-sm text-[var(--muted)]">
          Sign in with your organization's identity provider to access Observable.
        </p>
      </div>
      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)] max-w-sm text-center"
        >
          {errorMessage}
        </div>
      ) : (
        <p role="status" className="text-sm text-[var(--muted)]">
          Redirecting to sign-in…
        </p>
      )}
      <Button onClick={() => runtime.auth.login()} className="px-8 h-12">
        Sign in
      </Button>
    </div>
  );
}
