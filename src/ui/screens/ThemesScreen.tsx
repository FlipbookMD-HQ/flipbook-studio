import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiRequestError, getWorkspace } from "../api";
import { ErrorNotice, Shell } from "./Shell";
import { DraftKitButton } from "./DraftKitDialog";
import { DuplicateKitButton } from "./Duplicate";

export const themePath = (scope: string, name: string) => `/kits/themes/${scope}/${encodeURIComponent(name)}`;

const THEME_PALETTES: Record<string, [string, string, string]> = {
  midnight: ["#0f172a", "#38bdf8", "#f8fafc"],
  light: ["#f8fafc", "#6366f1", "#0f172a"],
  paper: ["#faf6ee", "#b45309", "#1c1917"],
  forest: ["#062c24", "#34d399", "#ecfdf5"],
};

function paletteFor(name: string): [string, string, string] {
  const key = name.toLowerCase();
  if (THEME_PALETTES[key]) return THEME_PALETTES[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return [`hsl(${hue} 38% 16%)`, `hsl(${(hue + 38) % 360} 78% 62%)`, "#f8fafc"];
}

/** Kits → Themes: Canva-style gallery of library, deck and built-in themes. */
export function ThemesScreen() {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  if (workspace.isPending) return <Shell crumb="Themes">Loading themes…</Shell>;
  if (workspace.isError) {
    const error =
      workspace.error instanceof ApiRequestError
        ? workspace.error.error
        : { code: "INTERNAL" as const, message: workspace.error.message };
    return (
      <Shell crumb="Themes">
        <ErrorNotice error={error} />
      </Shell>
    );
  }
  const { themes } = workspace.data.library;
  const decks = workspace.data.decks.filter((deck) => deck.deckKits.includes("theme"));
  const rows = [
    ...themes
      .filter((theme) => theme.scope === "library")
      .map((theme) => ({
        key: `l-${theme.name}`,
        label: theme.name,
        badge: "Library",
        to: themePath("library", theme.name),
        copy: { name: theme.name, scope: "library" as const },
      })),
    ...decks.map((deck) => ({
      key: `d-${deck.id}`,
      label: `${deck.title} (presentation.css)`,
      badge: "Deck",
      to: themePath("deck", deck.id),
      copy: null,
    })),
    ...themes
      .filter((theme) => theme.scope === "builtin")
      .map((theme) => ({
        key: `b-${theme.name}`,
        label: theme.name,
        badge: "Built-in",
        to: themePath("builtin", theme.name),
        copy: { name: theme.name, scope: "builtin" as const },
      })),
  ];
  return (
    <Shell crumb="Themes" actions={<DraftKitButton kind="theme" />}>
      <header className="canva-page-head">
        <div>
          <h1>Themes</h1>
          <p className="muted">
            Library themes are used by decks with <code>style: &lt;name&gt;</code>. Built-in themes are copied
            before editing.
          </p>
        </div>
      </header>
      {rows.length ? (
        <ul className="kit-gallery">
          {rows.map((row) => {
            const [bg, accent, fg] = paletteFor(row.label);
            return (
              <li key={row.key} className="kit-card">
                <Link
                  to={row.to}
                  className="kit-card-preview theme-swatch"
                  style={{ background: bg, color: fg }}
                >
                  <span className="swatch-pill" style={{ background: accent }} />
                  <span className="swatch-title">Aa</span>
                  <span className="swatch-bars">
                    <i style={{ background: fg }} />
                    <i style={{ background: accent }} />
                  </span>
                </Link>
                <div className="kit-card-body">
                  <div className="kit-card-top">
                    <Link to={row.to} className="kit-card-title">
                      {row.label}
                    </Link>
                    <span className={`badge badge-${row.badge.toLowerCase()}`}>{row.badge}</span>
                  </div>
                  <div className="kit-card-actions">
                    <Link to={row.to} className="card-open">
                      Open
                    </Link>
                    {row.copy ? (
                      <DuplicateKitButton kind="theme" name={row.copy.name} scope={row.copy.scope} />
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <section className="empty">
          <h2>No themes yet</h2>
          <p className="muted">Draft a theme with AI or save a copy of a built-in theme.</p>
        </section>
      )}
    </Shell>
  );
}
