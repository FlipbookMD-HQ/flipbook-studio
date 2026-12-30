import { type ReactNode, useRef, useState } from "react";
import type { Scene } from "@flipbook-md/motion/browser";
import type { VideoFile } from "../../shared/api";
import type { VideoFileKind } from "../../shared/video";
import { NumberField } from "../song/fields";
import { IssueList } from "../song/Mistakes";
import { valueAt } from "../song/edit";
import { acceptOf, storeFile } from "./add-file";
import { CameraPanel } from "./CameraTool";
import type { ProjectDocument } from "./document";
import { ColorField, NodeSettings } from "./NodeSettings";
import {
  addCharacter,
  addImage,
  addToScene,
  clearField,
  copyNode,
  groupNode,
  type Kind,
  listNodes,
  reorderNode,
  setField,
  setVisible,
  setVisibleIn,
  siblingsOf,
} from "./nodes";
import { FORMAT_NAMES, ObjectList, RemoveGroup } from "./ObjectList";
import type { Objects } from "./objects";

const ADD: {
  title: string;
  kinds: readonly (readonly [Kind, string])[];
  file: readonly [VideoFileKind, string];
}[] = [
  {
    title: "Flat",
    kinds: [
      ["text", "Text"],
      ["rectangle", "Rectangle"],
      ["circle", "Circle"],
      ["group", "Group"],
    ],
    file: ["image", "Picture…"],
  },
  {
    title: "3D",
    kinds: [
      ["box", "Box"],
      ["ball", "Ball"],
      ["light", "Light"],
      ["group-3d", "Group"],
    ],
    file: ["character", "Character…"],
  },
];
let added = 0;

