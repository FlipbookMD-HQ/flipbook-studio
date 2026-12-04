import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiRequestError, getKit, getWorkspace } from "../api";
import { ErrorNotice, Shell } from "./Shell";
import { DraftKitButton } from "./DraftKitDialog";
import { DuplicateKitButton } from "./Duplicate";

export const templatePath = (scope: "library" | "deck", name: string, deckId?: string) =>
  scope === "deck"
    ? `/kits/templates/deck/${deckId}/${encodeURIComponent(name)}`
    : `/kits/templates/library/${encodeURIComponent(name)}`;

interface Placement {
  column?: number;
  row?: number;
  width?: number;
  height?: number;
}

const BUILTIN_PLACEMENTS: Record<string, Placement> = {
  flow: { column: 1, row: 1, width: 3, height: 3 },
  cover: { column: 2, row: 2, width: 1, height: 1 },
  summary: { column: 2, row: 2, width: 2, height: 2 },
};

function MiniGrid({ placement }: { placement?: Placement }) {
  const c = placement?.column ?? 1;
  const r = placement?.row ?? 1;
  const w = placement?.width ?? 3;
  const h = placement?.height ?? 3;
  const cells = [];
  for (let row = 1; row <= 3; row++) {
    for (let col = 1; col <= 3; col++) {
      const active = col >= c && col < c + w && row >= r && row < r + h;
      cells.push(<span key={`${row}-${col}`} className={active ? "mini-cell active" : "mini-cell"} />);
    }
  }
  return (
    <div className="mini-grid" aria-hidden="true">
      {cells}
    </div>
  );
}

/** Kits → Templates: Canva-style gallery of library, deck and built-in templates. */
export function TemplatesScreen() {
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  const decks = (workspace.data?.decks ?? []).filter((deck) => deck.deckKits.includes("template"));
  const deckKits = useQueries({
    queries: decks.map((deck) => ({
      queryKey: ["kit", "template", "deck", deck.id],
      queryFn: () => getKit("template", "templates", "deck", deck.id),
    })),
  });
  if (workspace.isPending) return <Shell crumb="Templates">Loading templates…</Shell>;
  if (workspace.isError) {
    const error =
      workspace.error instanceof ApiRequestError
        ? workspace.error.error
        : { code: "INTERNAL" as const, message: workspace.error.message };
    return (
      <Shell crumb="Templates">
        <ErrorNotice error={error} />
      </Shell>
    );
  }
  const library = workspace.data.library.templates.filter((template) => template.scope === "library");
  const builtIn = workspace.data.library.templates.filter((template) => template.scope === "builtin");
  return (
    <Shell
      crumb="Templates"
      actions={
        <>
          <DraftKitButton kind="template" />
          <Link className="button primary" to="/kits/templates/new">
            New template
          </Link>
        </>
      }
    >
      <header className="canva-page-head">
        <div>
          <h1>Templates</h1>
          <p className="muted">
            A template places a slide's content on a 3×3 grid. Slides pick one with{" "}
            <code>&lt;!-- template: name --&gt;</code>.
          </p>
        </div>
      </header>

      <section className="kit-section">
        <h2 className="section-heading">Library</h2>
        {library.length ? (
          <ul className="kit-gallery">
            {library.map((template) => (
              <li key={template.name} className="kit-card">
                <Link to={templatePath("library", template.name)} className="kit-card-preview grid-preview">
                  <MiniGrid placement={{ column: 1, row: 1, width: 2, height: 2 }} />
                </Link>
                <div className="kit-card-body">
                  <div className="kit-card-top">
                    <Link to={templatePath("library", template.name)} className="kit-card-title">
                      {template.name}
                    </Link>
                    <span className="badge badge-library">Library</span>
                  </div>
                  <div className="kit-card-actions">
                    <Link to={templatePath("library", template.name)} className="card-open">
                      Open
                    </Link>
                    <DuplicateKitButton kind="template" name={template.name} scope="library" />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No library templates yet.</p>
        )}
      </section>

      {decks.map((deck, index) => {
        const parsed = deckKits[index]?.data?.parsed as Record<string, Placement> | undefined;
        return (
          <section key={deck.id} className="kit-section">
            <h2 className="section-heading">
              {deck.title} <span className="muted">templates.yml</span>
            </h2>
            <ul className="kit-gallery">
              {Object.entries(parsed ?? {}).map(([name, placement]) => (
                <li key={name} className="kit-card">
                  <Link to={templatePath("deck", name, deck.id)} className="kit-card-preview grid-preview">
                    <MiniGrid placement={placement} />
                  </Link>
                  <div className="kit-card-body">
                    <div className="kit-card-top">
                      <Link to={templatePath("deck", name, deck.id)} className="kit-card-title">
                        {name}
                      </Link>
                      <span className="badge badge-deck">Deck</span>
                    </div>
                    <div className="kit-card-actions">
                      <Link to={templatePath("deck", name, deck.id)} className="card-open">
                        Open
                      </Link>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      <section className="kit-section">
        <h2 className="section-heading">Built-in</h2>
        <ul className="kit-gallery">
          {builtIn.map((template) => (
            <li key={template.name} className="kit-card">
              <div className="kit-card-preview grid-preview">
                <MiniGrid placement={BUILTIN_PLACEMENTS[template.name]} />
              </div>
              <div className="kit-card-body">
                <div className="kit-card-top">
                  <span className="kit-card-title">{template.name}</span>
                  <span className="badge badge-built-in">Built-in</span>
                </div>
                <p className="meta">Reserved built-in grid placement</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </Shell>
  );
}
