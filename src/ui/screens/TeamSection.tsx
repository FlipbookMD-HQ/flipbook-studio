import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError, DeckAccessRule, TeamUserView, UserRole } from "../../shared/api";
import {
  ApiRequestError,
  createTeamUser,
  getDeckAccess,
  getTeamUsers,
  getWorkspace,
  updateDeckAccess,
  updateTeamUser,
} from "../api";
import { ErrorNotice } from "./Shell";

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: (error as Error).message };

const roleLabel = (role: UserRole): string => {
  if (role === "admin") return "Admin";
  if (role === "viewer") return "Viewer";
  return "Member";
};

export function TeamSection() {
  const queryClient = useQueryClient();
  const usersQuery = useQuery({ queryKey: ["team", "users"], queryFn: getTeamUsers });
  const workspaceQuery = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  const deckAccessQuery = useQuery({ queryKey: ["team", "deck-access"], queryFn: getDeckAccess });

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);

  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [busyDeckId, setBusyDeckId] = useState<string | null>(null);
  const [draftAccess, setDraftAccess] = useState<Record<string, DeckAccessRule>>({});

  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const updateCachedUser = (updated: TeamUserView) => {
    queryClient.setQueryData<{ users: TeamUserView[] }>(["team", "users"], (old) =>
      old ? { users: old.users.map((u) => (u.id === updated.id ? updated : u)) } : { users: [updated] },
    );
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setStatus(null);
    setCreating(true);
    try {
      const { user } = await createTeamUser({ username, displayName, email, role, password });
      queryClient.setQueryData<{ users: TeamUserView[] }>(["team", "users"], (old) =>
        old ? { users: [...old.users, user] } : { users: [user] },
      );
      setUsername("");
      setDisplayName("");
      setEmail("");
      setRole("member");
      setPassword("");
      setStatus(`Created ${user.role} account "${user.username}".`);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setCreating(false);
    }
  };

  const toggleDisabled = async (user: TeamUserView) => {
    setError(null);
    setStatus(null);
    setBusyUserId(user.id);
    try {
      const { user: updated } = await updateTeamUser(user.id, { disabled: !user.disabled });
      updateCachedUser(updated);
      setStatus(updated.disabled ? `Disabled "${updated.username}".` : `Enabled "${updated.username}".`);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetPassword = async (event: FormEvent, user: TeamUserView) => {
    event.preventDefault();
    setError(null);
    setStatus(null);
    setBusyUserId(user.id);
    try {
      const { user: updated } = await updateTeamUser(user.id, { newPassword });
      updateCachedUser(updated);
      setResetUserId(null);
      setNewPassword("");
      setStatus(`Reset password for "${updated.username}".`);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusyUserId(null);
    }
  };

  const changeRole = async (user: TeamUserView, nextRole: UserRole) => {
    if (nextRole === user.role) return;
    setError(null);
    setStatus(null);
    setBusyUserId(user.id);
    try {
      const { user: updated } = await updateTeamUser(user.id, { role: nextRole });
      updateCachedUser(updated);
      setStatus(`Updated "${updated.username}" to ${roleLabel(updated.role)}.`);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusyUserId(null);
    }
  };

  const savedAccessMap = deckAccessQuery.data?.deckAccess ?? {};
  const ruleForDeck = (deckId: string): DeckAccessRule =>
    draftAccess[deckId] ?? savedAccessMap[deckId] ?? { mode: "all" };

  const setDeckRuleDraft = (deckId: string, rule: DeckAccessRule) => {
    setDraftAccess((prev) => ({ ...prev, [deckId]: rule }));
  };

  const saveDeckAccessRule = async (deckId: string, deckTitle: string) => {
    setError(null);
    setStatus(null);
    setBusyDeckId(deckId);
    try {
      const { rule } = await updateDeckAccess(deckId, ruleForDeck(deckId));
      queryClient.setQueryData<{ deckAccess: Record<string, DeckAccessRule> }>(
        ["team", "deck-access"],
        (old) => ({
          deckAccess: { ...(old?.deckAccess ?? {}), [deckId]: rule },
        }),
      );
      setDraftAccess((prev) => {
        const next = { ...prev };
        delete next[deckId];
        return next;
      });
      setStatus(
        rule.mode === "all"
          ? `Allowed all team members on "${deckTitle}".`
          : `Saved allowlist for "${deckTitle}" (${rule.userIds.length} user${rule.userIds.length === 1 ? "" : "s"}).`,
      );
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusyDeckId(null);
    }
  };

  const users = usersQuery.data?.users ?? [];
  const nonAdminUsers = users.filter((u) => u.role !== "admin");
  const decks = workspaceQuery.data?.decks ?? [];

  return (
    <section className="settings" id="team" aria-labelledby="team-title" data-testid="team-section">
      <header className="settings-head">
        <div>
          <h1 id="team-title">Team accounts</h1>
          <p className="muted">
            Create Viewer, Member, or Admin accounts, manage per-deck access, reset passwords, or disable
            access. Disabled users are signed out immediately on their next request.
          </p>
        </div>
      </header>
      {error ? <ErrorNotice error={error} onDismiss={() => setError(null)} /> : null}
      {status ? (
        <p className="ok" role="status">
          {status}
        </p>
      ) : null}

      <div className="settings-card">
        <h2 className="card-title">Add team member</h2>
        <form onSubmit={(event) => void handleCreate(event)} className="team-create-form">
          <div className="team-form-grid">
            <label className="field">
              <span>Username</span>
              <input
                name="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="member"
                required
              />
            </label>
            <label className="field">
              <span>Display name</span>
              <input
                name="displayName"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Grace Hopper"
                required
              />
            </label>
            <label className="field">
              <span>Git email</span>
              <input
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="grace@team.local"
                required
              />
            </label>
            <label className="field">
              <span>Role</span>
              <select name="role" value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            <label className="field">
              <span>Password (min 8 chars)</span>
              <input
                name="password"
                type="password"
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
          </div>
          <div className="actions">
            <button type="submit" className="primary" disabled={creating}>
              {creating ? "Creating…" : "Create user"}
            </button>
          </div>
        </form>
      </div>

      <div className="settings-card">
        <h2 className="card-title">Members</h2>
        {usersQuery.isPending ? <p className="muted">Loading team…</p> : null}
        {usersQuery.isError ? <ErrorNotice error={asApiError(usersQuery.error)} /> : null}
        {users.length ? (
          <ul className="team-list" data-testid="team-user-list">
            {users.map((user) => (
              <li key={user.id} className="team-row" data-testid={`team-user-${user.username}`}>
                <div className="team-user-info">
                  <div className="team-user-head">
                    <strong>{user.displayName}</strong>
                    <span className="mono muted">@{user.username}</span>
                    <span className={user.role === "admin" ? "tag accent" : "tag"}>
                      {roleLabel(user.role)}
                    </span>
                    <span className={user.disabled ? "tag danger" : "tag ok"}>
                      {user.disabled ? "Disabled" : "Active"}
                    </span>
                  </div>
                  <span className="muted small mono">{user.email}</span>
                </div>
                <div className="team-user-actions">
                  <select
                    aria-label={`Role for ${user.username}`}
                    value={user.role}
                    disabled={busyUserId === user.id}
                    onChange={(event) => void changeRole(user, event.target.value as UserRole)}
                  >
                    <option value="member">Member</option>
                    <option value="viewer">Viewer</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="button"
                    disabled={busyUserId === user.id}
                    onClick={() => {
                      setResetUserId(resetUserId === user.id ? null : user.id);
                      setNewPassword("");
                    }}
                  >
                    Reset password
                  </button>
                  <button
                    type="button"
                    className={user.disabled ? "" : "danger"}
                    disabled={busyUserId === user.id}
                    onClick={() => void toggleDisabled(user)}
                  >
                    {user.disabled ? "Enable" : "Disable"}
                  </button>
                </div>
                {resetUserId === user.id ? (
                  <form
                    className="team-reset-form"
                    onSubmit={(event) => void handleResetPassword(event, user)}
                  >
                    <label className="field compact">
                      <span>New password</span>
                      <input
                        type="password"
                        minLength={8}
                        value={newPassword}
                        onChange={(event) => setNewPassword(event.target.value)}
                        required
                      />
                    </label>
                    <button type="submit" className="primary" disabled={busyUserId === user.id}>
                      Save password
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetUserId(null);
                        setNewPassword("");
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="settings-card" data-testid="deck-access-section">
        <h2 className="card-title">Deck access</h2>
        <p className="muted">
          Restrict specific decks to an allowlist of Members or Viewers. Admins always retain access to all
          decks.
        </p>
        {workspaceQuery.isPending || deckAccessQuery.isPending ? (
          <p className="muted">Loading decks…</p>
        ) : decks.length === 0 ? (
          <p className="muted">No decks in this workspace yet.</p>
        ) : (
          <ul className="team-list" data-testid="deck-access-list">
            {decks.map((deck) => {
              const rule = ruleForDeck(deck.id);
              const busy = busyDeckId === deck.id;
              return (
                <li key={deck.id} className="team-row" data-testid={`deck-access-${deck.id}`}>
                  <div className="team-user-info">
                    <div className="team-user-head">
                      <strong>{deck.title}</strong>
                      <span className="tag">{rule.mode === "all" ? "All team" : "Allowlist"}</span>
                    </div>
                    <span className="muted small mono">{deck.path}</span>
                    {rule.mode === "allowlist" ? (
                      <div
                        className="deck-acl-users"
                        style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 8 }}
                      >
                        {nonAdminUsers.length === 0 ? (
                          <span className="muted small">No non-admin users yet.</span>
                        ) : (
                          nonAdminUsers.map((u) => {
                            const checked = rule.userIds.includes(u.id);
                            return (
                              <label
                                key={u.id}
                                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={busy}
                                  onChange={(event) => {
                                    const nextIds = event.target.checked
                                      ? [...rule.userIds, u.id]
                                      : rule.userIds.filter((id) => id !== u.id);
                                    setDeckRuleDraft(deck.id, { mode: "allowlist", userIds: nextIds });
                                  }}
                                />
                                <span>
                                  {u.displayName} <span className="mono muted">@{u.username}</span> (
                                  {roleLabel(u.role)})
                                </span>
                              </label>
                            );
                          })
                        )}
                      </div>
                    ) : null}
                  </div>
                  <div className="team-user-actions">
                    <select
                      aria-label={`Access mode for ${deck.title}`}
                      value={rule.mode}
                      disabled={busy}
                      onChange={(event) => {
                        const mode = event.target.value as "all" | "allowlist";
                        setDeckRuleDraft(
                          deck.id,
                          mode === "all"
                            ? { mode: "all" }
                            : { mode: "allowlist", userIds: rule.mode === "allowlist" ? rule.userIds : [] },
                        );
                      }}
                    >
                      <option value="all">All team members</option>
                      <option value="allowlist">Restricted allowlist</option>
                    </select>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void saveDeckAccessRule(deck.id, deck.title)}
                    >
                      {busy ? "Saving…" : "Save access"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