/** What a scene is made of, and the settings that count for all of it. */
export function ScenePanel({
  doc,
  video,
  text,
  scene,
  files,
  hasSong,
  readOnly,
  objects,
  movement,
  animations,
  onFile,
}: {
  doc: ProjectDocument;
  video: string;
  text: string;
  scene: Scene;
  files: readonly VideoFile[];
  hasSong: boolean;
  readOnly: boolean;
  objects: Objects;
  /** What can be done with an object that an animation moves. */
  movement: ReactNode;
  /** What moves the selected object. */
  animations: ReactNode;
  /** A file was stored. It must be known before the scene can use it. */
  onFile: (file: VideoFile) => void;
}) {
  const { nodes, selected, select, remove, fitNext, scope, setScope } = objects;
  const used = files.filter(({ src, type }) => type === "timing" || nodes.some((node) => node.src === src));
  const problems = used.flatMap(({ problem }) => problem ?? []);
  const follows = valueAt(text, ["duration"]) === "track";
  const [refused, setRefused] = useState<string | null>(null);
  const [storing, setStoring] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** What the chosen file is for: a new object, or one that gets another file. */
  const wanted = useRef<{ kind: VideoFileKind; id: string | null }>({ kind: "image", id: null });

  /** Does a change that gives an object to select. */
  const make = (change: (text: string, scene: Scene) => { text: string; id: string }, step?: string) => {
    let id = "";
    const problem = doc.editScene((text, scene) => {
      const made = change(text, scene);
      ({ id } = made);
      return made.text;
    }, step);
    setRefused(problem);
    if (!problem) select(id);
    return problem ? null : id;
  };
  const change = (edit: (text: string) => string) => setRefused(doc.editScene(edit));

  function choose(kind: VideoFileKind, id: string | null) {
    wanted.current = { kind, id };
    const input = picker.current!;
    input.accept = acceptOf(kind);
    input.value = "";
    input.click();
  }
  async function use(chosen: File) {
    const { kind, id } = wanted.current;
    setRefused(null);
    setStoring(chosen.name);
    const stored = await storeFile(video, kind, chosen);
    setStoring(null);
    if ("problem" in stored) return setRefused(stored.problem);
    const { file, ratio } = stored;
    onFile(file);
    const { src, clips = [] } = file;
    if (id === null && kind === "image") return void make((text, scene) => addImage(text, scene, src, ratio));
    if (id === null) {
      const step = `add ${++added}`;
      const made = make((text, scene) => addCharacter(text, scene, src, clips), step);
      if (made) fitNext(made, step);
      return;
    }
    change((text) => {
      const idle = listNodes(text).find((node) => node.id === id) as { idle?: string } | undefined;
      // Another character has other movements.
      const isGone = idle?.idle !== undefined && !clips.includes(idle.idle);
      return setField(isGone ? clearField(text, id, "idle") : text, id, "src", src);
    });
  }

  const node = scene.nodes.find(({ id }) => id === selected);
  const listed = nodes.find(({ id }) => id === selected);
  const siblings = listed ? siblingsOf(nodes, listed.id) : [];
  const reorder = (id: string, way: "front" | "back") => change((text) => reorderNode(text, id, way));
  return (
    <div className="scene-panel">
      {readOnly ? null : (
        <div className="scene-add" role="group" aria-label="Add to the scene">
          {ADD.map(({ title, kinds, file: [kind, name] }) => (
            <div
              key={title}
              role="group"
              aria-label={`Add ${title === "Flat" ? "something flat" : "something in 3D"}`}
            >
              <span>{title}</span>
              {kinds.map(([kind, name]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => make((text, scene) => addToScene(text, scene, kind))}
                >
                  {name}
                </button>
              ))}
              <button type="button" disabled={storing !== null} onClick={() => choose(kind, null)}>
                {name}
              </button>
            </div>
          ))}
          <input
            ref={picker}
            type="file"
            hidden
            data-testid="scene-file"
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              if (file) void use(file);
            }}
          />
        </div>
      )}
      {storing ? (
        <p className="muted" role="status">
          Adding {storing}…
        </p>
      ) : null}
      {refused ? (
        <p className="field-error" role="alert">
          {refused}{" "}
          <button type="button" onClick={() => setRefused(null)}>
            Hide
          </button>
        </p>
      ) : null}
      {problems.length ? (
        <section className="song-broken" data-testid="scene-files">
          <h2>Files that cannot be used</h2>
          <p className="muted">The scene is shown without them until they are fixed.</p>
          <IssueList issues={problems} />
        </section>
      ) : null}
      {readOnly ? null : (
        <div className="scene-scope" role="group" aria-label="What a change is for">
          {(["both", "9x16", "16x9"] as const).map((format) => (
            <button
              key={format}
              type="button"
              aria-pressed={scope === format}
              onClick={() => setScope(format)}
            >
              {format === "both" ? "Both formats" : `Only ${FORMAT_NAMES[format]}`}
            </button>
          ))}
        </div>
      )}
      <ObjectList
        {...{ scene, objects, readOnly }}
        onShow={(id, isVisible) =>
          change((text) =>
            scope === "both" ? setVisible(text, id, isVisible) : setVisibleIn(text, id, scope, isVisible),
          )
        }
        onReorder={reorder}
      />
      {listed && !readOnly ? (
        <div className="object-actions" role="group" aria-label={`Change ${listed.id}`}>
          <button
            type="button"
            disabled={siblings.at(-1)?.id === listed.id}
            onClick={() => reorder(listed.id, "front")}
          >
            Forward
          </button>
          <button
            type="button"
            disabled={siblings[0]?.id === listed.id}
            onClick={() => reorder(listed.id, "back")}
          >
            Back
          </button>
          {node ? (
            <>
              <button type="button" onClick={() => make((text, scene) => groupNode(text, scene, listed.id))}>
                Put in a new group
              </button>
              <button type="button" onClick={() => make((text, scene) => copyNode(text, scene, listed.id))}>
                Copy
              </button>
            </>
          ) : null}
          <button type="button" onClick={() => remove(listed.id)}>
            Remove
          </button>
        </div>
      ) : null}
      {node ? (
        <fieldset className="plain" disabled={readOnly}>
          <NodeSettings
            key={node.id}
            {...{ doc, video, scene, node, files, objects, movement }}
            onFile={() => choose(node.type === "image" ? "image" : "character", node.id)}
          />
          {animations}
        </fieldset>
      ) : listed && !readOnly && (listed.type === "image" || listed.type === "character") ? (
        <button type="button" onClick={() => choose(listed.type as VideoFileKind, listed.id)}>
          Choose another file for {listed.id}
        </button>
      ) : null}
      {readOnly ? null : <CameraPanel key={scope} {...{ doc, scene, objects }} />}
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Scene</legend>
        <NumberField
          label="Length"
          unit="seconds"
          value={scene.duration}
          hint={
            follows
              ? "As long as the song. A number here gives the scene its own length."
              : "Up to 300 seconds."
          }
          onChange={(value) => doc.setInScene(["duration"], value)}
        />
        {hasSong && !follows ? (
          <div className="field">
            <span>Follow the song</span>
            <button type="button" onClick={() => setRefused(doc.setInScene(["duration"], "track"))}>
              Make it as long as the song
            </button>
          </div>
        ) : null}
        <ColorField
          label="Background"
          value={scene.background}
          onChange={(value, drag) => setRefused(doc.setInScene(["background"], value, drag))}
        />
      </fieldset>
      <RemoveGroup objects={objects} />
    </div>
  );
}
