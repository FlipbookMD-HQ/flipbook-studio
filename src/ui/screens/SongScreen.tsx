import { useEffect, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { MODES, parseScore, type Score } from "@flipbook-md/score/browser";
import { ApiRequestError, deleteSongDraft, getSong, putSongDraft, saveSong } from "../api";
import { useAuth } from "../auth";
import type { ApiError, SongDetail, SongDraft, SongIssue } from "../../shared/api";
import { SongDocument } from "../song/document";
import type { SongPath, SongValue } from "../song/edit";
import { SongSaver, type SongServer } from "../song/saving";
import { NumberField } from "../song/fields";
import { PartEditor } from "../song/PartEditor";
import { ExportDialog } from "../song/ExportDialog";
import { blocksPast, guessEnd } from "../song/blocks";
import { Mixer } from "../song/Mixer";
import { followNames } from "../song/mix";
import { SoundEditor } from "../song/SoundEditor";
import { noteName } from "../song/pitch";
import { Timeline } from "../song/Timeline";
import { Transport, useSongPlayer } from "../song/Transport";
import { undoShortcut } from "../undo";
import { VersionsDialog } from "./ConflictDialog";
import { ErrorNotice, Shell } from "./Shell";
import { clock } from "./SongList";

/** From A0 to C6: lower or higher scales leave no room for the parts. */
const ROOTS = Array.from({ length: 64 }, (_, i) => i + 21);
/** How often a song with a mistake is read again, so a fix in another program shows by itself. */
const RECHECK_MS = 2000;

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
const asApiError = (error: Error): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: error.message };

export function SongScreen() {
  const { id = "" } = useParams();
  return <OpenSong key={id} id={id} />;
}

function OpenSong({ id }: { id: string }) {
  /** What to do with work that was not saved last time. */
  const [choice, setChoice] = useState<"mine" | "file" | null>(null);
  const detail = useQuery({
    queryKey: ["song", id],
    queryFn: () => getSong(id),
    // An open song keeps the text it started from. Only a broken one is read again.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: ({ state }) =>
      choice !== "mine" && (state.data?.issues.length || isInvalid(state.error)) ? RECHECK_MS : false,
  });
  // Coming back to a song reads it again, in case it changed outside Studio meanwhile.
  const queryClient = useQueryClient();
  useEffect(() => () => queryClient.removeQueries({ queryKey: ["song", id] }), [queryClient, id]);

  if (detail.isPending) return <Shell>Loading song…</Shell>;
  if (detail.isError) {
    const error = asApiError(detail.error);
    const issues = isInvalid(detail.error) ? (error.details?.issues as SongIssue[] | undefined) : undefined;
    return (
      <Shell>
        {issues ? <BrokenSong issues={issues} text="" /> : <ErrorNotice error={error} />}
        <p>
          <Link to="/">Back to your workspace</Link>
        </p>
      </Shell>
    );
  }
  const { song, issues, text, draft } = detail.data;
  if (draft && choice === null) {
    return (
      <Shell crumb={song.title}>
        <Unsaved detail={detail.data} draft={draft} onChoose={setChoice} />
      </Shell>
    );
  }
  if (draft && choice === "mine") {
    return <SongEditor key={song.id} detail={detail.data} restored={draft.text} />;
  }
  if (issues.length) {
    return (
      <Shell crumb={song.title}>
        <BrokenSong issues={issues} text={text} />
      </Shell>
    );
  }
  return <SongEditor key={song.id} detail={detail.data} restored={null} />;
}

const songServer = (id: string): SongServer => ({
  save: (baseHash, text) => saveSong(id, baseHash, text),
  putCopy: (baseHash, text) => putSongDraft(id, baseHash, text),
  deleteCopy: () => deleteSongDraft(id),
  explain(error) {
    if (error instanceof ApiRequestError) return error.status > 501 ? null : error.error;
    // `fetch` throws this when nothing answers.
    return error instanceof TypeError ? null : asApiError(error as Error);
  },
});

const isInvalid = (error: Error | null) =>
  error instanceof ApiRequestError && error.error.code === "SONG_INVALID";

