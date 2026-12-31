import { useState, useSyncExternalStore } from "react";
import type { Part, Score } from "@flipbook-md/score/browser";
import type { SongEdits } from "./document";
import { type SongValue, valueAt } from "./edit";
import { type Change, ChoiceField, NumberField, TextField } from "./fields";
import { Pattern } from "./Pattern";
import { writeByHand } from "./notes";
import { NoteEditor } from "./NoteEditor";
import { noteName } from "./pitch";
import type { Player } from "./player";
import type { SoundClient } from "./sound-client";

type Fields = Record<string, SongValue>;
type RhythmRule = Part["rhythm"]["rule"];
type MelodyRule = Part["melody"]["rule"];
type Of<T, R> = Extract<T, { rule: R }>;

const RHYTHMS: Record<RhythmRule, { name: string; hint: string; start: Fields; keep: string[] }> = {
  euclidean: {
    name: "Even hits (euclidean)",
    hint: "Spreads the hits over the steps as evenly as it can.",
    start: { pulses: 5, steps: 16 },
    keep: ["step", "gate", "chance"],
  },
  steps: {
    name: "Step by step (steps)",
    hint: "You choose what every step does.",
    start: { pattern: "x..x..x." },
    keep: ["step", "gate", "chance"],
  },
};
const MELODIES: Record<MelodyRule, { name: string; hint: string; start: Fields; keep: string[] }> = {
  markov: {
    name: "Walk (markov)",
    hint: "Chooses each note from the ones just before it. Small moves are the most likely.",
    start: { octaves: 2 },
    keep: ["octave", "octaves"],
  },
  logistic: {
    name: "Chaos (logistic)",
    hint: "Follows a simple equation that repeats itself or never settles.",
    start: { r: 3.9, octaves: 2 },
    keep: ["octave", "octaves"],
  },
  lsystem: {
    name: "Growth (lsystem)",
    hint: "Grows a pattern by replacing letters again and again. Letters play; + goes up and - goes down.",
    start: { axiom: "A", grammar: { A: "A+B", B: "A-" }, octaves: 2 },
    keep: ["octave", "octaves"],
  },
  notes: {
    name: "Written notes (notes)",
    hint: "Plays your notes in order, again and again.",
    start: {},
    keep: [],
  },
};
const names = <T extends string>(rules: Record<T, { name: string }>) =>
  (Object.keys(rules) as T[]).map((rule) => [rule, rules[rule].name] as const);

/** US-81: the rules of one part, and the notes they make. */
export function PartEditor({
  doc,
  score,
  text,
  index,
  tried,
  player,
  client,
  readOnly,
}: {
  doc: SongEdits;
  score: Score;
  text: string;
  index: number;
  /** Every seed that this part had since the song was opened. */
  tried: readonly number[];
  player: Player;
  client: SoundClient;
  readOnly: boolean;
}) {
  const part = score.parts[index]!;
  const at = ["parts", index] as const;
  const set =
    (group: "rhythm" | "melody") =>
    (key: string): Change<SongValue> =>
    (value, drag) =>
      doc.set([...at, group, key], value, drag);

  /** Other rules have other settings. What both have in common stays. */
  function changeRule(
    group: "rhythm" | "melody",
    rule: string,
    { start, keep }: { start: Fields; keep: string[] },
  ) {
    const old = valueAt(text, [...at, group]) as Fields;
    const kept = Object.fromEntries(keep.filter((key) => key in old).map((key) => [key, old[key]!]));
    doc.set([...at, group], { rule, ...start, ...kept });
  }
  function changeMelody(rule: MelodyRule) {
    // Written notes start with the ones that are heard now.
    const heard = player.sound?.notes.filter((note) => note.part === part.id).slice(0, 8) ?? [];
    const pitches = heard.length ? heard.map((note) => note.pitch) : [score.scale.root];
    const start = rule === "notes" ? { notes: pitches.map(noteName) } : MELODIES[rule].start;
    changeRule("melody", rule, { ...MELODIES[rule], start });
  }

  if (part.audio) {
    return (
      <section className="part-editor" aria-labelledby="part-title" data-testid="part-editor">
        <h2 id="part-title">{part.id}</h2>
        <p className="muted">
          This part plays a recording, so it has no notes, rules or sound to edit. Move and cut it on the
          timeline, and set its volume and effects in the mixer.
        </p>
      </section>
    );
  }
  if (part.notes) {
    return (
      <section className="part-editor" aria-labelledby="part-title" data-testid="part-editor">
        <h2 id="part-title">{part.id}</h2>
        {readOnly ? (
          <Pattern player={player} part={part.id} beatsPerBar={score.beatsPerBar} />
        ) : (
          <NoteEditor {...{ doc, score, index, player, client }} />
        )}
      </section>
    );
  }
  return (
    <section className="part-editor" aria-labelledby="part-title" data-testid="part-editor">
      <h2 id="part-title">{part.id}</h2>
      <Pattern player={player} part={part.id} beatsPerBar={score.beatsPerBar} />
      {readOnly ? null : <WriteByHand {...{ doc, text, index, player, client }} part={part.id} />}
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Rhythm</legend>
        <ChoiceField
          label="Rhythm rule"
          value={part.rhythm.rule}
          options={names(RHYTHMS)}
          hint={RHYTHMS[part.rhythm.rule].hint}
          onChange={(rule) => changeRule("rhythm", rule, RHYTHMS[rule])}
        />
        {part.rhythm.rule === "euclidean" ? (
          <Euclidean rhythm={part.rhythm} set={set("rhythm")} />
        ) : (
          <Steps rhythm={part.rhythm} set={set("rhythm")} />
        )}
        <NumberField
          label="Step length"
          unit="beats"
          hint="1 is a beat and 0.25 a quarter of it. You can also type 1/3."
          value={part.rhythm.step}
          onChange={set("rhythm")("step")}
        />
        <NumberField
          label="Note length"
          hint="1 lasts until the next hit. Less is shorter."
          value={part.rhythm.gate}
          slider={{ min: 0.05, max: 1, step: 0.05 }}
          onChange={set("rhythm")("gate")}
        />
        <NumberField
          label="Chance"
          hint="1 plays every hit. Less leaves some out."
          value={part.rhythm.chance}
          slider={{ min: 0, max: 1, step: 0.05 }}
          onChange={set("rhythm")("chance")}
        />
      </fieldset>
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Melody</legend>
        <ChoiceField
          label="Melody rule"
          value={part.melody.rule}
          options={names(MELODIES)}
          hint={MELODIES[part.melody.rule].hint}
          onChange={changeMelody}
        />
        <MelodyControls doc={doc} text={text} index={index} melody={part.melody} set={set("melody")} />
        {part.melody.rule === "notes" ? null : (
          <NumberField
            label="Range"
            unit="octaves"
            value={part.melody.octaves}
            slider={{ min: 1, max: 4 }}
            onChange={set("melody")("octaves")}
          />
        )}
        <NumberField
          label="Octave"
          hint="Moves the part up or down."
          value={part.melody.octave}
          slider={{ min: -4, max: 4 }}
          onChange={set("melody")("octave")}
        />
      </fieldset>
      <Variations doc={doc} score={score} index={index} tried={tried} readOnly={readOnly} />
    </section>
  );
}

