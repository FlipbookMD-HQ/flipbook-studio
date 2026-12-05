import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { ApiError } from "../../shared/api";
import { ApiRequestError, login } from "../api";
import { safeNextUrl, useAuth } from "../auth";
import { ErrorNotice } from "./Shell";

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: (error as Error).message };

export function LoginScreen() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await login({ username, password });
      auth?.setSession({
        mode: "team",
        setupRequired: false,
        user: result.user,
        csrfToken: result.csrfToken,
      });
      navigate(safeNextUrl(searchParams.get("next")), { replace: true });
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-screen" data-testid="login-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="brand-wordmark">
            Flipbook <span>Studio</span>
          </span>
          <span className="tag">Team mode</span>
        </div>
        <h1>Sign in</h1>
        <p className="muted">Enter your team account credentials to access this Studio workspace.</p>
        {error ? <ErrorNotice error={error} /> : null}
        <form onSubmit={(event) => void handleSubmit(event)} className="auth-form">
          <label className="field">
            <span>Username</span>
            <input
              name="username"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
