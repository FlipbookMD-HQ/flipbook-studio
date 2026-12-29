import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createStage,
  type Format,
  type Issue,
  type Scene,
  type Stage,
  type TimingMap,
} from "@flipbook-md/motion/browser";
import type { VideoFile } from "../../shared/api";
import { videoFileUrl } from "../api";
import { IssueList } from "../song/Mistakes";
import type { Player } from "../song/player";
import { frameTime, SlowWatch } from "./frames";

const FORMATS: { format: Format; label: string; name: string }[] = [
  { format: "9x16", label: "9:16", name: "Vertical" },
  { format: "16x9", label: "16:9", name: "Horizontal" },
];
/** The browser usually gives a lost graphics card back within this time. */
const RECOVER_MS = 3000;

/** The stages that show a picture, and the moment that each one shows. */
type Shown = Map<Format, { stage: Stage; canvas: HTMLCanvasElement; time: number }>;
type Found = Partial<Record<Format, { problems: Issue[]; failed: string | null }>>;

/** US-89: the scene in both formats. It follows the player, also while the scene or the song changes. */
export function ScenePreview({
  id,
  scene,
  timing,
  files,
  player,
  isOld,
}: {
  id: string;
  /** The last scene without a mistake. */
  scene: Scene;
  timing: TimingMap | null;
  files: readonly VideoFile[];
  player: Player;
  /** Whether the scene has a mistake now, so that an earlier one is shown. */
  isOld: boolean;
}) {
  const [show, setShow] = useState<Format | "both">("both");
  const [slow, setSlow] = useState(false);
  /** Rises to make both pictures again from the start. */
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<Found>({});
  const shown = useRef<Shown>(new Map());
  const visible = FORMATS.filter(({ format }) => show === "both" || show === format);

  const versions = useMemo(() => new Map(files.map(({ src, version }) => [src, version])), [files]);
  const report = useCallback(
    (format: Format, problems: Issue[], failed: string | null) =>
      setFound((before) => ({ ...before, [format]: { problems, failed } })),
    [],
  );
  const restart = useCallback(() => {
    setFound({});
    setAttempt((count) => count + 1);
  }, []);

  useEffect(() => {
    const watch = new SlowWatch();
    let handle = 0;
    const look = (now: number) => {
      handle = requestAnimationFrame(look);
      const time = frameTime(scene, player.position);
      let isDrawn = false;
      for (const picture of shown.current.values()) {
        if (picture.time === time) continue;
        picture.stage.draw(time);
        picture.time = time;
        picture.canvas.dataset.time = time.toFixed(3);
        isDrawn = true;
      }
      // After the last picture of the scene, there is nothing left to draw.
      const isMoving = player.state === "playing" && player.position < scene.duration;
      if (!isMoving || document.hidden || !shown.current.size) watch.reset();
      else if (watch.look(now, isDrawn, scene.fps)) setSlow(true);
    };
    handle = requestAnimationFrame(look);
    return () => cancelAnimationFrame(handle);
  }, [scene, player]);

  const choose = (next: Format | "both") => {
    setShow(next);
    setSlow(false);
  };
  const failed = visible.map(({ format }) => found[format]?.failed).find(Boolean);
  // Both formats use the same files.
  const problems = new Map(
    visible.flatMap(({ format }) => (found[format]?.problems ?? []).map((issue) => [issue.message, issue])),
  );
  return (
    <section className="scene-preview" aria-label="Preview">
      <div className="scene-preview-bar" role="group" aria-label="Format">
        {[{ format: "both" as const, label: "Both", name: "Both formats" }, ...FORMATS].map(
          ({ format, label, name }) => (
            <button
              key={format}
              type="button"
              aria-label={name}
              aria-pressed={show === format}
              onClick={() => choose(format)}
            >
              {label}
            </button>
          ),
        )}
      </div>
      {failed ? (
        <p className="field-error" role="alert">
          {failed} You can still edit, save and play the song.{" "}
          <button type="button" onClick={restart}>
            Try again
          </button>
        </p>
      ) : null}
      <div className="scene-pictures" data-show={show}>
        {failed
          ? null
          : visible.map(({ format, name }) => (
              <Picture
                key={`${format} ${attempt}`}
                {...{ id, format, name, scene, timing, versions, player, shown, report }}
                onLost={restart}
              />
            ))}
      </div>
      {isOld ? (
        <p className="muted" role="status">
          This is the scene as it was before the mistake.
        </p>
      ) : null}
      {problems.size ? (
        <div className="song-broken" data-testid="preview-files">
          <h2>Files that cannot be shown</h2>
          <p className="muted">The rest of the scene is shown without them.</p>
          <IssueList issues={[...problems.values()]} />
          <button type="button" onClick={restart}>
            Try again
          </button>
        </div>
      ) : null}
      {slow ? (
        <p className="scene-slow" role="status" data-testid="preview-slow">
          This computer cannot draw every picture, so the preview leaves some out. The exported videos have
          every one.{" "}
          {show === "both"
            ? FORMATS.map(({ format, label }) => (
                <button key={format} type="button" onClick={() => choose(format)}>
                  Show only {label}
                </button>
              ))
            : null}{" "}
          <button type="button" onClick={() => setSlow(false)}>
            Hide this message
          </button>
        </p>
      ) : null}
    </section>
  );
}

