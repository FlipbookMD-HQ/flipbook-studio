import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiRequestError, getWorkspace } from "../api";
import { useAuth } from "../auth";
import type { DeckSummary } from "../../shared/api";
import { ErrorNotice, Shell } from "./Shell";
import { NewDeckDialog } from "./NewDeckDialog";
import { DuplicateDeckButton } from "./Duplicate";
import { NewProjectDialog, SongList, VideoList } from "./SongList";

/** Lazily mounts a sandboxed slide-1 cover iframe only when scrolled near the viewport. */
export function CoverPreview({ deck }: { deck: DeckSummary }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (visible || !deck.coverPreviewUrl) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, deck.coverPreviewUrl]);

  if (!deck.coverPreviewUrl) return <span className="deck-cover-title">{deck.title}</span>;
  return (
    <div ref={containerRef} className="cover-frame" aria-hidden="true">
      {visible ? (
        <iframe
          title={`${deck.title} cover`}
          sandbox=""
          src={deck.coverPreviewUrl}
          loading="lazy"
          tabIndex={-1}
        />
      ) : (
        <span className="deck-cover-placeholder">{deck.title}</span>
      )}
    </div>
  );
}

export function DeckCard({ deck }: { deck: DeckSummary }) {
  if (deck.error) {
    return (
      <li className="deck-card broken" data-testid="deck-card">
        <div className="deck-cover error-cover">
          <span className="tag danger">Load error</span>
        </div>
        <div className="deck-body">
          <h2>{deck.path}</h2>
          <p className="meta">Could not load this deck. Fix the file on disk and refresh.</p>
          <ErrorNotice error={deck.error} />
        </div>
      </li>
    );
  }
  return (
    <li className="deck-card" data-testid="deck-card">
      <Link to={`/decks/${deck.id}`} className="deck-card-link">
        <div className="deck-cover">
          <span className="deck-slide-pill">
            {deck.slideCount} {deck.slideCount === 1 ? "slide" : "slides"}
          </span>
          <CoverPreview deck={deck} />
        </div>
        <div className="deck-body">
          <h2>{deck.title}</h2>
          <p className="meta">
            {deck.kind === "folder" ? "Folder deck" : "Single file"}
            {deck.group ? ` · ${deck.group}` : ""}
          </p>
          <div className="tags">
            <span className="tag">{deck.path}</span>
            {deck.group ? <span className="tag accent">{deck.group}</span> : null}
            {deck.deckKits.map((kit) => (
              <span key={kit} className="tag ok">
                {kit}
              </span>
            ))}
          </div>
        </div>
      </Link>
      <div className="deck-card-actions">
        <Link to={`/decks/${deck.id}`} className="card-open">
          Open
        </Link>
        <DuplicateDeckButton deckId={deck.id} className="link card-action" />
      </div>
    </li>
  );
}

export function WorkspaceEmptyState({
  root,
  onCreate,
  readOnly,
}: {
  root: string;
  onCreate: () => void;
  readOnly?: boolean;
}) {
  return (
    <section className="empty empty-hero" data-testid="empty-state">
      <div className="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="44" height="44">
          <rect
            x="6"
            y="10"
            width="36"
            height="28"
            rx="4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <path d="M16 20h16M16 27h10" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      </div>
      <h2>No decks in this folder yet</h2>
      <p>
        Studio lists <code>*.slide.md</code> files and folders with a <code>presentation.yml</code> in{" "}
        <code>{root}</code>.
      </p>
      {readOnly ? null : (
        <button type="button" className="primary" onClick={onCreate}>
          New deck
        </button>
      )}
    </section>
  );
}

type Sort = "title" | "slides" | "path";

export function WorkspaceScreen() {
  const auth = useAuth();
  const isViewer = auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  const [creating, setCreating] = useState(false);
  const [creatingProject, setCreatingProject] = useState<"song" | "video" | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("title");

  if (workspace.isPending) return <Shell>Loading workspace…</Shell>;
  if (workspace.isError) {
    const error =
      workspace.error instanceof ApiRequestError
        ? workspace.error.error
        : { code: "INTERNAL" as const, message: workspace.error.message };
    return (
      <Shell>
        <ErrorNotice error={error} />
      </Shell>
    );
  }

  const { root, decks, songs, videos, library } = workspace.data;
  const q = query.trim().toLowerCase();
  const shown = decks
    .filter((d) => !q || `${d.title} ${d.path} ${d.group ?? ""}`.toLowerCase().includes(q))
    .sort((a, b) =>
      sort === "slides"
        ? b.slideCount - a.slideCount
        : (sort === "path" ? a.path : a.title).localeCompare(sort === "path" ? b.path : b.title),
    );
  const broken = decks.filter((d) => d.error).length;
  const totalSlides = decks.reduce((n, d) => n + d.slideCount, 0);

  return (
    <Shell
      actions={
        isViewer ? (
          <span className="tag" data-testid="viewer-readonly-badge">
            Read-only viewer
          </span>
        ) : (
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            + New deck
          </button>
        )
      }
    >
      <section className="canva-hero">
        <div className="canva-hero-copy">
          <h1>What will you present today?</h1>
          <p>
            Design, edit, and export Markdown decks in one visual studio — {decks.length}{" "}
            {decks.length === 1 ? "deck" : "decks"} ({totalSlides} slides) ready in your workspace.
          </p>
        </div>
        {isViewer ? null : (
          <div className="canva-hero-actions">
            <button type="button" className="hero-cta" onClick={() => setCreating(true)}>
              + Create a deck
            </button>
          </div>
        )}
      </section>

      {decks.length === 0 ? (
        <WorkspaceEmptyState root={root} onCreate={() => setCreating(true)} readOnly={isViewer} />
      ) : (
        <>
          <div className="canva-toolbar">
            <h2 className="section-heading">Your decks</h2>
            <div className="hub-filters">
              <input
                type="search"
                className="search"
                placeholder="Search decks, paths or kits…"
                aria-label="Search decks"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <span className="inline-select">
                <span aria-hidden="true">Sort</span>
                <select
                  aria-label="Sort decks"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                >
                  <option value="title">Title</option>
                  <option value="slides">Slide count</option>
                  <option value="path">File path</option>
                </select>
              </span>
            </div>
          </div>
          {broken ? (
            <p className="muted" style={{ marginBottom: 14 }}>
              {broken} {broken === 1 ? "deck" : "decks"} could not be loaded.
            </p>
          ) : null}
          {shown.length === 0 ? (
            <section className="empty">
              <h2>No decks match "{query}"</h2>
              <button type="button" onClick={() => setQuery("")}>
                Clear search
              </button>
            </section>
          ) : (
            <ul className="deck-grid">
              {shown.map((deck) => (
                <DeckCard key={deck.id} deck={deck} />
              ))}
            </ul>
          )}
        </>
      )}
      <VideoList videos={videos} onCreate={isViewer ? null : () => setCreatingProject("video")} />
      <SongList songs={songs} onCreate={isViewer ? null : () => setCreatingProject("song")} />
      {creatingProject ? (
        <NewProjectDialog what={creatingProject} onClose={() => setCreatingProject(null)} />
      ) : null}
      {creating ? <NewDeckDialog kits={library.groups} onClose={() => setCreating(false)} /> : null}
    </Shell>
  );
}
