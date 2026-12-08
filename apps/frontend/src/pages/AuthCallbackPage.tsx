import { useEffect } from "react";
import { LoadingState } from "../components/ui/loading-state";

export default function AuthCallbackPage() {
  useEffect(() => {
    const qs = window.location.search;
    const params = new URLSearchParams(qs);
    if (params.get("error")) {
      window.location.replace("/login?error=provider_error");
      return;
    }
    window.location.href = `/v1/auth/callback${qs}`;
  }, []);

  return (
    <div className="flex items-center justify-center min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div role="status">
        <LoadingState variant="spinner" className="text-lg p-8">
          Completing sign-in…
        </LoadingState>
      </div>
    </div>
  );
}