/** One format, drawn by Motion. A canvas cannot be used again, so each stage gets its own. */
function Picture({
  id,
  format,
  name,
  scene,
  timing,
  versions,
  player,
  shown,
  report,
  onLost,
}: {
  id: string;
  format: Format;
  name: string;
  scene: Scene;
  timing: TimingMap | null;
  /** Changes with a file, so that the browser loads it again. */
  versions: ReadonlyMap<string, string>;
  player: Player;
  shown: { readonly current: Shown };
  report: (format: Format, problems: Issue[], failed: string | null) => void;
  onLost: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const newest = useRef(versions);
  const [made, setMade] = useState<{ stage: Stage; canvas: HTMLCanvasElement } | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let isGone = false;
    let stage: Stage | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement("canvas");
    const pictures = shown.current;
    canvas.addEventListener("webglcontextlost", () => {
      if (!isGone) timer = setTimeout(onLost, RECOVER_MS);
    });
    canvas.addEventListener("webglcontextrestored", () => clearTimeout(timer));
    void (async () => {
      try {
        const fileUrl = (src: string) => videoFileUrl(id, src, newest.current.get(src));
        const next = await createStage(canvas, { format, fileUrl });
        if (isGone) return next.dispose();
        stage = next;
        setMade({ stage, canvas });
      } catch (error) {
        if (isGone) return;
        // Motion explains a browser without WebGL 2.
        const [issue] = (error as { issues?: Issue[] }).issues ?? [];
        const text = issue ? `${issue.message} ${issue.hint}` : "The preview could not be loaded.";
        report(format, [], text);
      }
    })();
    return () => {
      isGone = true;
      clearTimeout(timer);
      pictures.delete(format);
      stage?.dispose();
    };
  }, [id, format, shown, report, onLost]);

  useEffect(() => {
    if (!made) return;
    let isOld = false;
    const { stage, canvas } = made;
    newest.current = versions;
    stage.draw(frameTime(scene, player.position));
    void stage.load(scene, timing).then(({ problems }) => {
      if (isOld) return;
      if (!shown.current.has(format)) {
        // It is prepared, so it can be shown without a delay. The next look draws the right moment.
        place.current?.replaceChildren(canvas);
        shown.current.set(format, { stage, canvas, time: -1 });
        setReady(true);
      }
      report(format, problems, null);
    });
    return () => {
      isOld = true;
    };
  }, [made, scene, timing, versions, format, player, shown, report]);

  return (
    <figure data-format={format} data-ready={ready || undefined}>
      <div ref={place} role="img" aria-label={`${name} video`} />
      {ready ? null : <figcaption className="muted">Loading the scene…</figcaption>}
    </figure>
  );
}
