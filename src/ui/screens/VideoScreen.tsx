import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { filesOf } from "@flipbook-md/motion/browser";
import { parseScore } from "@flipbook-md/score/browser";
import { ApiRequestError, deleteVideoDraft, getVideo, putVideoDraft, saveVideo } from "../api";
import { useReadOnly } from "../auth";
import type { SongIssue, VideoDetail, VideoDraft, VideoFile } from "../../shared/api";
import { asApiError, EditingActions, explain, type Settle, useEditing } from "../song/editing";
import { IssueList, Mistakes } from "../song/Mistakes";
import { Saver, type SaveServer } from "../song/saving";
import { SongTools } from "../song/SongTools";
import { Transport } from "../song/Transport";
import { Unsaved } from "../song/Unsaved";
import { ProjectDocument, type ProjectTexts, sameTexts, type Which } from "../video/document";
import { Movement } from "../video/Movement";
import { Animations } from "../video/AnimationPanel";
import { ExportVideos } from "../video/ExportVideos";
import { type ExportWish, SendToDeck } from "../video/SendToDeck";
import { Keyframes, TempoOffer } from "../video/Keyframes";
import { TIMING } from "../video/animations";
import { linksOf } from "../video/linked-parts";
import { useObjects } from "../video/objects";
import { knownOf } from "../../shared/video";
import { useVideoSound } from "../video/playing";
import { ScenePanel } from "../video/ScenePanel";
import { ScenePreview } from "../video/ScenePreview";
import {
  changedFiles,
  changesOf,
  type ProjectHashes,
  type SavedProject,
  savedOf,
  withFile,
} from "../video/versions";
import { VersionsDialog } from "./ConflictDialog";
import { ErrorNotice, Shell } from "./Shell";
import { clock } from "./SongList";
import { RECHECK_MS } from "./SongScreen";

const isTiming = ({ type }: { type: string }) => type === "timing";

type ProjectSaver = Saver<ProjectTexts, ProjectHashes>;

export function VideoScreen() {
  const { id = "" } = useParams();
  return <OpenVideo key={id} id={id} />;
}

const isInvalid = (error: Error | null) =>
  error instanceof ApiRequestError && error.error.code === "SCENE_INVALID";
/** A mistake that somebody may be fixing in another program right now. */
const hasProblem = ({ video, scene, song, files }: VideoDetail) =>
  [video, scene, song].some((part) => part?.issues.length) || files.some(({ problem }) => problem);

/** US-87: a scene and its song, opened together (tech-spec D101). */
function OpenVideo({ id }: { id: string }) {
  const detail = useQuery({
    queryKey: ["video", id],
    queryFn: () => getVideo(id),
    staleTime: Infinity,
    // US-89: a picture or character may have been changed in another program.
    refetchOnWindowFocus: "always",
    retry: false,
    refetchInterval: ({ state }) =>
      (state.data && hasProblem(state.data)) || isInvalid(state.error) ? RECHECK_MS : false,
  });
  // Coming back to a video reads it again, in case it changed outside Studio meanwhile.
  const queryClient = useQueryClient();
  useEffect(() => () => queryClient.removeQueries({ queryKey: ["video", id] }), [queryClient, id]);

  if (detail.isPending) return <Shell>Loading video…</Shell>;
  // An open video stays open when it cannot be read for a moment.
  if (!detail.data) {
    const error = asApiError(detail.error);
    const issues = isInvalid(detail.error) ? (error.details?.issues as SongIssue[] | undefined) : undefined;
    return (
      <Shell>
        {issues ? <Mistakes what="video" issues={issues} text="" /> : <ErrorNotice error={error} />}
        <p>
          <Link to="/">Back to your workspace</Link>
        </p>
      </Shell>
    );
  }
  return <OpenedVideo detail={detail.data} />;
}

