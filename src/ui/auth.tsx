import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import type { AuthSessionResponse } from "../shared/api";
import { getAuthSession, logout, setAuthRedirectHandler, setCsrfToken } from "./api";

export interface AuthContextValue {
  session: AuthSessionResponse | null;
  setSession: (next: AuthSessionResponse) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const useAuth = (): AuthContextValue | null => useContext(AuthContext);

export function safeNextUrl(raw: string | null): string {
  if (!raw) return "/";
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

function AuthController({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const sessionQuery = useQuery({
    queryKey: ["auth", "session"],
    queryFn: getAuthSession,
    staleTime: 30_000,
  });

  useEffect(() => {
    setAuthRedirectHandler((target) => {
      setCsrfToken(null);
      queryClient.setQueryData<AuthSessionResponse>(["auth", "session"], {
        mode: "team",
        setupRequired: target === "/setup",
        user: null,
        csrfToken: null,
      });
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
      if (target === "/setup") {
        if (location.pathname !== "/setup") navigate("/setup", { replace: true });
        return;
      }
      if (location.pathname !== "/login" && location.pathname !== "/setup") {
        const next = `${location.pathname}${location.search}${location.hash}`;
        const suffix = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
        navigate(`/login${suffix}`, { replace: true });
      }
    });
    return () => setAuthRedirectHandler(null);
  }, [location.hash, location.pathname, location.search, navigate, queryClient]);

  const setSession = (next: AuthSessionResponse) => {
    setCsrfToken(next.csrfToken);
    queryClient.setQueryData(["auth", "session"], next);
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
  };

  const signOut = async () => {
    await logout();
    setCsrfToken(null);
    queryClient.setQueryData<AuthSessionResponse>(["auth", "session"], {
      mode: "team",
      setupRequired: false,
      user: null,
      csrfToken: null,
    });
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
    navigate("/login", { replace: true });
  };

  if (sessionQuery.isPending) {
    return (
      <div className="auth-screen" data-testid="auth-loading">
        <p className="muted">Loading Studio…</p>
      </div>
    );
  }

  if (sessionQuery.isError) {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <h1>Could not connect to Studio</h1>
          <p className="muted">{(sessionQuery.error as Error).message}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => void sessionQuery.refetch()}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AuthContext.Provider value={{ session: sessionQuery.data, setSession, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function AuthGate() {
  return (
    <AuthController>
      <AuthRouteGuard />
    </AuthController>
  );
}

function AuthRouteGuard() {
  const auth = useAuth();
  const location = useLocation();
  const session = auth?.session;
  if (!session) return null;

  const { pathname, search, hash } = location;

  if (session.mode === "solo") {
    if (pathname === "/setup" || pathname === "/login") {
      return <Navigate to="/" replace />;
    }
    return <Outlet />;
  }

  if (session.setupRequired) {
    if (pathname !== "/setup") {
      return <Navigate to="/setup" replace />;
    }
    return <Outlet />;
  }

  if (!session.user) {
    if (pathname !== "/login") {
      const next = `${pathname}${search}${hash}`;
      const suffix = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
      return <Navigate to={`/login${suffix}`} replace />;
    }
    return <Outlet />;
  }

  if (pathname === "/setup" || pathname === "/login") {
    return <Navigate to="/" replace />;
  }

  return <Outlet />;
}

/** US-22: viewers of a team look, but change nothing. */
export function useReadOnly(): boolean {
  const auth = useAuth();
  return auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
}
