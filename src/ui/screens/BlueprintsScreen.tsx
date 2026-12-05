import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiRequestError, getWorkspace } from "../api";
import { ErrorNotice, Shell } from "./Shell";
import { DraftKitButton } from "./DraftKitDialog";
import { DuplicateKitButton } from "./Duplicate";

export const blueprintPath = (scope: "library" | "deck", name: string) =>
  scope === "deck" ? `/kits/blueprints/deck/${name}` : `/kits/blueprints/library/${encodeURIComponent(name)}`;

function BlueprintArt({ hasFile }: { hasFile: boolean }) {
  return (
    <div className="blueprint-art" aria-hidden="true">
      <span className={`bp-node ${hasFile ? "ok" : "muted"}`}>1</span>
      <span className="bp-line" />
      <span className={`bp-node ${hasFile ? "ok" : "muted"}`}>2</span>
      <span className="bp-line" />
      <span className={`bp-node ${hasFile ? "ok" : "muted"}`}>3</span>
    </div>
  );
}

/** Kits → Blueprints: Canva-style gallery of library blueprints and deck blueprint.yml files. */
export function BlueprintsScreen() {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  if (workspace.isPending) return <Shell crumb="Blueprints">Loading blueprints…</Shell>;
  if (workspace.isError) {
    const error =
      workspace.error instanceof ApiRequestError
        ? workspace.error.error
        : { code: "INTERNAL" as const, message: workspace.error.message };
    return (
      <Shell crumb="Blueprints">
        <ErrorNotice error={error} />
      </Shell>
    );
  }
  const folders = workspace.data.decks.filter((deck) => deck.kind === "folder" && !deck.error);
  return (
    <Shell
      crumb="Blueprints"
      actions={
        <>
          <DraftKitButton kind="blueprint" />
          <Link className="button primary" to="/kits/blueprints/new">
            New library blueprint
          </Link>
        </>
      }
    >
      <header className="canva-page-head">
        <div>
          <h1>Blueprints</h1>
          <p className="muted">
            A blueprint sets a deck's page order and content rules; <code>flipbook check</code> enforces it.
          </p>
        </div>
      </header>

      <section className="kit-section">
        <h2 className="section-heading">Library</h2>
        {workspace.data.library.blueprints.length ? (
          <ul className="kit-gallery">
            {workspace.data.library.blueprints.map((blueprint) => (
              <li key={blueprint.name} className="kit-card">
                <Link
                  to={blueprintPath("library", blueprint.name)}
                  className="kit-card-preview blueprint-preview"
                >
                  <BlueprintArt hasFile />
                </Link>
                <div className="kit-card-body">
                  <div className="kit-card-top">
                    <Link to={blueprintPath("library", blueprint.name)} className="kit-card-title">
                      {blueprint.name}
                    </Link>
                    <span className="badge badge-library">Library</span>
                  </div>
                  <div className="kit-card-actions">
                    <Link to={blueprintPath("library", blueprint.name)} className="card-open">
                      Open
                    </Link>
                    <DuplicateKitButton kind="blueprint" name={blueprint.name} scope="library" />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">
            No library blueprints yet. They're saved in your library blueprints folder and copied into media
            kits.
          </p>
        )}
      </section>

      <section className="kit-section">
        <h2 className="section-heading">Decks</h2>
        {folders.length ? (
          <ul className="kit-gallery">
            {folders.map((deck) => {
              const hasBp = deck.deckKits.includes("blueprint");
              return (
                <li key={deck.id} className="kit-card">
                  <Link to={blueprintPath("deck", deck.id)} className="kit-card-preview blueprint-preview">
                    <BlueprintArt hasFile={hasBp} />
                  </Link>
                  <div className="kit-card-body">
                    <div className="kit-card-top">
                      <Link to={blueprintPath("deck", deck.id)} className="kit-card-title">
                        {deck.title}
                      </Link>
                      {hasBp ? (
                        <span className="badge badge-deck">blueprint.yml</span>
                      ) : (
                        <span className="badge">No blueprint</span>
                      )}
                    </div>
                    <div className="kit-card-actions">
                      <Link to={blueprintPath("deck", deck.id)} className="card-open">
                        {hasBp ? "Edit" : "Create"}
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">No folder decks in this workspace yet.</p>
        )}
      </section>
    </Shell>
  );
}