function OpenedVideo({ detail }: { detail: VideoDetail }) {
  /** What to do with work that was not saved last time. */
  const [choice, setChoice] = useState<"mine" | "file" | null>(null);
  // While the video is open, its own recovery copy arrives here too. That one is not from last time.
  const [draft] = useState(detail.draft);
  if (draft && choice === null) {
    return (
      <Shell crumb={detail.video.title}>
        <UnsavedVideo {...{ detail, draft }} onChoose={setChoice} />
      </Shell>
    );
  }
  return <VideoEditor detail={detail} restored={choice === "mine" ? draft : null} />;
}

function UnsavedVideo({
  detail,
  draft,
  onChoose,
}: {
  detail: VideoDetail;
  draft: VideoDraft;
  onChoose: (choice: "mine" | "file") => void;
}) {
  const changed = (["scene", "song"] as const).flatMap((name) => {
    const [mine, disk] = [draft[name], detail[name]];
    return mine && disk && mine.baseHash !== disk.hash ? [{ name, disk: disk.text, mine: mine.text }] : [];
  });
  const problem =
    draft.song && !detail.song
      ? "The song of this project is missing. Put it back to restore your work."
      : draft.song && !parseScore(draft.song.text).score
        ? "This Studio cannot read your copy. Update Studio before you discard it."
        : null;
  return (
    <Unsaved
      what="video"
      savedAt={draft.savedAt}
      {...{ changed, problem, onChoose }}
      discard={() => deleteVideoDraft(detail.video.id)}
    />
  );
}

const videoServer = (id: string): SaveServer<ProjectTexts, ProjectHashes> => ({
  save: async (saved, texts) => ({ hash: await saveVideo(id, changesOf(saved, texts)) }),
  putCopy: (saved, texts) => putVideoDraft(id, changesOf(saved, texts)),
  deleteCopy: () => deleteVideoDraft(id),
  explain,
});

/**
 * One or both files changed since they were opened, so nothing was saved. Asks about one file at a
 * time, and only about the ones that changed.
 */
function VideoConflict({ id, doc, saver }: { id: string; doc: ProjectDocument; saver: ProjectSaver }) {
  const files = useQuery({
    queryKey: ["video-files", id],
    queryFn: () => getVideo(id),
    gcTime: 0,
    retry: false,
  });
  const { texts } = useSyncExternalStore(doc.subscribe, doc.getState);
  const { saved } = useSyncExternalStore(saver.subscribe, saver.getState);
  /** Whether the user's own version of a file was chosen, so the save goes on in the end. */
  const [keep, setKeep] = useState(false);
  const { data } = files;
  const disk = data && savedOf(data);
  const [which, ...more] = disk ? changedFiles(saved, disk) : [];
  useEffect(() => {
    // Somebody put the file back, so there is nothing to choose.
    if (disk && !which) saver.dismiss();
  }, [disk, which, saver]);

  if (files.error) return <ErrorNotice error={asApiError(files.error)} onDismiss={() => saver.dismiss()} />;
  if (!data || !disk || !which) return null;

  const decide = (mine: boolean) => {
    if (!mine) doc.replace({ [which]: disk.text[which] });
    saver.accept(withFile(saved, disk, which), more.length === 0);
    if (more.length) return setKeep(keep || mine);
    if (!mine && !keep) return;
    saver.edit(doc.getState().texts);
    saver.save();
  };
  return (
    <VersionsDialog
      key={which}
      what={which}
      disk={disk.text[which]}
      mine={texts[which] ?? ""}
      reloadLabel="Use the version on disk"
      onCancel={() => saver.dismiss()}
      reloadProblem={
        data[which]?.issues.length
          ? "The version on disk has a mistake, so Studio cannot open it."
          : undefined
      }
      onReload={() => decide(false)}
      onOverwrite={() => decide(true)}
    />
  );
}

