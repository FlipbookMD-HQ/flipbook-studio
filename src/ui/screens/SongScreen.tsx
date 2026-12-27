import { useCallback, useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { MODES, parseScore, type Score } from "@flipbook-md/score/browser";
import { ApiRequestError, getSong, saveSong } from "../api";
import { useAuth } from "../auth";
import type { ApiError, SongDetail, SongIssue } from "../../shared/api";
import { setInSong, type SongPath, type SongValue } from "../song/edit";
import { Transport } from "../song/Transport";
import { ErrorNotice, Shell } from "./Shell";
import { clock } from "./SongList";

const LETTERS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (pitch: number) => `${LETTERS[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
/** From A0 to C6: lower or higher scales leave no room for the parts. */
const ROOTS = Array.from({ length: 64 }, (_, i) => i + 21);
/** How often a song with a mistake is read again, so a fix in another program shows by itself. */
const RECHECK_MS = 2000;

const asApiError = (error: Error): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: error.message };

export function SongScreen() {
  const { id = "" } = useParams();
  const detail = useQuery({
    queryKey: ["song", id],
    queryFn: () => getSong(id),
    // An open song keeps the text it started from. Only a broken one is read again.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.issues.length || isInvalid(state.error) ? RECHECK_MS : false,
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
  const { song, issues, text } = detail.data;
  if (issues.length) {
    return (
      <Shell crumb={song.title}>
        <BrokenSong issues={issues} text={text} />
      </Shell>
    );
  }
  return <SongEditor key={song.id} detail={detail.data} />;
}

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

function SongEditor({ detail }: { detail: SongDetail }) {
  const auth = useAuth();
  const readOnly = auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
  const { song } = detail;
  const [saved, setSaved] = useState({ text: detail.text, hash: detail.hash });
  const [text, setText] = useState(detail.text);
  // Only a valid text gets here, so there is always a score.
  const score = parseScore(text).score as Score;
  const dirty = text !== saved.text;
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: async (sent: string) => ({ text: sent, ...(await saveSong(song.id, saved.hash, sent)) }),
    onSuccess: (result) => {
      setSaved(result);
      void queryClient.invalidateQueries({ queryKey: ["workspace"] });
    },
  });
  const { mutate, isPending } = save;
  const canSave = dirty && !readOnly && !isPending;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "s" || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      event.preventDefault();
      if (canSave) mutate(text);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSave, mutate, text]);

  /** Changes the song, or returns why it cannot. */
  const change = useCallback(
    (path: SongPath, value: SongValue): string | null => {
      let next: string;
      try {
        next = setInSong(text, path, value);
      } catch (error) {
        return (error as Error).message;
      }
      const [issue] = parseScore(next).issues;
      if (issue) return issue.hint;
      setText(next);
      return null;
    },
    [text],
  );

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
            {readOnly ? "Read-only" : isPending ? "Saving…" : dirty ? "Not saved" : "Saved"}
          </span>
          {readOnly ? null : (
            <button type="button" className="primary" disabled={!canSave} onClick={() => mutate(text)}>
              Save
            </button>
          )}
        </>
      }
    >
      <h1>{song.title}</h1>
      <p className="muted">
        {clock(score.duration)} · {song.file}
      </p>
      {save.error ? <ErrorNotice error={asApiError(save.error)} onDismiss={() => save.reset()} /> : null}
      <Transport text={text} beatsPerBar={score.beatsPerBar} />
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Song</legend>
        <NumberField
          label="Length"
          unit="seconds"
          value={score.duration}
          onChange={(value) => change(["duration"], value)}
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
      <section aria-labelledby="parts-title">
        <h2 id="parts-title">Parts</h2>
        <ul className="song-parts">
          {score.parts.map((part) => (
            <li key={part.id} data-testid="song-part">
              <strong>{part.id}</strong>
              <span className="muted">
                {part.sound} · {part.rhythm.rule} rhythm · {part.melody.rule} melody
              </span>
            </li>
          ))}
        </ul>
      </section>
    </Shell>
  );
}

/** A number that changes the song when it is finished: on Enter, on leaving it, or with its arrows. */
function NumberField({
  label,
  unit,
  hint,
  value,
  onChange,
}: {
  label: string;
  unit?: string;
  hint?: string;
  value: number;
  /** Returns why the value was refused, or null. */
  onChange: (value: number) => string | null;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  function finish() {
    if (draft === null) return;
    const next = draft.trim() === "" ? NaN : Number(draft);
    const refused = next === value ? null : Number.isFinite(next) ? onChange(next) : "Type a number.";
    setProblem(refused);
    if (!refused) setDraft(null);
  }

  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {unit ? <small className="hint"> {unit}</small> : null}
      </label>
      <input
        id={id}
        inputMode="decimal"
        value={draft ?? String(value)}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem || hint ? `${id}-note` : undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={finish}
        onKeyDown={(event) => {
          if (event.key === "Enter") finish();
          // Save the number that is being typed too.
          if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey)) event.currentTarget.blur();
          if (event.key === "Escape") {
            setDraft(null);
            setProblem(null);
          }
        }}
      />
      {problem ? (
        <small id={`${id}-note`} className="field-error" role="alert">
          {problem}
        </small>
      ) : hint ? (
        <small id={`${id}-note`} className="hint">
          {hint}
        </small>
      ) : null}
    </div>
  );
}
