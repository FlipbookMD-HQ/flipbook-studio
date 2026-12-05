import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { ApiError } from "../../shared/api";
import { ApiRequestError, setupAdmin } from "../api";
import { useAuth } from "../auth";
import { ErrorNotice } from "./Shell";

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: (error as Error).message };

export function SetupAdminScreen() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("admin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const fields = (error?.details?.fields as Record<string, string> | undefined) ?? {};

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await setupAdmin({ username, displayName, email, password });
      auth?.setSession({
        mode: "team",
        setupRequired: false,
        user: result.user,
        csrfToken: result.csrfToken,
      });
      navigate("/", { replace: true });
    } catch (err) {
      const apiError = asApiError(err);
      if (apiError.code === "AUTH_ALREADY_SETUP") {
        auth?.setSession({
          mode: "team",
          setupRequired: false,
          user: null,
          csrfToken: null,
        });
        navigate("/login", { replace: true });
        return;
      }
      setError(apiError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-screen" data-testid="setup-admin-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="brand-wordmark">
            Flipbook <span>Studio</span>
          </span>
          <span className="tag accent">Team setup</span>
        </div>
        <h1>Create Admin account</h1>
        <p className="muted">
          This one-time setup creates the first Team Admin account and locks the setup route. Your display
          name and email are used for version history commits.
        </p>
        {error ? <ErrorNotice error={error} /> : null}
        <form onSubmit={(event) => void handleSubmit(event)} className="auth-form">
          <label className="field">
            <span>Username</span>
            <input
              name="username"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              aria-invalid={Boolean(fields.username)}
              required
            />
            {fields.username ? <span className="field-error">{fields.username}</span> : null}
          </label>
          <label className="field">
            <span>Display name</span>
            <input
              name="displayName"
              autoComplete="name"
              placeholder="Ada Lovelace"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              aria-invalid={Boolean(fields.displayName)}
              required
            />
            {fields.displayName ? <span className="field-error">{fields.displayName}</span> : null}
          </label>
          <label className="field">
            <span>Git email</span>
            <input
              name="email"
              type="email"
              autoComplete="email"
              placeholder="ada@team.local"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={Boolean(fields.email)}
              required
            />
            {fields.email ? <span className="field-error">{fields.email}</span> : null}
          </label>
          <label className="field">
            <span>Password (at least 8 characters)</span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={Boolean(fields.password)}
              required
            />
            {fields.password ? <span className="field-error">{fields.password}</span> : null}
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Creating Admin…" : "Create Admin account"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
