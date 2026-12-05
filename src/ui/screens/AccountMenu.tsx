import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AuthMePatchRequest, TeamUserView } from "../../shared/api";
import { ApiRequestError, updateAuthMe } from "../api";
import { useAuth } from "../auth";

export function roleLabel(role: "admin" | "member" | "viewer"): string {
  if (role === "admin") return "Admin";
  if (role === "viewer") return "Viewer";
  return "Member";
}

function ProfileDialog({
  open,
  user,
  onSaved,
  onClose,
}: {
  open: boolean;
  user: TeamUserView;
  onSaved: (next: TeamUserView) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) {
      setDisplayName(user.displayName);
      setEmail(user.email);
      setCurrentPassword("");
      setNewPassword("");
      setError(null);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open, user.displayName, user.email]);

  if (!open) return null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError(null);

    const patch: AuthMePatchRequest = {};
    if (displayName.trim() !== user.displayName) patch.displayName = displayName.trim();
    if (email.trim() !== user.email) patch.email = email.trim();
    if (newPassword) {
      if (!currentPassword) {
        setError("Enter your current password to set a new one.");
        return;
      }
      patch.currentPassword = currentPassword;
      patch.newPassword = newPassword;
    }

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setSaving(true);
    try {
      const { user: updated } = await updateAuthMe(patch);
      onSaved(updated);
      onClose();
    } catch (caught) {
      const msg = caught instanceof ApiRequestError ? caught.error.message : (caught as Error).message;
      setError(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="dialog profile-dialog"
      aria-labelledby="profile-dialog-title"
      data-testid="profile-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2 id="profile-dialog-title">Account settings</h2>
      <p className="muted">
        Signed in as <code>@{user.username}</code> ({roleLabel(user.role)}). Your display name and git email
        are recorded on every version you save.
      </p>
      <form className="auth-form" onSubmit={handleSubmit}>
        <label className="field">
          <span>Display name</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            required
            maxLength={80}
          />
        </label>
        <label className="field">
          <span>Git email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={200}
          />
        </label>
        <hr />
        <label className="field">
          <span>Current password (optional)</span>
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label className="field">
          <span>New password (min 8 chars)</span>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            minLength={newPassword ? 8 : undefined}
            maxLength={128}
            autoComplete="new-password"
          />
        </label>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="actions">
          <button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function AccountMenu() {
  const auth = useAuth();
  const [profileOpen, setProfileOpen] = useState(false);

  const session = auth?.session;
  const user = session?.mode === "team" ? session.user : null;
  if (!auth || !session || !user) return null;

  return (
    <>
      <div className="account-chip" data-testid="team-account-chip">
        <span className="account-name">{user.displayName}</span>
        <span className="tag">{roleLabel(user.role)}</span>
        <button
          type="button"
          className="link"
          data-testid="account-settings-button"
          onClick={() => setProfileOpen(true)}
        >
          Account
        </button>
        <button type="button" className="link" onClick={() => void auth.signOut()}>
          Sign out
        </button>
      </div>
      <ProfileDialog
        open={profileOpen}
        user={user}
        onSaved={(updated) => auth.setSession({ ...session, user: updated })}
        onClose={() => setProfileOpen(false)}
      />
    </>
  );
}