/** How the editor starts: from the files, or from restored work that is not saved yet. */
function VideoEditor({ detail, restored }: { detail: VideoDetail; restored: VideoDraft | null }) {
  const readOnly = useReadOnly();
  const { video } = detail;
  const [params, setParams] = useSearchParams();
  // The files that this page works on. If the project names others later, the video must be opened again.
  const [{ names, opened }] = useState(() => ({
    names: { scene: detail.scene.file, song: detail.song?.file ?? null },
    opened: savedOf(detail),
  }));
  const [doc] = useState(() => {
    const { scene, song } = opened.text;
    const texts = { scene: restored?.scene?.text ?? scene, song: restored?.song?.text ?? song };
    return new ProjectDocument({ texts, names, files: detail.files });
  });
  const [saver] = useState(() => {
    const { texts } = doc.getState();
    return new Saver(videoServer(video.id), opened, { text: texts, copied: restored && texts }, sameTexts);
  });
  const state = useSyncExternalStore(doc.subscribe, doc.getState);
  const { texts, scene, score, songIssues, tried, canUndo, canRedo, newTempo } = state;
  const saving = useSyncExternalStore(saver.subscribe, saver.getState);
  const { saved, away, conflict, error } = saving;
  const dirty = !saver.isSaved(texts);
  const settleRef = useRef<Settle | null>(null);

  const shown: Which = params.get("show") === "song" && texts.song !== null ? "song" : "scene";
  const show = useCallback(
    (which: Which) => setParams(which === "song" ? { show: "song" } : {}, { replace: true }),
    [setParams],
  );
  /** A change that comes back is shown, also when it is on the other side. */
  const step = (which: Which[]) => {
    if (which.length && !which.includes(shown)) show(which[0]!);
  };
  const undo = () => step(doc.undo());
  const redo = () => step(doc.redo());
  const latest = useCallback(() => doc.getState().texts, [doc]);
  useEditing({ text: texts, latest, saver, settleRef, readOnly, undo, redo });
  const [exporting, setExporting] = useState<Which | "deck" | null>(null);
  const [wish, setWish] = useState<ExportWish | null>(null);
  /** What was just typed for the song may still be on its way. */
  const afterTyping = (open: () => void) => (settleRef.current ? settleRef.current(open) : open());

  // US-90: files that were added here, and files of objects that Undo can bring back. The server only
  // tells about the ones that are saved, or kept in a recovery copy.
  const [known, setKnown] = useState(detail.files);
  const files = useMemo(() => {
    const isOld = ({ src, type }: VideoFile) =>
      !detail.files.some((file) => file.src === src && file.type === type);
    return [...detail.files, ...known.filter(isOld)];
  }, [detail.files, known]);
  if (files.length > known.length) setKnown(files);
  const addFile = (file: VideoFile) => {
    const next = [...known.filter(({ src, type }) => src !== file.src || type !== file.type), file];
    setKnown(next);
    // The object that uses it follows at once.
    doc.setFiles([...files.filter(({ src, type }) => src !== file.src || type !== file.type), file]);
  };

  useEffect(() => {
    doc.setFiles(files);
    if (detail.scene.file !== names.scene || (detail.song?.file ?? null) !== names.song) return;
    // A file with a mistake was fixed, or changed, in another program. It could not be edited here.
    const disk = savedOf(detail);
    const { saved } = saver.getState();
    for (const which of changedFiles(saved, disk)) {
      const { texts, scene, score } = doc.getState();
      const broken = which === "scene" ? !scene.scene : !score;
      if (!broken || texts[which] !== saved.text[which]) continue;
      const next: SavedProject = withFile(saver.getState().saved, disk, which);
      doc.reload({ [which]: disk.text[which] });
      saver.accept(next);
    }
  }, [doc, saver, names, detail, files]);

  const other = detail.scene.file !== names.scene || (detail.song?.file ?? null) !== names.song;
  const wrong = { scene: scene.issues.length > 0, song: songIssues.length > 0 };
  // A mistake leaves the last good picture on the screen.
  const [good, setGood] = useState(scene.scene);
  if (scene.scene && scene.scene !== good) setGood(scene.scene);
  const sound = useVideoSound({
    ...{ id: video.id, song: texts.song, score, files, scene: good },
    whole: shown === "song",
  });
  const objects = useObjects(doc, texts.scene, scene.scene !== null);
  const canPlace = shown === "scene" && scene.scene !== null;
  const { selected, select, movesWhole, explain, remove, problem } = objects;
  const { scope, setScope, tool, reportOutside, dragsKeys } = objects;
  const { player, timing } = sound;
  const timeNow = useCallback(() => player.position, [player]);
  const beats = useMemo(() => timing?.beats.map(({ time }) => time) ?? [], [timing]);
  // What the scene can follow. A part without notes, such as a recording, still has a loudness.
  const track = useMemo(() => {
    const { track } = knownOf("", files, texts.song === null ? undefined : score);
    const played = new Set(player.sound?.notes.map(({ part }) => part));
    return track && { ...track, notes: track.notes.filter((part) => !timing || played.has(part)) };
  }, [files, texts.song, score, player, timing]);
  const links = useMemo(() => linksOf(doc, video.otherScenes), [doc, video.otherScenes]);
  const chosen = scene.scene?.nodes.find(({ id }) => id === selected);
  const clips = files.find(({ src, type }) => type === "character" && src === chosen?.src)?.clips ?? [];
  const animated = problem && "animated" in problem ? problem.animated : null;
  const seconds = scene.scene?.duration ?? score?.duration;
  return (
    <Shell
      crumb={video.title}
      dirty={dirty}
      actions={
        <EditingActions
          {...{ state: saving, dirty, readOnly, canUndo, canRedo }}
          onUndo={undo}
          onRedo={redo}
          onSave={() => saver.save()}
        >
          {shown === "song" && score ? (
            <button type="button" onClick={() => settleRef.current?.(() => setExporting("song"))}>
              Export song
            </button>
          ) : null}
          <button
            type="button"
            onClick={() =>
              afterTyping(() => {
                setWish(null);
                setExporting("scene");
              })
            }
          >
            Export videos
          </button>
          <button type="button" onClick={() => afterTyping(() => setExporting("deck"))}>
            Send to a deck
          </button>
        </EditingActions>
      }
    >
      <h1>{video.title}</h1>
      <p className="muted">
        {seconds ? `${clock(seconds)} · ` : ""}
        {video.path}/{names[shown]}
      </p>
      {error ? <ErrorNotice error={error} onDismiss={() => saver.dismiss()} /> : null}
      {exporting === "scene" ? (
        <ExportVideos
          id={video.id}
          source={{ ...saver.exportSource(texts, (hash) => hash), hash: saved.hash, dirty, away }}
          isSilent={texts.song !== null && scene.scene !== null && !filesOf(texts.scene).some(isTiming)}
          onSound={() => doc.setInScene(["timing"], TIMING)}
          wish={wish}
          onSend={() => setExporting("deck")}
          onClose={() => setExporting(null)}
        />
      ) : null}
      {exporting === "deck" ? (
        <SendToDeck
          id={video.id}
          dirty={dirty}
          onExport={(wish) => {
            setWish(wish);
            setExporting("scene");
          }}
          onClose={() => setExporting(null)}
        />
      ) : null}
      {conflict ? <VideoConflict id={video.id} doc={doc} saver={saver} /> : null}
      {other ? (
        <p className="field-error" role="alert">
          The project now names other files. Save your work, then open this video again.
        </p>
      ) : null}
      {video.issues.length ? (
        <section className="song-broken" data-testid="project-problems">
          <h2>The project has a problem</h2>
          <IssueList issues={video.issues} />
        </section>
      ) : null}
      {video.otherScenes.length ? (
        <p className="muted" data-testid="other-scenes">
          This is the first scene of the project. {video.otherScenes.length}{" "}
          {video.otherScenes.length === 1 ? "other scene is" : "other scenes are"} not shown.
        </p>
      ) : null}
      <div className="video-bench" data-show={shown}>
        <div className="video-stage">
          {good ? (
            <ScenePreview
              {...{ id: video.id, scene: good, files }}
              timing={sound.timing}
              player={sound.player}
              isOld={!scene.scene}
              placing={
                canPlace
                  ? {
                      ...{ doc, selected, select, readOnly, movesWhole, explain, remove },
                      ...{ scope, setScope, tool, reportOutside, dragsKeys, timeNow },
                    }
                  : null
              }
              outside={objects.outside}
              fit={objects.fit}
            />
          ) : null}
          {canPlace && problem ? (
            <p className="scene-problem" role="status" data-testid="placing-problem">
              {animated && scene.scene ? (
                <Movement {...{ doc, objects }} scene={scene.scene} id={animated} />
              ) : "text" in problem ? (
                problem.text
              ) : null}{" "}
              <button type="button" onClick={() => explain(null)}>
                Hide this message
              </button>
            </p>
          ) : null}
          {good || score ? (
            <Transport
              {...{ player: sound.player, problem: sound.problem }}
              {...{ beatsPerBar: sound.beatsPerBar, unit: sound.unit }}
            />
          ) : null}
          {newTempo && !readOnly ? <TempoOffer {...{ doc, ...newTempo }} /> : null}
          {shown === "scene" && scene.scene && chosen ? (
            <Keyframes
              key={chosen.id}
              {...{ doc, player, beats, readOnly }}
              scene={scene.scene}
              id={chosen.id}
              beatsPerBar={sound.beatsPerBar}
            />
          ) : null}
          {texts.song === null ? null : (
            <div className="mode-tabs" role="group" aria-label="What to work on">
              {(["scene", "song"] as const).map((which) => (
                <button key={which} type="button" aria-pressed={shown === which} onClick={() => show(which)}>
                  {which === "scene" ? "Scene" : "Song"}
                  {wrong[which] ? <span className="tag danger">Mistake</span> : null}
                </button>
              ))}
            </div>
          )}
        </div>
        {shown === "scene" ? (
          scene.scene ? (
            <ScenePanel
              {...{ doc, readOnly, files, objects }}
              video={video.id}
              text={texts.scene}
              scene={scene.scene}
              hasSong={texts.song !== null}
              movement={
                selected === null ? null : (
                  <Movement {...{ doc, objects }} scene={scene.scene} id={selected} />
                )
              }
              animations={
                chosen && !readOnly ? (
                  <Animations
                    key={`animations of ${chosen.id}`}
                    {...{ doc, objects, track, clips, timeNow }}
                    scene={scene.scene}
                    id={chosen.id}
                  />
                ) : null
              }
              onFile={addFile}
            />
          ) : texts.scene === saved.text.scene && detail.scene.issues.length ? (
            <Mistakes what="scene" issues={scene.issues} text={texts.scene} />
          ) : (
            <section className="song-broken" data-testid="scene-misfit">
              <h2>The scene does not fit the song any more</h2>
              <p className="muted">
                It follows something that you changed in the song. Undo that change, or change the scene file.
              </p>
              <IssueList issues={scene.issues} lines={texts.scene.split(/\r?\n/)} />
            </section>
          )
        ) : score ? (
          <SongTools
            {...{ id: video.id, doc: doc.song, text: texts.song!, score, tried, readOnly, settleRef, sound }}
            exporting={
              exporting === "song"
                ? { ...saver.exportSource(texts, (hash) => hash.song!), hash: saved.hash.song!, dirty, away }
                : null
            }
            onExported={() => setExporting(null)}
            links={links}
          />
        ) : (
          <Mistakes what="song" issues={songIssues} text={texts.song!} />
        )}
      </div>
    </Shell>
  );
}
