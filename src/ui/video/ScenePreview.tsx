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
import { CameraTool } from "./CameraTool";
import type { ProjectDocument } from "./document";
import { frameTime, SlowWatch } from "./frames";
import { type Handles, handlesOf } from "./handles";
import { moveBy, positionsOf, setField } from "./nodes";
import { shownIn } from "./ObjectList";
import { nodeOf, tidy } from "./placement";
import { type Placing, PlacingHandles, usePlacing } from "./ScenePlacing";

const FORMATS: { format: Format; label: string; name: string }[] = [
  { format: "9x16", label: "9:16", name: "Vertical" },
  { format: "16x9", label: "16:9", name: "Horizontal" },
];
/** The browser usually gives a lost graphics card back within this time. */
const RECOVER_MS = 3000;

/** The stages that show a picture, and the moment that each one shows. */
type Shown = Map<Format, { stage: Stage; canvas: HTMLCanvasElement; time: number }>;
/** `name` is the step for Undo that added it. */
export interface Fit {
  id: string;
  name: string;
  done: () => void;
}
type Found = Partial<Record<Format, { problems: Issue[]; failed: string | null }>>;

/** US-89: the scene in both formats. It follows the player, also while the scene or the song changes. */
export function ScenePreview({
  id,
  scene,
  timing,
  files,
  player,
  isOld,
  placing,
  outside,
  fit,
}: {
  id: string;
  /** The last scene without a mistake. */
  scene: Scene;
  timing: TimingMap | null;
  files: readonly VideoFile[];
  player: Player;
  /** Whether the scene has a mistake now, so that an earlier one is shown. */
  isOld: boolean;
  /** US-90: how to change the scene in the picture. Null while it cannot be changed. */
  placing: Placing | null;
  /** US-91: what is not seen in a format at this moment. */
  outside: Partial<Record<Format, readonly string[]>>;
  /** A character that was just added. Nobody knows how large it is before it is seen. */
  fit: Fit | null;
}) {
  const [wanted, setShow] = useState<Format | "both">("both");
  const [slow, setSlow] = useState(false);
  /** Rises to make both pictures again from the start. */
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<Found>({});
  const shown = useRef<Shown>(new Map());
  // A format that is changed is always in view.
  const scope = placing?.scope ?? "both";
  const show = wanted === "both" || scope === "both" ? wanted : scope;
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
    // Who looks at one format changes only that one. The other would change without being seen.
    if (placing && !placing.readOnly && next !== scope) placing.setScope(next);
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
                {...{ id, format, name, scene, timing, versions, player, shown, report, placing }}
                fit={format === visible[0]!.format ? fit : null}
                onLost={restart}
              />
            ))}
      </div>
      {placing
        ? visible.map(({ format, label }) =>
            outside[format]?.length ? (
              <p key={format} className="scene-outside muted" data-testid={`outside-${format}`}>
                Outside the picture in {label}: {outside[format].join(", ")}. Some scenes do this on purpose.
              </p>
            ) : null,
          )
        : null}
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
  placing,
  fit,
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
  placing: Placing | null;
  fit: Fit | null;
}) {
  const place = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLElement>(null);
  /** Rises when the picture may show something else at the same moment. */
  const loads = useRef(0);
  const fits = useRef<{ fit: Fit | null; count: number }>({ fit: null, count: 0 });
  const [handles, setHandles] = useState<{ id: string; at: Handles; height: number } | null>(null);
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
    const loading = stage.load(scene, timing);
    // A change of values is already drawn.
    loads.current++;
    void loading.then(({ problems }) => {
      loads.current++;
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

  const stage = ready && made ? made.stage : null;
  const control = usePlacing({ format, scene, stage, area, placing });
  const selected = placing?.selected ?? null;
  const node = selected === null ? undefined : scene.nodes.find((node) => node.id === selected);
  const doc = placing?.doc;
  useEffect(() => {
    if (!stage || !node) return;
    let handle = 0;
    let seen = "";
    // The object also moves by itself, with its animations and the ones of its groups.
    const look = () => {
      handle = requestAnimationFrame(look);
      const now = `${shown.current.get(format)?.time} ${loads.current}`;
      if (now === seen) return;
      seen = now;
      const at = handlesOf(stage, node, format);
      if (fit?.id === node.id && doc && at?.corners) {
        // Something near looks larger than its scale says, so it takes a few steps.
        if (fits.current.fit !== fit) fits.current = { fit, count: 0 };
        if (++fits.current.count > MOST_FITS || !fitInPicture(doc, stage, fit, at)) fit.done();
      }
      const height = area.current?.clientHeight ?? 0;
      setHandles((before) => {
        const next = at && { id: node.id, at, height };
        return JSON.stringify(before) === JSON.stringify(next) ? before : next;
      });
    };
    look();
    return () => cancelAnimationFrame(handle);
  }, [stage, node, format, shown, fit, doc]);

  const reportOutside = placing?.reportOutside;
  useEffect(() => {
    if (!stage || !reportOutside) return;
    let seen = "";
    // It is only a hint, so it does not have to follow every picture.
    const timer = setInterval(() => {
      const now = `${shown.current.get(format)?.time} ${loads.current}`;
      if (now === seen) return;
      seen = now;
      const isShown = (node: Scene["nodes"][number] | undefined): boolean =>
        !node ||
        (shownIn(scene, node).includes(format) && isShown(scene.nodes.find(({ id }) => id === node.parent)));
      reportOutside(
        format,
        scene.nodes
          .filter((node) => node.type !== "light" && node.type !== "group" && isShown(node))
          .filter(({ id }) => stage.boundsOf(id)?.outside)
          .map(({ id }) => id),
      );
    }, 300);
    return () => clearInterval(timer);
  }, [stage, scene, format, shown, reportOutside]);
  const isOnlyHere = placing?.scope === format;
  const isElsewhere = placing !== null && placing.scope !== "both" && !isOnlyHere;

  return (
    <figure
      ref={area}
      data-format={format}
      data-ready={ready || undefined}
      data-placing={placing ? "" : undefined}
      onPointerDown={control.press}
      onPointerMove={control.move}
      onPointerUp={control.end}
      onPointerCancel={control.end}
    >
      <div ref={place} role="img" aria-label={`${name} video`} />
      {placing && node && handles?.id === node.id ? (
        <PlacingHandles
          {...{ node, scene, format, control }}
          where={name.toLowerCase()}
          handles={handles.at}
          height={handles.height}
          readOnly={placing.readOnly || isElsewhere || (isOnlyHere && placing.tool !== null)}
          isOnlyHere={isOnlyHere}
        />
      ) : null}
      {placing?.tool && isOnlyHere && !placing.readOnly ? (
        <CameraTool {...{ scene, format }} doc={placing.doc} tool={placing.tool} explain={placing.explain} />
      ) : null}
      {ready ? null : <figcaption className="muted">Loading the scene…</figcaption>}
    </figure>
  );
}

const MOST_FITS = 8;
/**
 * Gives a new character a size and a place where all of it is seen, as part of the step that added it.
 * Returns whether it changed something.
 */
function fitInPicture(doc: ProjectDocument, stage: Stage, { id, name }: Fit, at: Handles): boolean {
  const [left, top] = at.corners![0]!;
  const [right, bottom] = at.corners![2]!;
  const factor = Math.min(0.6 / (bottom - top), 0.7 / (right - left));
  if (!Number.isFinite(factor) || factor <= 0) return false;
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  if (Math.abs(factor - 1) < 0.03 && Math.hypot(x - 0.5, y - 0.5) < 0.02) return false;
  // The point that it turns around is often between the feet, not in the middle.
  const away = (middle: number, origin: number) => 0.5 - (middle - origin) * factor;
  const to = stage.drag(id, [away(x, at.origin[0]), away(y, at.origin[1])]);
  const refused = doc.editScene((text, scene) => {
    const scale = Math.max(0.001, tidy((nodeOf(scene, id).scale ?? 1) * factor));
    const distance = to.map((value, i) => value - at.position[i]!);
    return moveBy(setField(text, id, "scale", scale), id, positionsOf(scene, id), distance);
  }, name);
  return refused === null;
}
