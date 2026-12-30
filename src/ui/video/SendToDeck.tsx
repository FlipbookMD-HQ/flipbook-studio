import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { ApiError, ExportVideoRequest, SendVideoRequest, SendVideoResponse } from "../../shared/api";
import { isSentVideo, MB } from "../../shared/video";
import { ApiRequestError, getDeck, getVideosToSend, getWorkspace, listAssets, sendVideo } from "../api";
import { formatBytes } from "../images";
import { ErrorNotice } from "../screens/Shell";
import { asApiError } from "../song/editing";

type Format = ExportVideoRequest["formats"][number];
/** What the export window starts with. */
export type ExportWish = Pick<ExportVideoRequest, "quality"> & { formats: readonly Format[] };
const NAMES: Record<Format, string> = { "9x16": "Vertical", "16x9": "Horizontal" };
const KEEP = "keep both";
/** The deck is not the one on the screen any more. */
const STALE = new Set(["FILE_CONFLICT", "VIDEO_EXISTS", "SLIDE_NOT_FOUND"]);

/** US-74: puts a finished video in a deck. */
export function SendToDeck({
  id,
  dirty,
  onExport,
  onClose,
}: {
  id: string;
  /** The page has changes that are in no export. */
  dirty: boolean;
  onExport: (wish: ExportWish) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  const queryClient = useQueryClient();
  // Read again each time: files and decks also change outside this page.
  const fresh = { gcTime: 0, staleTime: 0, retry: false } as const;
  const finished = useQuery({ queryKey: ["send", id], queryFn: () => getVideosToSend(id), ...fresh });
  const workspace = useQuery({ queryKey: ["send-decks"], queryFn: getWorkspace, ...fresh });
  const decks = workspace.data?.decks.filter(({ error }) => !error);
  const videos = finished.data?.videos ?? [];

  const [format, setFormat] = useState<Format | null>(null);
  const video = videos.find((video) => video.format === format) ?? videos[0];
  const [deckId, setDeckId] = useState("");
  const deck = useQuery({
    queryKey: ["send-deck", deckId],
    queryFn: async () => {
      // The images first: a change after that is found by the fingerprints of the deck.
      const { assets } = await listAssets(deckId);
      return { ...(await getDeck(deckId)), assets };
    },
    enabled: deckId !== "",
    ...fresh,
  });
  const [isNew, setIsNew] = useState(true);
  const [chosenSlide, setChosenSlide] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [sent, setSent] = useState<SendVideoResponse | null>(null);

  const slides = deck.data?.slides ?? [];
  const slide = slides.find((slide) => slide.id === chosenSlide) ?? slides.at(-1);
  const there = video ? (deck.data?.assets.filter(({ path }) => isSentVideo(path, video.name)) ?? []) : [];
  const replaced = there.find(({ path }) => path === choice);
  const decided = there.length === 0 || replaced !== undefined || choice === KEEP;
  /** A replaced video stays where it is. */
  const needsSlide = decided && !replaced?.usedBy.length;
  const limit = finished.data?.limit ?? 0;
  const isTooLarge = video !== undefined && video.bytes > limit;
  const isReady = Boolean(video && deck.data && !deck.isFetching && decided && !isTooLarge && !sending);

  const send = async () => {
    if (!video || !deck.data || !slide) return;
    const { hashes, kind, path } = deck.data;
    const structure = hashes[kind === "folder" ? "presentation.yml" : path]!;
    const request: SendVideoRequest = {
      ...{ file: video.file, deckId },
      ...(replaced ? { existing: "replace", path: replaced.path } : there.length ? { existing: "keep" } : {}),
      ...(needsSlide
        ? {
            slide: isNew
              ? { after: slide.id, baseHash: structure }
              : { in: slide.id, baseHash: hashes[slide.file]! },
          }
        : {}),
    };
    setSending(true);
    setError(null);
    try {
      const result = await sendVideo(id, request);
      setSent({ ...result, slideId: result.slideId ?? usedHere?.slideId ?? null });
      // The deck must not open with what was read before.
      queryClient.removeQueries({ queryKey: ["deck", deckId] });
      queryClient.removeQueries({ queryKey: ["assets", deckId] });
      void queryClient.invalidateQueries({ queryKey: ["workspace"] });
    } catch (reason) {
      const problem = asApiError(reason as Error);
      setError(problem);
      if (reason instanceof ApiRequestError && STALE.has(problem.code)) {
        setChoice(null);
        void deck.refetch();
      }
    } finally {
      setSending(false);
    }
  };
  const usedHere = replaced?.usedBy.find((use) => use.deckId === deckId && use.slideId !== null);
  const close = () => {
    if (!sending) onClose();
  };
  const problem = finished.error ?? workspace.error ?? deck.error;
  const isStale = Boolean(video && (video.isOld || dirty));

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="send-title"
      data-testid="send-to-deck"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="send-title">Send to a deck</h2>
      {problem ? <ErrorNotice error={asApiError(problem)} /> : null}
      {sent ? (
        <div role="status" data-testid="send-done">
          <p>
            The video is in <strong>{deck.data?.title}</strong>. You can undo this in the deck.
          </p>
          <p>
            <Link
              to={`/decks/${sent.deckId}${sent.slideId ? `/slides/${encodeURIComponent(sent.slideId)}` : ""}`}
            >
              Open the deck
            </Link>
          </p>
        </div>
      ) : !finished.data || !decks ? (
        problem ? null : (
          <p role="status">Looking for your videos and decks…</p>
        )
      ) : !video ? (
        <p>This project has no finished video yet. Export it first.</p>
      ) : !decks.length ? (
        <p>There is no deck in this workspace yet. Create one on the first page.</p>
      ) : (
        <>
          <fieldset className="plain export-choice">
            <legend>Video</legend>
            {videos.map(({ format, file, bytes }) => (
              <label key={format} className="choice">
                <input
                  type="radio"
                  name="send-video"
                  checked={video.format === format}
                  onChange={() => {
                    setFormat(format);
                    setChoice(null);
                  }}
                />{" "}
                {NAMES[format]}{" "}
                <span className="muted">
                  {file}, {formatBytes(bytes)}
                </span>
              </label>
            ))}
          </fieldset>
          {isTooLarge ? (
            <p className="field-error" role="alert" data-testid="send-too-large">
              This video is too large. A deck takes at most {limit / MB} MB.{" "}
              <button type="button" onClick={() => onExport({ formats: [video.format], quality: "small" })}>
                Export a smaller file
              </button>
            </p>
          ) : isStale ? (
            <p className="notice" data-testid="send-old">
              {dirty
                ? "Your unsaved changes are not in this video."
                : "The project changed after this video was exported."}{" "}
              <button type="button" onClick={() => onExport({ formats: [video.format], quality: "high" })}>
                Export it again
              </button>
            </p>
          ) : null}
          <label className="field">
            <span>Deck</span>
            <select
              value={deckId}
              onChange={(event) => {
                setDeckId(event.target.value);
                setChosenSlide(null);
                setChoice(null);
                setError(null);
              }}
            >
              <option value="" disabled>
                Choose a deck
              </option>
              {decks.map(({ id, title, path }) => (
                <option key={id} value={id}>
                  {title} ({path})
                </option>
              ))}
            </select>
          </label>
          {there.length ? (
            <fieldset className="plain export-choice" data-testid="send-existing">
              <legend>This deck already has this video</legend>
              {there.map(({ path, usedBy }) => (
                <label key={path} className="choice">
                  <input
                    type="radio"
                    name="send-existing"
                    checked={choice === path}
                    onChange={() => setChoice(path)}
                  />{" "}
                  Replace {path.replace(/^assets\//, "")}
                  <span className="hint muted">
                    {usedBy.length
                      ? `It changes wherever it is shown: ${usedBy.map(({ label }) => label).join(", ")}`
                      : "It is on no slide now."}
                  </span>
                </label>
              ))}
              <label className="choice">
                <input
                  type="radio"
                  name="send-existing"
                  checked={choice === KEEP}
                  onChange={() => setChoice(KEEP)}
                />{" "}
                Keep both
              </label>
            </fieldset>
          ) : null}
          {deck.data && needsSlide ? (
            <fieldset className="plain export-choice">
              <legend>Where</legend>
              <label className="choice">
                <input type="radio" name="send-where" checked={isNew} onChange={() => setIsNew(true)} /> On a
                new slide
              </label>
              <label className="choice">
                <input type="radio" name="send-where" checked={!isNew} onChange={() => setIsNew(false)} /> At
                the end of a slide
              </label>
              <label className="field">
                <span>{isNew ? "After slide" : "Slide"}</span>
                <select value={slide?.id ?? ""} onChange={(event) => setChosenSlide(event.target.value)}>
                  {slides.map(({ id, index, title }) => (
                    <option key={id} value={id}>
                      {index + 1}. {title || "Untitled"}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
          ) : null}
          {deckId && deck.isPending ? <p role="status">Opening the deck…</p> : null}
        </>
      )}
      {error ? <ErrorNotice error={error} /> : null}
      <div className="actions">
        <button type="button" onClick={close} disabled={sending}>
          {sent ? "Close" : "Cancel"}
        </button>
        {finished.data && !video ? (
          <button
            type="button"
            className="primary"
            onClick={() => onExport({ formats: ["9x16", "16x9"], quality: "high" })}
          >
            Export videos
          </button>
        ) : sent ? null : (
          <button type="button" className="primary" disabled={!isReady} onClick={() => void send()}>
            {sending ? "Sending…" : "Send"}
          </button>
        )}
      </div>
    </dialog>
  );
}