function BrokenSong({ issues, text }: { issues: SongIssue[]; text: string }) {
  const lines = text.split(/\r?\n/);
  return (
    <section className="song-broken" data-testid="song-broken">
      <h1>This song has {issues.length === 1 ? "a mistake" : `${issues.length} mistakes`}</h1>
      <p className="muted">
        Studio has not changed the file. Fix it in a text editor and save it: this page checks it again by
        itself.
      </p>
      <ol>
        {issues.map((issue, i) => (
          <li key={i}>
            <strong>{issue.message}</strong> {issue.hint}
            <p className="mono">
              {issue.file}
              {issue.line ? `, line ${issue.line}` : ""}
            </p>
            {issue.line && lines[issue.line - 1]?.trim() ? <pre>{lines[issue.line - 1]!.trim()}</pre> : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** US-62: work that was not saved last time. Nothing else can happen before the user chooses. */
function Unsaved({
  detail,
  draft,
  onChoose,
}: {
  detail: SongDetail;
  draft: SongDraft;
  onChoose: (choice: "mine" | "file") => void;
}) {
  const changed = draft.baseHash !== detail.hash;
  const usable = parseScore(draft.text).score !== null;
  const discard = useMutation({
    mutationFn: () => deleteSongDraft(detail.song.id),
    onSuccess: () => onChoose("file"),
  });
  return (
    <section data-testid="song-unsaved">
      <h1>You have unsaved work in this song</h1>
      <p>
        Studio kept a copy from{" "}
        <time dateTime={draft.savedAt}>{new Date(draft.savedAt).toLocaleString()}</time>.
        {changed
          ? " The song file has also changed since then. Compare both versions and choose which one to keep."
          : " Restore it to go on where you stopped. The song file stays as it is until you save."}
      </p>
      {changed ? (
        <div className="conflict-compare">
          <div>
            <h2>The song file</h2>
            <pre className="disk-version" data-testid="disk-version">
              {detail.text || "(empty)"}
            </pre>
          </div>
          <div>
            <h2>Your unsaved work</h2>
            <pre className="disk-version" data-testid="local-version">
              {draft.text}
            </pre>
          </div>
        </div>
      ) : null}
      {usable ? null : (
        <p className="field-error">This Studio cannot read your copy. Update Studio before you discard it.</p>
      )}
      {discard.error ? <ErrorNotice error={asApiError(discard.error)} /> : null}
      <div className="song-choice">
        <button type="button" className="primary" disabled={!usable} onClick={() => onChoose("mine")}>
          Restore my work
        </button>
        <button type="button" disabled={discard.isPending} onClick={() => discard.mutate()}>
          Discard my work
        </button>
      </div>
    </section>
  );
}

/** The file changed since it was opened, so the save was refused. */
function SongConflict({ id, doc, saver }: { id: string; doc: SongDocument; saver: SongSaver }) {
  const file = useQuery({ queryKey: ["song-file", id], queryFn: () => getSong(id), gcTime: 0, retry: false });
  const { data } = file;
  const { text } = useSyncExternalStore(doc.subscribe, doc.getState);

  if (file.error) return <ErrorNotice error={asApiError(file.error)} onDismiss={() => saver.dismiss()} />;
  return (
    <VersionsDialog
      what="song"
      disk={data?.text ?? null}
      mine={text}
      reloadLabel="Use the version on disk"
      onCancel={() => saver.dismiss()}
      reloadProblem={
        data?.issues.length ? "The version on disk has a mistake, so Studio cannot open it." : undefined
      }
      onReload={() => {
        if (!data) return;
        // One step, so Undo brings the user's own version back.
        doc.replace(data.text);
        saver.accept(data);
      }}
      onOverwrite={() => {
        if (!data) return;
        saver.accept(data);
        saver.save();
      }}
    />
  );
}

/** How the editor starts: from the file, or from restored work that is not saved yet. */
function SongEditor({ detail, restored }: { detail: SongDetail; restored: string | null }) {
  const auth = useAuth();
  const readOnly = auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
  const { song } = detail;
  const queryClient = useQueryClient();
  const [doc] = useState(() => new SongDocument(restored ?? detail.text));
  const [saver] = useState(
    () =>
      new SongSaver(
        songServer(song.id),
        { text: detail.text, hash: detail.hash },
        { text: restored ?? detail.text, copied: restored },
      ),
  );
  const { text, score, canUndo, canRedo, tried } = useSyncExternalStore(doc.subscribe, doc.getState);
  const { saved, saving, away, conflict, error } = useSyncExternalStore(saver.subscribe, saver.getState);
  const dirty = text !== saved.text;

  useEffect(() => {
    if (!readOnly) saver.edit(text);
  }, [saver, readOnly, text]);
  useEffect(() => {
    saver.open();
    // The page may never come back, so do not wait for the usual second.
    const onHide = () => document.visibilityState === "hidden" && saver.flush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      saver.close();
    };
  }, [saver]);
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["workspace"] });
  }, [queryClient, saved]);

  /** US-67: the parts that are heard alone. Only for listening, so it is not part of the song. */
  const [solo, setSolo] = useState<{ ids: readonly string[]; parts: Score["parts"] }>({
    ids: [],
    parts: score.parts,
  });
  if (solo.parts !== score.parts) {
    setSolo({ ids: followNames(solo.ids, solo.parts, score.parts), parts: score.parts });
  }
  const { player, client, problem } = useSongPlayer(text, score.parts, solo.ids);
  useEffect(() => {
    if (readOnly) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        // The field with the focus has already finished (see TextField), but its formula may still be
        // on its way to the engine and back.
        client.whenAnswered(() => {
          saver.edit(doc.getState().text);
          if (doc.getState().text !== saver.getState().saved.text) saver.save();
        });
        return;
      }
      const step = undoShortcut(event);
      // A field keeps its own undo while something is being typed in it.
      if (!step || (event.target as Element).closest?.("[data-typing], textarea, [contenteditable]")) return;
      event.preventDefault();
      doc[step]();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, saver, client, readOnly]);

  const [selected, setSelected] = useState<string | null>(null);
  const index = Math.max(
    0,
    score.parts.findIndex((part) => part.id === selected),
  );

  const [exporting, setExporting] = useState(false);
  /** Null follows the chosen part. */
  const [soundName, setSoundName] = useState<string | null>(null);

  const change = (path: SongPath, value: SongValue) => doc.set(path, value);

  /** US-82: the notes of the song before it got shorter, by the second where they start. */
  const [longer, setLonger] = useState<{ duration: number; notes: number[] } | null>(null);
  const setLength = (duration: number) => {
    const { sound } = player;
    if (sound && duration < score.duration && !(longer && longer.duration >= score.duration))
      setLonger({ duration: score.duration, notes: sound.notes.map((note) => note.time) });
    return change(["duration"], duration);
  };
  const notesLost =
    longer && score.duration < longer.duration
      ? longer.notes.filter((time) => time >= score.duration).length
      : 0;
  const blocksLost = blocksPast(score.parts, guessEnd(score));

  const [first] = score.tempo;
  const steady = score.tempo.length === 1;
  // A song without a tempo of its own gets one; otherwise only the number changes.
  const setTempo = (bpm: number) => change(["tempo", 0, "bpm"], bpm) && change(["tempo"], [{ beat: 0, bpm }]);

  return (
    <Shell
      crumb={song.title}
      dirty={dirty}
      actions={
        <>
          <span className="muted" role="status" data-testid="save-state">
            {readOnly
              ? "Read-only"
              : away && dirty
                ? "Not saved. Studio is not answering; trying again…"
                : saving
                  ? "Saving…"
                  : dirty
                    ? "Not saved"
                    : "Saved"}
          </span>
          {readOnly ? null : (
            <>
              <button type="button" disabled={!canUndo} onClick={() => doc.undo()}>
                Undo
              </button>
              <button type="button" disabled={!canRedo} onClick={() => doc.redo()}>
                Redo
              </button>
              <button
                type="button"
                className="primary"
                disabled={!dirty || saving}
                onClick={() => saver.save()}
              >
                Save
              </button>
              {/* A formula that was just typed may still be on its way to the engine and back. */}
              <button type="button" onClick={() => client.whenAnswered(() => setExporting(true))}>
                Export
              </button>
            </>
          )}
        </>
      }
    >
      <h1>{song.title}</h1>
      <p className="muted">
        {clock(score.duration)} · {song.file}
      </p>
      {error ? <ErrorNotice error={error} onDismiss={() => saver.dismiss()} /> : null}
      {conflict ? <SongConflict id={song.id} doc={doc} saver={saver} /> : null}
      {exporting ? (
        <ExportDialog
          id={song.id}
          text={text}
          parts={score.parts}
          solo={solo.ids}
          saver={saver}
          player={player}
          onClose={() => setExporting(false)}
        />
      ) : null}
      <Transport player={player} problem={problem} beatsPerBar={score.beatsPerBar} />
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Song</legend>
        <NumberField
          label="Length"
          unit="seconds"
          value={score.duration}
          hint="Up to 300 seconds."
          onChange={setLength}
        />
        {steady ? (
          <NumberField label="Tempo" unit="beats per minute" value={first!.bpm} onChange={setTempo} />
        ) : (
          <div className="field">
            <span>Tempo</span>
            <p data-testid="tempo-changes">
              {score.tempo.map((point) => `${point.bpm} from beat ${point.beat}`).join(", ")}
            </p>
            <small className="hint">This song changes its tempo. Edit it in the song file for now.</small>
          </div>
        )}
        <NumberField
          label="Beats in a bar"
          value={score.beatsPerBar}
          onChange={(value) => change(["beatsPerBar"], value)}
        />
        <label className="field">
          <span>Main note</span>
          <select
            value={score.scale.root}
            onChange={(event) => change(["scale", "root"], noteName(Number(event.target.value)))}
          >
            {(ROOTS.includes(score.scale.root) ? ROOTS : [score.scale.root, ...ROOTS]).map((pitch) => (
              <option key={pitch} value={pitch}>
                {noteName(pitch)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Scale</span>
          <select
            value={score.scale.mode}
            onChange={(event) => change(["scale", "mode"], event.target.value)}
          >
            {MODES.map((mode) => (
              <option key={mode} value={mode}>
                {mode.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <NumberField
          label="Seed"
          value={score.seed}
          hint="Another seed gives other notes in the same scale."
          onChange={(value) => change(["seed"], value)}
        />
      </fieldset>
      <p className="muted" role="status" data-testid="song-lost">
        {notesLost || blocksLost ? (
          <>
            The song ends at {clock(score.duration)}.
            {notesLost
              ? ` ${counted(notesLost, "note")} after that ${notesLost === 1 ? "is" : "are"} no longer heard.`
              : ""}
            {blocksLost
              ? ` ${counted(blocksLost, "block")} on the timeline ${blocksLost === 1 ? "goes" : "go"} past the end.`
              : ""}{" "}
            Nothing was removed from the song: make it longer to hear them again.
          </>
        ) : null}
      </p>
      <Timeline
        doc={doc}
        score={score}
        index={index}
        onSelect={(id) => {
          setSelected(id);
          setSoundName(null);
        }}
        player={player}
        readOnly={readOnly}
      />
      <Mixer
        doc={doc}
        score={score}
        solo={solo.ids}
        onSolo={(ids) => setSolo({ ids, parts: score.parts })}
        player={player}
        readOnly={readOnly}
      />
      <PartEditor
        key={score.parts[index]!.id}
        doc={doc}
        score={score}
        text={text}
        index={index}
        tried={tried.get(score.parts[index]!.id) ?? []}
        player={player}
        readOnly={readOnly}
      />
      <SoundEditor
        doc={doc}
        score={score}
        text={text}
        index={index}
        chosen={soundName}
        onChoose={setSoundName}
        player={player}
        client={client}
        problem={problem}
        readOnly={readOnly}
      />
    </Shell>
  );
}
