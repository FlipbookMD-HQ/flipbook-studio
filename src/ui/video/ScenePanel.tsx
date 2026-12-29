import { useRef, useState } from "react";
import type { Scene } from "@flipbook-md/motion/browser";
import type { VideoFile } from "../../shared/api";
import { NumberField } from "../song/fields";
import { IssueList } from "../song/Mistakes";
import { valueAt } from "../song/edit";
import type { ProjectDocument } from "./document";

const KINDS: Record<Scene["nodes"][number]["type"], string> = {
  character: "Character",
  image: "Picture",
  text: "Text",
  shape: "Shape",
  light: "Light",
  group: "Group",
};

/** What a scene is made of, and the settings that count for all of it. */
export function ScenePanel({
  doc,
  text,
  scene,
  files,
  hasSong,
  readOnly,
}: {
  doc: ProjectDocument;
  text: string;
  scene: Scene;
  files: readonly VideoFile[];
  hasSong: boolean;
  readOnly: boolean;
}) {
  const problems = files.flatMap(({ problem }) => problem ?? []);
  const follows = valueAt(text, ["duration"]) === "track";
  const [refused, setRefused] = useState<string | null>(null);
  // Every time the colour window opens is one step for Undo.
  const picks = useRef(0);
  return (
    <>
      {problems.length ? (
        <section className="song-broken" data-testid="scene-files">
          <h2>Files that cannot be used</h2>
          <p className="muted">The scene is shown without them until they are fixed.</p>
          <IssueList issues={problems} />
        </section>
      ) : null}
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
        <label className="field">
          <span>Background</span>
          <input
            type="color"
            value={scene.background}
            onClick={() => picks.current++}
            onChange={(event) =>
              setRefused(doc.setInScene(["background"], event.target.value, `background ${picks.current}`))
            }
          />
        </label>
        {refused ? (
          <p className="field-error" role="alert">
            {refused}
          </p>
        ) : null}
      </fieldset>
      <h2 className="section-heading">In this scene</h2>
      <ul className="scene-objects" data-testid="scene-objects">
        {scene.nodes.map((node) => (
          <li key={node.id}>
            <strong>{node.id}</strong> <span className="muted">{KINDS[node.type]}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
