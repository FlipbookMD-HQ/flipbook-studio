import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { EditorView } from "codemirror";
import {
  ApiRequestError,
  getDeck,
  getExports,
  getWorkspace,
  patchDeck,
  previewSlide,
  saveSlide,
} from "../api";
import { useAuth } from "../auth";
import type { ApiError, DeckDetail, SlideDraft, SourceMapBlock, Version, Violation } from "../../shared/api";
import { altFromPath, hasImage, imageInsertion, imageLine, replaceFirstImage } from "../images";
import { AiPanel } from "./AiPanel";
import { ChatPanel } from "./ChatPanel";
import { ConflictDialog, type DiskVersion } from "./ConflictDialog";
import { DeckActions } from "./DeckActions";
import { DeckGridOverview } from "./DeckGridOverview";
import { DeckLoadError } from "./DeckLoadError";
import { DuplicateDeckButton } from "./Duplicate";
import { GeneratedUsageNotice } from "./GenerateProgress";
import { HistoryPanel } from "./HistoryPanel";
import { ImagesPanel, assetsKey, uploadFiles } from "./ImagesPanel";
import { InsertImageDialog } from "./InsertImageDialog";
import { MarkdownEditor, type LineJumpTarget } from "./MarkdownEditor";
import { ErrorNotice, Shell } from "./Shell";
import { SlideFilmstrip } from "./SlideFilmstrip";
import { SpeakerNotesDrawer } from "./SpeakerNotesDrawer";
import { StageCanvas, STAGE_ASPECTS, type ZoomMode } from "./StageCanvas";
import { ToolRail, type StudioToolId } from "./ToolRail";
import { VersionCompareStage } from "./VersionCompareStage";
import { ViolationsPanel, violationsFor } from "./Violations";

// Keep preview debounce well under the 300 ms interactive budget (tech-spec § Flow 1).
const PREVIEW_DELAY_MS = 150;

