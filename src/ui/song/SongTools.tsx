import { type RefObject, useEffect, useState } from "react";
import { MODES, type Score } from "@flipbook-md/score/browser";
import { blocksPast, guessEnd } from "./blocks";
import type { SongEdits, SongState } from "./document";
import type { SongPath, SongValue } from "./edit";
import type { Settle } from "./editing";
import { ExportDialog, type ExportSource } from "./ExportDialog";
import { NumberField } from "./fields";
import { Mixer } from "./Mixer";
import { followNames } from "./mix";
import { PartEditor } from "./PartEditor";
import { noteName } from "./pitch";
import { SoundEditor } from "./SoundEditor";
import { Timeline } from "./Timeline";
import { Transport, useSongPlayer } from "./Transport";
import { clock } from "../screens/SongList";

/** From A0 to C6: lower or higher scales leave no room for the parts. */
const ROOTS = Array.from({ length: 64 }, (_, i) => i + 21);
const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

/** Everything that plays and changes a song, for its own page and for the page of a video. */
export function SongTools({
  id,
  doc,
  text,
  score,
  tried,
  readOnly,
  settleRef,
  exporting,
  onExported,
}: {
  id: string;
  doc: SongEdits;
  text: string;
  score: Score;
  tried: SongState["tried"];
  readOnly: boolean;
  /** Set while these tools are on the page. */
  settleRef: RefObject<Settle | null>;
  /** Opens the export window. */
  exporting: ExportSource | null;
  /** The export window was closed. */
  onExported: () => void;
}) {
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
    settleRef.current = (then) => client.whenAnswered(then);
    return () => {
      settleRef.current = null;
    };
  }, [settleRef, client]);

  const [selected, setSelected] = useState<string | null>(null);
  const index = Math.max(
    0,
    score.parts.findIndex((part) => part.id === selected),
  );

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
    <>
      {exporting ? (
        <ExportDialog
          id={id}
          parts={score.parts}
          solo={solo.ids}
          source={exporting}
          player={player}
          onClose={onExported}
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
    </>
  );
}