/** US-64: turns what the rules play into notes that can be changed one by one. */
function WriteByHand({
  doc,
  text,
  index,
  part,
  player,
  client,
}: {
  doc: SongEdits;
  text: string;
  index: number;
  part: string;
  player: Player;
  client: SoundClient;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  // Right after a change, the notes are still those of the song before it.
  const isReady = client.isNewest(sound, text);
  return (
    <div className="field write-notes">
      <button
        type="button"
        disabled={!isReady}
        onClick={() => {
          const notes = sound!.notes.filter((note) => note.part === part);
          setRefused(doc.edit((text) => writeByHand(text, index, notes)));
        }}
      >
        Edit the notes by hand
      </button>
      {refused ? (
        <small className="field-error" role="alert">
          {refused}
        </small>
      ) : (
        <small className="hint">
          It sounds the same until you change a note. You can go back to the rules.
        </small>
      )}
    </div>
  );
}

type Setter = (key: string) => Change<SongValue>;

function Euclidean({ rhythm, set }: { rhythm: Of<Part["rhythm"], "euclidean">; set: Setter }) {
  const { pulses, steps, rotate } = rhythm;
  return (
    <>
      <NumberField
        label="Hits"
        value={pulses}
        slider={{ min: 0, max: steps }}
        limit={{ max: steps, why: `There are only ${steps} steps. Add steps to have more hits.` }}
        hint={pulses === steps ? "Every step is a hit. Add steps to have more hits." : undefined}
        onChange={set("pulses")}
      />
      <NumberField
        label="Steps"
        value={steps}
        slider={{ min: 1, max: 64 }}
        limit={{ min: pulses, why: `The ${pulses} hits need ${pulses} steps. Lower the hits first.` }}
        onChange={set("steps")}
      />
      <NumberField
        label="Turn"
        unit="steps"
        hint="Moves the hits later. The last ones come around to the start."
        value={rotate}
        slider={{ min: 0, max: Math.max(steps - 1, rotate, 1) }}
        onChange={set("rotate")}
      />
    </>
  );
}

const STEP = { ".": "rest", x: "hit", X: "loud hit" } as const;
const NEXT = { ".": "x", x: "X", X: "." } as const;

function Steps({ rhythm: { pattern }, set }: { rhythm: Of<Part["rhythm"], "steps">; set: Setter }) {
  const steps = [...pattern] as (keyof typeof STEP)[];
  return (
    <>
      <div className="field step-field">
        <span id="step-title">Pattern</span>
        <div className="step-grid" role="group" aria-labelledby="step-title">
          {steps.map((step, i) => (
            <button
              key={i}
              type="button"
              className="step-button"
              data-step={STEP[step]}
              aria-label={`Step ${i + 1}: ${STEP[step]}`}
              onClick={() => set("pattern")(steps.with(i, NEXT[step]).join(""))}
            />
          ))}
        </div>
        <small className="hint">Press a step to change it: rest, hit, loud hit.</small>
      </div>
      <NumberField
        label="Steps"
        hint="New steps are rests."
        value={steps.length}
        limit={{ min: 1, max: 256, why: "Use 1 to 256 steps." }}
        onChange={(count) =>
          Number.isInteger(count)
            ? set("pattern")(pattern.slice(0, count).padEnd(count, "."))
            : "Use a whole number."
        }
      />
    </>
  );
}

function MelodyControls({
  doc,
  text,
  index,
  melody,
  set,
}: {
  doc: SongEdits;
  text: string;
  index: number;
  melody: Part["melody"];
  set: Setter;
}) {
  if (melody.rule === "markov") {
    return (
      <ChoiceField
        label="Memory"
        hint="With two notes, the melody keeps its direction and turns back after a jump."
        value={melody.order === 2 ? "2" : "1"}
        options={[
          ["1", "The last note"],
          ["2", "The last two notes"],
        ]}
        onChange={(order) => set("order")(Number(order))}
      />
    );
  }
  if (melody.rule === "logistic") {
    return (
      <NumberField
        label="Chaos"
        hint="Near 3 it repeats a few notes. From about 3.57 it seldom repeats."
        value={melody.r}
        slider={{ min: 3, max: 4, step: 0.01 }}
        onChange={set("r")}
      />
    );
  }
  if (melody.rule === "notes") {
    // As written in the file, so that Bb3 does not turn into A#3.
    const written = valueAt(text, ["parts", index, "melody", "notes"]) as string[];
    return (
      <TextField
        label="Notes"
        hint="Put a space between them, such as A3 C4 E4."
        value={written.join(" ")}
        onChange={(line) => set("notes")(line.split(/[\s,]+/).filter(Boolean))}
      />
    );
  }
  const letters = Object.keys(melody.grammar);
  const free = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((letter) => !letters.includes(letter));
  const grammar = ["parts", index, "melody", "grammar"] as const;
  return (
    <>
      <TextField label="Start with" value={melody.axiom} onChange={set("axiom")} />
      {letters.map((letter) => (
        <TextField
          key={letter}
          label={`${letter} becomes`}
          value={melody.grammar[letter]!}
          onChange={(value) => doc.set([...grammar, letter], value)}
          hint={
            <button
              type="button"
              className="link"
              aria-label={`Remove the rule for ${letter}`}
              onClick={() => doc.remove([...grammar, letter])}
            >
              Remove
            </button>
          }
        />
      ))}
      <div className="field">
        <span>Another letter</span>
        <button type="button" disabled={!free} onClick={() => free && doc.set([...grammar, free], free)}>
          Add a rule for {free}
        </button>
      </div>
      <NumberField
        label="Growth"
        unit="times"
        hint="How often the letters are replaced."
        value={melody.iterations}
        slider={{ min: 0, max: 12 }}
        onChange={set("iterations")}
      />
    </>
  );
}

/** Short enough to remember. Any whole number up to 4,294,967,295 can be typed. */
function newSeed(tried: readonly number[]): number {
  for (;;) {
    const seed = 1 + Math.floor(Math.random() * (tried.length < 5000 ? 9999 : 4e9));
    if (!tried.includes(seed)) return seed;
  }
}

function Variations({
  doc,
  score,
  index,
  tried,
  readOnly,
}: {
  doc: SongEdits;
  score: Score;
  index: number;
  tried: readonly number[];
  readOnly: boolean;
}) {
  const part = score.parts[index]!;
  const now = part.seed ?? score.seed;
  const path = ["parts", index, "seed"] as const;
  const use = (seed: number) => doc.set(path, seed);
  const isFixed = part.melody.rule === "notes" && part.rhythm.chance === 1;
  return (
    <fieldset className="song-settings part-seeds" disabled={readOnly}>
      <legend>Variations</legend>
      <div className="field">
        <button type="button" className="primary" onClick={() => use(newSeed(tried))}>
          New variation
        </button>
        <small className="hint">
          {isFixed
            ? "This part has no random notes, so only the strength of its notes changes."
            : "Same rules, other notes. Only this part changes."}
        </small>
      </div>
      <NumberField
        label="Part seed"
        hint={
          part.seed === undefined ? (
            "The song's seed. A new one is only for this part."
          ) : (
            <button type="button" className="link" onClick={() => doc.remove(path)}>
              Use the song's seed ({score.seed})
            </button>
          )
        }
        value={now}
        onChange={use}
      />
      <div className="field seed-field">
        <span id="seeds-title">Tried since you opened the song</span>
        <div className="seed-list" role="group" aria-labelledby="seeds-title">
          {tried.map((seed) => (
            <button
              key={seed}
              type="button"
              aria-pressed={seed === now}
              onClick={() => seed !== now && use(seed)}
            >
              {seed}
            </button>
          ))}
        </div>
      </div>
    </fieldset>
  );
}
