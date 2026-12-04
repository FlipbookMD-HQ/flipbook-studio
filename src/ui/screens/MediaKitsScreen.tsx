import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiRequestError, getWorkspace } from "../api";
import { ErrorNotice, Shell } from "./Shell";
import { DraftKitButton } from "./DraftKitDialog";
import { DuplicateKitButton } from "./Duplicate";

export const kitPath = (scope: "library" | "builtin", name: string) =>
  `/kits/media/${scope}/${encodeURIComponent(name)}`;

function MediaKitArt({ name }: { name: string }) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  const hue2 = (hue + 44) % 360;
  const accent = `hsl(${hue} 76% 52%)`;
  const accent2 = `hsl(${hue2} 72% 48%)`;
  return (
    <div
      className="media-kit-art"
      style={{
        background: `radial-gradient(circle at 20% 20%, hsl(${hue} 85% 95%), transparent 60%), linear-gradient(135deg, hsl(${hue} 60% 93%), hsl(${hue2} 65% 88%))`,
      }}
      aria-hidden="true"
    >
      <span className="mk-sheet back">
        <i style={{ background: accent2 }} />
        <i />
      </span>
      <span className="mk-sheet front">
        <span className="mk-dots">
          <b style={{ background: accent }} />
          <b style={{ background: accent2 }} />
          <b style={{ background: "#0f172a" }} />
        </span>
        <i style={{ background: accent }} />
        <i />
      </span>
      <span className="mk-grid-chip" style={{ borderColor: accent }}>
        <b style={{ background: accent }} />
        <b />
        <b />
        <b style={{ background: accent2 }} />
      </span>
    </div>
  );
}

/** Kits → Media kits: Canva-style gallery of library and built-in media kits. */
export function MediaKitsScreen() {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  if (workspace.isPending) return <Shell crumb="Media kits">Loading media kits…</Shell>;
  if (workspace.isError) {
    const error =
      workspace.error instanceof ApiRequestError
        ? workspace.error.error
        : { code: "INTERNAL" as const, message: workspace.error.message };
    return (
      <Shell crumb="Media kits">
        <ErrorNotice error={error} />
      </Shell>
    );
  }
  const groups = workspace.data.library.groups;
  const list = (scope: "library" | "builtin") => groups.filter((group) => group.scope === scope);
  return (
    <Shell
      crumb="Media kits"
      actions={
        <>
          <DraftKitButton kind="group" />
          <Link className="button primary" to="/kits/media/new">
            New media kit
          </Link>
        </>
      }
    >
      <header className="canva-page-head">
        <div>
          <h1>Media kits</h1>
          <p className="muted">
            A media kit bundles templates, a blueprint, page chrome and themes. New decks can start from one.
          </p>
        </div>
      </header>

      <section className="kit-section">
        <h2 className="section-heading">Library</h2>
        {list("library").length ? (
          <ul className="kit-gallery">
            {list("library").map((group) => (
              <li key={group.name} className="kit-card">
                <Link to={kitPath("library", group.name)} className="kit-card-preview">
                  <MediaKitArt name={group.name} />
                </Link>
                <div className="kit-card-body">
                  <div className="kit-card-top">
                    <Link to={kitPath("library", group.name)} className="kit-card-title">
                      {group.name}
                    </Link>
                    <span className="badge badge-library">Library</span>
                  </div>
                  {group.description ? <p className="meta">{group.description}</p> : null}
                  <div className="kit-card-actions">
                    <Link to={kitPath("library", group.name)} className="card-open">
                      Open
                    </Link>
                    <DuplicateKitButton kind="group" name={group.name} scope="library" />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No library media kits yet.</p>
        )}
      </section>

      <section className="kit-section">
        <h2 className="section-heading">Built-in</h2>
        <ul className="kit-gallery">
          {list("builtin").map((group) => (
            <li key={group.name} className="kit-card">
              <Link to={kitPath("builtin", group.name)} className="kit-card-preview">
                <MediaKitArt name={group.name} />
              </Link>
              <div className="kit-card-body">
                <div className="kit-card-top">
                  <Link to={kitPath("builtin", group.name)} className="kit-card-title">
                    {group.name}
                  </Link>
                  <span className="badge badge-built-in">Built-in</span>
                </div>
                {group.description ? <p className="meta">{group.description}</p> : null}
                <div className="kit-card-actions">
                  <Link to={kitPath("builtin", group.name)} className="card-open">
                    Open
                  </Link>
                  <DuplicateKitButton kind="group" name={group.name} scope="builtin" />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </Shell>
  );
}
