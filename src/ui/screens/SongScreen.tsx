import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "react-router-dom";
import { parseScore } from "@flipbook-md/score/browser";
import { ApiRequestError, deleteSongDraft, getSong, putSongDraft, saveSong } from "../api";
import { useReadOnly } from "../auth";
import type { SongDetail, SongIssue } from "../../shared/api";
import { SongDocument } from "../song/document";
import { asApiError, EditingActions, explain, type Settle, useEditing } from "../song/editing";
import { Mistakes } from "../song/Mistakes";
import { Saver, type SaveServer } from "../song/saving";
import { SongTools } from "../song/SongTools";
import { Transport, useSongPlayer } from "../song/Transport";
import { Unsaved } from "../song/Unsaved";
import { VersionsDialog } from "./ConflictDialog";
import { ErrorNotice, Shell } from "./Shell";
import { clock } from "./SongList";

type SongSaver = Saver<string, string>;
/** How often a song with a mistake is read again, so a fix in another program shows by itself. */
export const RECHECK_MS = 2000;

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
        {issues ? <Mistakes what="song" issues={issues} text="" /> : <ErrorNotice error={error} />}
        <p>
          <Link to="/">Back to your workspace</Link>
        </p>
      </Shell>
    );
  }
  const { song, issues, text, draft } = detail.data;
  // US-87: the song of a video is opened together with its scene.
  if (song.video) return <Navigate to={`/videos/${song.id}?show=song`} replace />;
  if (draft && choice === null) {
    return (
      <Shell crumb={song.title}>
        <Unsaved
          what="song"
          savedAt={draft.savedAt}
          changed={
            draft.baseHash === detail.data.hash ? [] : [{ name: "song", disk: text, mine: draft.text }]
          }
          problem={
            parseScore(draft.text).score
              ? null
              : "This Studio cannot read your copy. Update Studio before you discard it."
          }
          discard={() => deleteSongDraft(id)}
          onChoose={setChoice}
        />
      </Shell>
    );
  }
  if (draft && choice === "mine") {
    return <SongEditor key={song.id} detail={detail.data} restored={draft.text} />;
  }
  if (issues.length) {
    return (
      <Shell crumb={song.title}>
        <Mistakes what="song" issues={issues} text={text} />
      </Shell>
    );
  }
  return <SongEditor key={song.id} detail={detail.data} restored={null} />;
}

const songServer = (id: string): SaveServer<string, string> => ({
  save: ({ hash }, text) => saveSong(id, hash, text),
  putCopy: ({ hash }, text) => putSongDraft(id, hash, text),
  deleteCopy: () => deleteSongDraft(id),
  explain,
});

const isInvalid = (error: Error | null) =>
  error instanceof ApiRequestError && error.error.code === "SONG_INVALID";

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
  const readOnly = useReadOnly();
  const { song } = detail;
  const [doc] = useState(() => new SongDocument(restored ?? detail.text));
  const [saver] = useState(
    () =>
      new Saver(
        songServer(song.id),
        { text: detail.text, hash: detail.hash },
        { text: restored ?? detail.text, copied: restored },
      ),
  );
  const { text, score, canUndo, canRedo, tried } = useSyncExternalStore(doc.subscribe, doc.getState);
  const saving = useSyncExternalStore(saver.subscribe, saver.getState);
  const { saved, away, conflict, error } = saving;
  const dirty = !saver.isSaved(text);
  const settleRef = useRef<Settle | null>(null);
  const undo = useCallback(() => doc.undo(), [doc]);
  const redo = useCallback(() => doc.redo(), [doc]);
  const latest = useCallback(() => doc.getState().text, [doc]);
  useEditing({ text, latest, saver, settleRef, readOnly, undo, redo });
  const [exporting, setExporting] = useState(false);
  const sound = useSongPlayer(song.id, text, score.parts);

  return (
    <Shell
      crumb={song.title}
      dirty={dirty}
      actions={
        <EditingActions
          {...{ state: saving, dirty, readOnly, canUndo, canRedo }}
          onUndo={undo}
          onRedo={redo}
          onSave={() => saver.save()}
        >
          {/* A formula that was just typed may still be on its way to the engine and back. */}
          <button type="button" onClick={() => settleRef.current?.(() => setExporting(true))}>
            Export
          </button>
        </EditingActions>
      }
    >
      <h1>{song.title}</h1>
      <p className="muted">
        {clock(score.duration)} · {song.file}
      </p>
      {error ? <ErrorNotice error={error} onDismiss={() => saver.dismiss()} /> : null}
      {conflict ? <SongConflict id={song.id} doc={doc} saver={saver} /> : null}
      <Transport player={sound.player} problem={sound.problem} beatsPerBar={score.beatsPerBar} />
      <SongTools
        {...{ id: song.id, doc, text, score, tried, readOnly, settleRef, sound }}
        exporting={
          exporting ? { ...saver.exportSource(text, (hash) => hash), hash: saved.hash, dirty, away } : null
        }
        onExported={() => setExporting(false)}
      />
    </Shell>
  );
}