function same(a: SlideDraft, b: SlideDraft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function asApiError(error: unknown): ApiError {
  return error instanceof ApiRequestError
    ? error.error
    : { code: "INTERNAL", message: String((error as Error)?.message ?? error) };
}

function structureHash(deck: DeckDetail): string {
  const key = deck.kind === "folder" ? "presentation.yml" : deck.path;
  return deck.hashes[key]!;
}

export function DeckStudioScreen() {
  const { id = "", slideId: rawSlideId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isGrid = searchParams.get("view") === "grid";
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const duplicated = useLocation().state as { duplicatedFrom?: string; skipped?: string[] } | null;

  const auth = useAuth();
  const isViewer = auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
  const deck = useQuery({ queryKey: ["deck", id], queryFn: () => getDeck(id) });
  const workspace = useQuery({ queryKey: ["workspace"], queryFn: getWorkspace });
  const exportsInfo = useQuery({ queryKey: ["exports", id], queryFn: () => getExports(id) });

  const [missingSlideNotice, setMissingSlideNotice] = useState<string | null>(null);
  const suppressMissingRedirect = useRef(false);
  const requestedSlide = rawSlideId
    ? (deck.data?.slides.find((item) => item.id === rawSlideId) ?? null)
    : null;
  const slide = rawSlideId ? requestedSlide : (deck.data?.slides[0] ?? null);
  const slideId = slide?.id ?? "";

  // D44: Unknown :slideId redirects cleanly to /decks/:id (slide 1) with a toast.
  useEffect(() => {
    if (requestedSlide) {
      suppressMissingRedirect.current = false;
      return;
    }
    if (!deck.data || !rawSlideId || suppressMissingRedirect.current) return;
    setMissingSlideNotice(`Slide "${rawSlideId}" was not found — opened slide 1.`);
    navigate(`/decks/${id}`, { replace: true });
  }, [deck.data, rawSlideId, requestedSlide, id, navigate]);

  const [base, setBase] = useState<{ draft: SlideDraft; hash: string } | null>(null);
  const [draft, setDraft] = useState<SlideDraft | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sourceMap, setSourceMap] = useState<SourceMapBlock[]>([]);
  const [liveViolations, setLiveViolations] = useState<Violation[] | null>(null);
  const [previewError, setPreviewError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ disk: DiskVersion | null } | null>(null);
  const loadedFor = useRef<string | null>(null);

  // Stage & studio shell state (kept alive across slide and tool switches).
  const [activeTool, setActiveTool] = useState<StudioToolId | null>(() => (isViewer ? null : "write"));
  const [toolRailCollapsed, setToolRailCollapsed] = useState(false);
  const [slidesCollapsed, setSlidesCollapsed] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [compare, setCompare] = useState<{ from: string; to: string; versions: Version[] } | null>(null);
  const [zoom, setZoom] = useState<ZoomMode>("fit");
  const [aspectOverride, setAspectOverride] = useState<string | null>(null);
  const [blockedHint, setBlockedHint] = useState<string | null>(null);

  // Images & CodeMirror ref.
  const editorView = useRef<EditorView | null>(null);
  const jumpSeq = useRef(0);
  const [jumpToLine, setJumpToLine] = useState<LineJumpTarget | null>(null);
  const [imageDialog, setImageDialog] = useState(false);
  const [imageErrors, setImageErrors] = useState<{ name: string; error: ApiError }[]>([]);
  const [imageBusy, setImageBusy] = useState(false);

  // Deck-level settings form state for Layout & Theme drawer (PATCH /api/decks/:id).
  const [deckTitle, setDeckTitle] = useState("");
  const [deckTheme, setDeckTheme] = useState("");
  const [deckGroup, setDeckGroup] = useState("");
  const [deckSaving, setDeckSaving] = useState(false);
  const [deckPatchError, setDeckPatchError] = useState<ApiError | null>(null);
  const [deckPatchSaved, setDeckPatchSaved] = useState(false);

  useEffect(() => {
    if (!deck.data) return;
    setDeckTitle(deck.data.title);
    setDeckTheme(deck.data.theme);
    setDeckGroup(deck.data.group ?? "");
  }, [deck.data]);

  // Load the active slide's saved draft when the slide or deck first arrives.
  useEffect(() => {
    if (!deck.data || !slide || loadedFor.current === `${id}:${slide.id}`) return;
    loadedFor.current = `${id}:${slide.id}`;
    const saved = { draft: slide.draft, hash: deck.data.hashes[slide.file]! };
    setBase(saved);
    setDraft(saved.draft);
    setPreview(slide.html);
    setSourceMap(slide.sourceMap);
    setPreviewError(null);
    setLiveViolations(null);
    setBlockedHint(null);
  }, [deck.data, slide, id]);

  const dirty = Boolean(base && draft && !same(base.draft, draft));

  // Clear blocked hint once saved/discarded.
  useEffect(() => {
    if (!dirty) setBlockedHint(null);
  }, [dirty]);

  // Debounced live preview (250 ms budget; latest response always wins).
  const latest = useRef(0);
  useEffect(() => {
    if (!draft || !base || !slideId || same(base.draft, draft)) return;
    const ticket = ++latest.current;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await previewSlide(id, slideId, draft, controller.signal);
        if (ticket !== latest.current) return;
        setPreview(result.html);
        setSourceMap(result.sourceMap);
        setLiveViolations(result.violations);
        setPreviewError(null);
      } catch (error) {
        if (ticket !== latest.current || controller.signal.aborted) return;
        setPreviewError(asApiError(error));
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [draft, base, id, slideId]);

  const applySaved = useCallback(
    (result: Awaited<ReturnType<typeof saveSlide>>) => {
      queryClient.setQueryData<DeckDetail>(["deck", id], (current) =>
        current
          ? {
              ...current,
              hashes: { ...current.hashes, ...result.hashes },
              violations: result.violations,
              slides: current.slides.map((item) => (item.id === slideId ? result.slide : item)),
            }
          : current,
      );
      const saved = { draft: result.slide.draft, hash: result.hashes[result.slide.file]! };
      setBase(saved);
      setDraft(saved.draft);
      setPreview(result.slide.html);
      setLiveViolations(null);
      if (result.slide.id !== slideId) {
        loadedFor.current = `${id}:${result.slide.id}`;
        navigate(`/decks/${id}/slides/${encodeURIComponent(result.slide.id)}`, { replace: true });
      }
    },
    [queryClient, id, slideId, navigate],
  );

  const save = useCallback(
    async (hash?: string) => {
      if (!draft || !base || !slideId || saving) return;
      setSaving(true);
      setSaveError(null);
      try {
        applySaved(await saveSlide(id, slideId, hash ?? base.hash, draft));
        setConflict(null);
      } catch (error) {
        const apiError = asApiError(error);
        if (apiError.code === "FILE_CONFLICT") {
          const fresh = await getDeck(id).catch(() => null);
          const onDisk = fresh?.slides.find((item) => item.id === slideId);
          setConflict({
            disk: onDisk && fresh ? { draft: onDisk.draft, hash: fresh.hashes[onDisk.file]! } : null,
          });
        } else {
          setSaveError(apiError);
        }
      } finally {
        setSaving(false);
      }
    },
    [draft, base, slideId, saving, id, applySaved],
  );

  // Cmd/Ctrl+S saves the active slide.
  useEffect(() => {
    if (isViewer) return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, isViewer]);

  // Guard leaving the deck or switching routes while dirty.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (deck.isPending)
    return (
      <Shell wide hideRail>
        Loading deck…
      </Shell>
    );
  if (deck.isError) return <DeckLoadError deckId={id} error={asApiError(deck.error)} />;
  if (!slide || !draft)
    return (
      <Shell wide hideRail>
        Loading slide…
      </Shell>
    );

  const data = deck.data;
  const violations = dirty && liveViolations ? liveViolations : data.violations;
  const slideViolations = violationsFor(violations, slide);
  const templateError = previewError?.details?.field === "template" ? previewError.message : null;
  const defaultAspect = exportsInfo.data?.defaults.preset ?? "instagram";
  const aspectId =
    aspectOverride ?? (STAGE_ASPECTS.some((a) => a.id === defaultAspect) ? defaultAspect : "instagram");

  const update = (patch: Partial<SlideDraft>) =>
    setDraft((current) => (current ? { ...current, ...patch } : current));

  const goToSlide = (targetId: string, exitGrid = false) => {
    if (targetId !== slideId && (dirty || saving)) {
      setBlockedHint("Save or discard your changes first.");
      return;
    }
    if (targetId !== slideId) {
      loadedFor.current = null;
      navigate(`/decks/${id}/slides/${encodeURIComponent(targetId)}`);
    } else if (exitGrid) {
      const next = new URLSearchParams(searchParams);
      next.delete("view");
      setSearchParams(next);
    }
  };

  const toggleGrid = () => {
    const next = new URLSearchParams(searchParams);
    if (isGrid) next.delete("view");
    else next.set("view", "grid");
    setSearchParams(next);
  };

  const insertImages = (lines: string[], pos?: number) => {
    if (!lines.length) return;
    const view = editorView.current;
    const doc = view ? view.state.doc.toString() : draft.markdown;
    const at = Math.min(pos ?? (view ? view.state.selection.main.head : doc.length), doc.length);
    const text = imageInsertion(doc, at, lines.join("\n\n"));
    if (view) {
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
      view.focus();
    } else {
      update({ markdown: doc.slice(0, at) + text + doc.slice(at) });
    }
  };

  const dropImages = async (files: File[], pos: number) => {
    setImageBusy(true);
    const { uploaded, failed } = await uploadFiles(data.id, files);
    setImageBusy(false);
    setImageErrors(failed);
    if (uploaded.length) void queryClient.invalidateQueries({ queryKey: assetsKey(data.id) });
    insertImages(
      uploaded.map((asset) => imageLine(altFromPath(asset.path), asset.path)),
      pos,
    );
  };

  const saveDeckSettings = async () => {
    setDeckSaving(true);
    setDeckPatchError(null);
    setDeckPatchSaved(false);
    try {
      const updated = await patchDeck(data.id, {
        baseHash: structureHash(data),
        title: deckTitle,
        theme: deckTheme,
        group: deckGroup ? deckGroup : null,
      });
      queryClient.setQueryData(["deck", id], updated);
      loadedFor.current = null;
      setDeckPatchSaved(true);
    } catch (error) {
      setDeckPatchError(asApiError(error));
    } finally {
      setDeckSaving(false);
    }
  };

  const availableThemes = [
    ...new Set([data.theme, ...(workspace.data?.library.themes.map((t) => t.name) ?? [])]),
  ];
  const availableGroups = [
    ...new Set([
      ...(data.group ? [data.group] : []),
      ...(workspace.data?.library.groups.map((g) => g.name) ?? []),
    ]),
  ];

  return (
    <Shell
      wide
      hideRail
      crumb={
        <>
          <Link to="/">{data.path}</Link> · <h1 className="studio-deck-title">{data.title}</h1> · slide{" "}
          {slide.index + 1} of {data.slides.length}
        </>
      }
      actions={
        <div className="studio-top-actions">
          {isViewer ? (
            <span className="tag" data-testid="viewer-readonly-badge">
              Read-only viewer
            </span>
          ) : (
            <>
              <span className={dirty ? "status dirty" : "status"} data-testid="save-status">
                {saving ? "Saving…" : dirty ? "Unsaved changes" : "Saved"}
              </span>
              <button
                type="button"
                className="primary"
                disabled={!dirty || saving}
                onClick={() => void save()}
              >
                Save
              </button>
              <DuplicateDeckButton deckId={data.id} />
            </>
          )}
          <DeckActions
            deckId={data.id}
            slideIndex={slide.index}
            readOnly={isViewer}
            undoBlocked={dirty || saving ? "Save or discard your edits first" : null}
            onUndo={(result) => {
              loadedFor.current = null;
              if (!result.slides.some((item) => item.id === slideId)) {
                const next = result.slides[Math.min(slide.index, result.slides.length - 1)];
                navigate(next ? `/decks/${id}/slides/${encodeURIComponent(next.id)}` : `/decks/${id}`, {
                  replace: true,
                });
              }
            }}
            onSlideRestored={(result) => {
              loadedFor.current = null;
              if (result.slideId !== slideId) {
                navigate(`/decks/${id}/slides/${encodeURIComponent(result.slideId)}`, { replace: true });
              }
            }}
            onRestored={(result) => {
              loadedFor.current = null;
              if (!result.deck) return navigate(`/decks/${id}`, { replace: true });
              if (!result.deck.slides.some((item) => item.id === slideId)) {
                const first = result.deck.slides[0];
                if (first) suppressMissingRedirect.current = true;
                navigate(first ? `/decks/${id}/slides/${encodeURIComponent(first.id)}` : `/decks/${id}`, {
                  replace: true,
                });
              }
            }}
          />
        </div>
      }
    >
      <div className="deck-studio" data-testid="deck-studio">
        {missingSlideNotice ? (
          <div className="notice studio-toast" role="status" data-testid="missing-slide-toast">
            <span>{missingSlideNotice}</span>
            <button type="button" className="ghost small" onClick={() => setMissingSlideNotice(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {blockedHint ? (
          <div className="notice studio-toast" role="status" data-testid="dirty-lock-toast">
            <span>{blockedHint}</span>
            <button type="button" className="ghost small" onClick={() => setBlockedHint(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {saveError ? <ErrorNotice error={saveError} /> : null}
        <GeneratedUsageNotice />

        {duplicated?.duplicatedFrom != null ? (
          <div className="notice" role="status" data-testid="duplicated-notice">
            <p>
              Duplicated from <strong>{duplicated.duplicatedFrom}</strong>.
            </p>
            {duplicated.skipped?.length ? (
              <p>
                Left out (symlinks):{" "}
                {duplicated.skipped.map((item) => (
                  <code key={item}>{item} </code>
                ))}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="studio-workspace">
          <ToolRail
            active={isViewer && activeTool !== "violations" ? null : activeTool}
            violationCount={data.hasBlueprint ? violations.length : 0}
            readOnly={isViewer}
            collapsed={toolRailCollapsed}
            onToggleCollapse={() => setToolRailCollapsed(true)}
            onSelect={(toolId) => setActiveTool((current) => (current === toolId ? null : toolId))}
          />

          {activeTool && (!isViewer || activeTool === "violations") ? (
            <aside className="studio-drawer" aria-label="Tool drawer" data-testid={`drawer-${activeTool}`}>
              <div className="studio-drawer-head">
                <h2>
                  {activeTool === "write" && "Write"}
                  {activeTool === "layout" && "Layout & Theme"}
                  {activeTool === "media" && "Media"}
                  {activeTool === "ai" && "AI & Chat"}
                  {activeTool === "history" && "History"}
                  {activeTool === "violations" && "Violations"}
                </h2>
                <button
                  type="button"
                  className="ghost small"
                  aria-label="Collapse drawer"
                  onClick={() => setActiveTool(null)}
                >
                  ✕
                </button>
              </div>
              <div className="studio-drawer-body">
                {activeTool === "write" ? (
                  <div className="drawer-stack">
                    <div className="form-grid">
                      <label className="field">
                        <span>Template</span>
                        <select
                          value={draft.template ?? ""}
                          aria-invalid={Boolean(templateError)}
                          onChange={(event) => update({ template: event.target.value || null })}
                        >
                          <option value="">Default</option>
                          {data.templates.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                        {templateError ? <small className="field-error">{templateError}</small> : null}
                      </label>
                      <label className="field">
                        <span>Type</span>
                        <input
                          value={draft.type ?? ""}
                          list="slide-types"
                          onChange={(event) => update({ type: event.target.value.trim() || null })}
                        />
                        <datalist id="slide-types">
                          {data.types.map((type) => (
                            <option key={type} value={type} />
                          ))}
                        </datalist>
                      </label>
                      <label className="field">
                        <span>Title</span>
                        <input
                          value={draft.title ?? ""}
                          placeholder="From the first # heading"
                          title={
                            data.kind === "single"
                              ? "Single-file slides take their title from the first # heading."
                              : undefined
                          }
                          disabled={data.kind === "single"}
                          onChange={(event) =>
                            update({ title: event.target.value === "" ? null : event.target.value })
                          }
                        />
                      </label>
                    </div>

                    <div className="field">
                      <div className="markdown-head">
                        <span>Markdown</span>
                        <button type="button" onClick={() => setImageDialog(true)}>
                          Insert image
                        </button>
                      </div>
                      <MarkdownEditor
                        value={draft.markdown}
                        onChange={(markdown) => update({ markdown })}
                        viewRef={editorView}
                        onFiles={(files, pos) => void dropImages(files, pos)}
                        jumpToLine={jumpToLine}
                      />
                      {imageBusy ? <p className="muted">Uploading…</p> : null}
                      {imageErrors.length ? (
                        <ul className="upload-errors" role="alert" data-testid="upload-errors">
                          {imageErrors.map(({ name, error }) => (
                            <li key={name}>
                              <strong>{name}</strong>: {error.message}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>

                    {Object.keys(draft.directives).length ? (
                      <div className="field">
                        <span>Other directives (kept as they are)</span>
                        <dl className="directives">
                          {Object.entries(draft.directives).map(([key, value]) => (
                            <div key={key}>
                              <dt>{key}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {activeTool === "layout" ? (
                  <div className="drawer-stack">
                    <h3>Slide layout</h3>
                    <div className="form-grid">
                      <label className="field">
                        <span>Template</span>
                        <select
                          value={draft.template ?? ""}
                          aria-invalid={Boolean(templateError)}
                          onChange={(event) => update({ template: event.target.value || null })}
                        >
                          <option value="">Default</option>
                          {data.templates.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>Type</span>
                        <input
                          value={draft.type ?? ""}
                          list="slide-types-layout"
                          onChange={(event) => update({ type: event.target.value.trim() || null })}
                        />
                        <datalist id="slide-types-layout">
                          {data.types.map((type) => (
                            <option key={type} value={type} />
                          ))}
                        </datalist>
                      </label>
                    </div>

                    <hr className="drawer-sep" />
                    <h3>Deck settings</h3>
                    {deckPatchError ? <ErrorNotice error={deckPatchError} /> : null}
                    {deckPatchSaved ? (
                      <p className="check-ok" role="status">
                        Deck settings saved.
                      </p>
                    ) : null}
                    <label className="field">
                      <span>Deck title</span>
                      <input
                        value={deckTitle}
                        maxLength={120}
                        onChange={(event) => setDeckTitle(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>Theme</span>
                      <select value={deckTheme} onChange={(event) => setDeckTheme(event.target.value)}>
                        {availableThemes.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Media kit</span>
                      <select value={deckGroup} onChange={(event) => setDeckGroup(event.target.value)}>
                        <option value="">None</option>
                        {availableGroups.map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="primary"
                      disabled={deckSaving || !deckTitle.trim()}
                      onClick={() => void saveDeckSettings()}
                    >
                      {deckSaving ? "Saving…" : "Save deck settings"}
                    </button>
                  </div>
                ) : null}

                {activeTool === "media" ? (
                  <div className="drawer-stack">
                    <div className="drawer-inline-actions">
                      <button type="button" className="primary" onClick={() => setImageDialog(true)}>
                        Insert image
                      </button>
                    </div>
                    <ImagesPanel deckId={data.id} mode="manage" />
                  </div>
                ) : null}

                <div className="drawer-stack" hidden={activeTool !== "ai"}>
                  {base ? (
                    <AiPanel
                      deckId={data.id}
                      slideId={slideId}
                      baseHash={base.hash}
                      dirty={dirty || saving}
                      onApplied={(result) => {
                        if (!result.applied.length) return;
                        loadedFor.current = null;
                        void queryClient.invalidateQueries({ queryKey: ["deck", id] });
                      }}
                    />
                  ) : null}
                  <ChatPanel
                    deck={data}
                    slideId={slideId}
                    onApplied={(result) => {
                      if (!result.applied.length) return;
                      if (!dirty && !saving) loadedFor.current = null;
                      void queryClient.invalidateQueries({ queryKey: ["deck", id] });
                    }}
                  />
                </div>

                <div hidden={activeTool !== "history"}>
                  <HistoryPanel
                    deckId={data.id}
                    onClose={() => setActiveTool(null)}
                    blocked={dirty || saving ? "Save or discard your edits first" : null}
                    onRestored={(result) => {
                      loadedFor.current = null;
                      if (!result.deck) return navigate(`/decks/${id}`, { replace: true });
                      if (!result.deck.slides.some((item) => item.id === slideId)) {
                        const first = result.deck.slides[0];
                        if (first) suppressMissingRedirect.current = true;
                        navigate(
                          first ? `/decks/${id}/slides/${encodeURIComponent(first.id)}` : `/decks/${id}`,
                          {
                            replace: true,
                          },
                        );
                      }
                    }}
                    onSlideRestored={(result) => {
                      loadedFor.current = null;
                      if (result.slideId !== slideId) {
                        navigate(`/decks/${id}/slides/${encodeURIComponent(result.slideId)}`, {
                          replace: true,
                        });
                      }
                    }}
                    onCompare={(from, to, versionsList) => {
                      setCompare({ from, to, versions: versionsList });
                    }}
                  />
                </div>

                {activeTool === "violations" ? (
                  <ViolationsPanel
                    deckId={data.id}
                    slides={data.slides}
                    violations={violations}
                    hasBlueprint={data.hasBlueprint}
                    currentSlideId={slideId}
                  />
                ) : null}
              </div>
            </aside>
          ) : null}

          <SlideFilmstrip
            deck={data}
            violations={violations}
            currentId={slideId}
            locked={dirty || saving}
            readOnly={isViewer}
            collapsed={slidesCollapsed}
            onToggleCollapse={() => setSlidesCollapsed(true)}
            onSelect={(targetId) => {
              if (targetId !== slideId) loadedFor.current = null;
            }}
            onBlockedSwitch={() => setBlockedHint("Save or discard your changes first.")}
            onChanged={(next) => {
              loadedFor.current = null;
              if (next !== slideId) {
                suppressMissingRedirect.current = true;
                navigate(`/decks/${id}/slides/${encodeURIComponent(next)}`, { replace: true });
              }
            }}
          />

          <div className="studio-center">
            {toolRailCollapsed || slidesCollapsed ? (
              <div className="notion-expand-bar" data-testid="notion-expand-bar">
                {toolRailCollapsed ? (
                  <button
                    type="button"
                    className="notion-expand-btn"
                    aria-label="Expand tools sidebar"
                    title="Expand tools"
                    data-testid="expand-tool-rail"
                    onClick={() => setToolRailCollapsed(false)}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                    >
                      <path
                        d="M3 3.5L7.5 8 3 12.5M6.5 3.5L11 8l-4.5 4.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>Tools</span>
                  </button>
                ) : null}
                {slidesCollapsed ? (
                  <button
                    type="button"
                    className="notion-expand-btn"
                    aria-label="Expand slides panel"
                    title="Expand slides"
                    data-testid="expand-slides-panel"
                    onClick={() => setSlidesCollapsed(false)}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="13"
                      height="13"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                    >
                      <path
                        d="M3 3.5L7.5 8 3 12.5M6.5 3.5L11 8l-4.5 4.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span>Slides ({data.slides.length})</span>
                  </button>
                ) : null}
              </div>
            ) : null}
            {compare ? (
              <VersionCompareStage
                deckId={data.id}
                deckKind={data.kind}
                versions={compare.versions}
                initialFrom={compare.from}
                initialTo={compare.to}
                blocked={dirty || saving ? "Save or discard your edits first" : null}
                onClose={() => setCompare(null)}
                onRestored={(result) => {
                  setCompare(null);
                  loadedFor.current = null;
                  if (result.slideId !== slideId) {
                    navigate(`/decks/${id}/slides/${encodeURIComponent(result.slideId)}`, {
                      replace: true,
                    });
                  }
                }}
              />
            ) : isGrid ? (
              <DeckGridOverview
                slides={data.slides}
                violations={violations}
                hasBlueprint={data.hasBlueprint}
                currentSlideId={slideId}
                dirty={dirty || saving}
                onSelectSlide={(targetId) => goToSlide(targetId, true)}
              />
            ) : (
              <StageCanvas
                preview={preview}
                previewError={previewError}
                templateError={templateError}
                slideIndex={slide.index}
                slideCount={data.slides.length}
                slideTitle={slide.title}
                aspectId={aspectId}
                onAspectChange={setAspectOverride}
                zoom={zoom}
                onZoomChange={setZoom}
                slideViolations={slideViolations}
                hasBlueprint={data.hasBlueprint}
                locked={dirty || saving}
                onPrevSlide={() => {
                  const prev = data.slides[slide.index - 1];
                  if (prev) goToSlide(prev.id);
                }}
                onNextSlide={() => {
                  const next = data.slides[slide.index + 1];
                  if (next) goToSlide(next.id);
                }}
                sourceMap={sourceMap}
                onJumpToLine={
                  isViewer
                    ? undefined
                    : (line) => {
                        setActiveTool("write");
                        setJumpToLine({ line, seq: ++jumpSeq.current });
                      }
                }
              />
            )}

            <SpeakerNotesDrawer
              open={notesOpen}
              notes={draft.notes}
              readOnly={isViewer}
              onToggle={() => setNotesOpen((v) => !v)}
              onChange={(notes) => update({ notes })}
            />

            <footer className="studio-statusbar" data-testid="studio-statusbar">
              <button
                type="button"
                className={notesOpen ? "ghost small active" : "ghost small"}
                aria-expanded={notesOpen}
                data-testid="toggle-notes"
                onClick={() => setNotesOpen((v) => !v)}
              >
                Speaker notes
              </button>
              <button
                type="button"
                className={isGrid ? "ghost small active" : "ghost small"}
                aria-pressed={isGrid}
                data-testid="toggle-grid"
                onClick={toggleGrid}
              >
                Grid view
              </button>
              <span className="spacer" />
              <span className="mono muted">
                Slide {slide.index + 1} of {data.slides.length}
                {data.hasBlueprint ? ` · ${violations.length} issues` : ""}
              </span>
            </footer>
          </div>
        </div>
      </div>

      {imageDialog ? (
        <InsertImageDialog
          deckId={data.id}
          canReplace={hasImage(draft.markdown)}
          onClose={() => setImageDialog(false)}
          onInsert={(assetPath, alt) => {
            setImageDialog(false);
            insertImages([imageLine(alt, assetPath)]);
          }}
          onReplace={(assetPath, alt) => {
            setImageDialog(false);
            const next = replaceFirstImage(draft.markdown, alt, assetPath);
            if (next !== null) update({ markdown: next });
          }}
        />
      ) : null}

      {conflict ? (
        <ConflictDialog
          disk={conflict.disk}
          mine={draft}
          onCancel={() => setConflict(null)}
          onOverwrite={(hash) => void save(hash)}
          onReload={(disk) => {
            setBase(disk);
            setDraft(disk.draft);
            setConflict(null);
            void queryClient.invalidateQueries({ queryKey: ["deck", id] });
            loadedFor.current = `${id}:${slideId}`;
            void previewSlide(id, slideId, null).then((result) => {
              setPreview(result.html);
              setSourceMap(result.sourceMap);
            });
          }}
        />
      ) : null}

      {blocker.state === "blocked" ? (
        <LeaveDialog onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} />
      ) : null}
    </Shell>
  );
}

function LeaveDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="leave-title" onCancel={onStay}>
      <h2 id="leave-title">Leave without saving?</h2>
      <p>This slide has unsaved changes.</p>
      <div className="actions">
        <button type="button" onClick={onStay}>
          Stay
        </button>
        <button type="button" className="primary" onClick={onLeave}>
          Leave and discard
        </button>
      </div>
    </dialog>
  );
}
