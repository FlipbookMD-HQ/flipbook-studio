import { useId, useRef, useState } from "react";
import type { Effect } from "@flipbook-md/score/browser";
import type { SongEdits } from "./document";
import { insertInSong, moveInSong, removeFromSong, removeItemFromSong, type SongValue } from "./edit";
import { type Change, ChoiceField, NumberField } from "./fields";
import { toDb } from "./mix";

type Of<K extends Effect["kind"]> = Extract<Effect, { kind: K }>;
type Setter = (key: string) => Change<SongValue>;

const MOST = 4;
const KINDS: Record<Effect["kind"], { name: string; start: { [key: string]: SongValue } }> = {
  filter: { name: "Filter", start: { type: "low", cutoff: 1200, q: 0.7 } },
  echo: { name: "Echo", start: { time: 0.75, feedback: 0.4, mix: 0.3 } },
  reverb: { name: "Reverb", start: { size: 0.5, mix: 0.3 } },
};
const kinds = Object.keys(KINDS) as Effect["kind"][];

const SIDES = [
  ["low", "Low tones"],
  ["band", "Tones around it"],
  ["high", "High tones"],
] as const;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const SHARE = { min: 0, max: 1, step: 0.01, says: percent };
/** Seconds until the room is 60 dB quieter, as in Score's docs/effects.md. */
const roomTime = (size: number) => `${(0.3 * 20 ** size).toFixed(1)} seconds`;

/** US-84: what shapes the whole sound of a part, in order. */
export function Effects({
  doc,
  index,
  effects,
  readOnly,
}: {
  doc: SongEdits;
  index: number;
  effects: readonly Effect[];
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const path = ["parts", index, "effects"] as const;
  const nameAt = (i: number) => KINDS[effects[i]!.kind].name;

  /** Makes a change and says what happened, because the list looks much the same afterwards. */
  function change(edit: (text: string) => string, done: string) {
    const problem = doc.edit(edit);
    setRefused(problem);
    if (!problem) setSaid(done);
  }
  const add = (kind: Effect["kind"]) =>
    change(
      (text) => insertInSong(text, [...path, effects.length], { kind, ...KINDS[kind].start }),
      `${KINDS[kind].name} added as effect ${effects.length + 1}.`,
    );
  function remove(i: number) {
    // Without any, the field goes too, so the file is as it was before the first one.
    change(
      (text) => (effects.length > 1 ? removeItemFromSong(text, [...path, i]) : removeFromSong(text, path)),
      `${nameAt(i)} removed.`,
    );
    // The button is gone, so the keyboard needs another place.
    list.current?.focus();
  }
  function move(i: number, to: number) {
    change((text) => moveInSong(text, path, i, to), `${nameAt(i)} is now effect ${to + 1}.`);
    list.current?.querySelectorAll("li")[to]?.focus();
  }

  const active = effects.filter((effect) => !effect.bypass);
  return (
    <div className="strip-effects">
      <button
        type="button"
        className="link"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onClick={() => setOpen(!open)}
      >
        Effects
      </button>{" "}
      <span className="muted" data-testid="effects-now">
        {effects.length
          ? effects.map((effect, i) => `${nameAt(i)}${effect.bypass ? " (off)" : ""}`).join(" → ")
          : "None"}
      </span>
      <div id={`${id}-list`} hidden={!open} ref={list} tabIndex={-1}>
        {open ? (
          <>
            {effects.length ? (
              <ol className="effects">
                {effects.map((effect, i) => {
                  const name = nameAt(i);
                  const label = `${name}, effect ${i + 1} of ${effects.length}`;
                  const set: Setter = (key) => (value, drag) => doc.set([...path, i, key], value, drag);
                  return (
                    <li key={i} tabIndex={-1} aria-label={label} data-off={effect.bypass ? "" : undefined}>
                      <div className="effect-head">
                        <strong>{name}</strong>
                        <button
                          type="button"
                          aria-pressed={effect.bypass ?? false}
                          disabled={readOnly}
                          onClick={() =>
                            setRefused(
                              effect.bypass
                                ? doc.remove([...path, i, "bypass"])
                                : doc.set([...path, i, "bypass"], true),
                            )
                          }
                        >
                          Bypass
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${name} earlier`}
                          disabled={readOnly || i === 0}
                          onClick={() => move(i, i - 1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${name} later`}
                          disabled={readOnly || i === effects.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${name}`}
                          disabled={readOnly}
                          onClick={() => remove(i)}
                        >
                          Remove
                        </button>
                      </div>
                      <fieldset disabled={readOnly}>
                        {/* Its fields start again when another effect takes its place. */}
                        <Settings key={effect.kind} effect={effect} set={set} />
                      </fieldset>
                    </li>
                  );
                })}
              </ol>
            ) : null}
            <div className="effect-add">
              {kinds.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={readOnly || effects.length >= MOST}
                  onClick={() => add(kind)}
                >
                  Add {KINDS[kind].name.toLowerCase()}
                </button>
              ))}
              <small className="hint">
                {effects.length >= MOST
                  ? `A part can have ${MOST} effects.`
                  : active.length > 1
                    ? "The sound goes through them from top to bottom."
                    : "They change the whole part."}
              </small>
            </div>
          </>
        ) : null}
      </div>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      <p className="sr-only" role="status">
        {said}
      </p>
    </div>
  );
}

function Settings({ effect, set }: { effect: Effect; set: Setter }) {
  if (effect.kind === "filter") return <Filter effect={effect} set={set} />;
  if (effect.kind === "echo") return <Echo effect={effect} set={set} />;
  return (
    <>
      <NumberField
        label="Size"
        value={effect.size}
        slider={{ min: 0, max: 1, step: 0.01, says: roomTime }}
        hint={`The room sounds for about ${roomTime(effect.size)}.`}
        onChange={set("size")}
      />
      <NumberField
        label="Mix"
        hint="0 is only the part, 1 only the room."
        value={effect.mix}
        slider={SHARE}
        onChange={set("mix")}
      />
    </>
  );
}

function Filter({ effect, set }: { effect: Of<"filter">; set: Setter }) {
  return (
    <>
      <ChoiceField label="Keeps" value={effect.type} options={SIDES} onChange={set("type")} />
      <NumberField
        label="Cutoff"
        unit="Hz"
        value={effect.cutoff}
        slider={{ min: 20, max: 20_000, step: 1, log: true }}
        onChange={set("cutoff")}
      />
      <NumberField
        label="Sharpness"
        hint={
          effect.type !== "band" && effect.q > 1
            ? `Tones at the cutoff get ${toDb(effect.q).toFixed(0)} dB louder.`
            : "More brings out the tones at the cutoff."
        }
        value={effect.q}
        slider={{ min: 0.1, max: 20, step: 0.1, log: true }}
        onChange={set("q")}
      />
    </>
  );
}

function Echo({ effect, set }: { effect: Of<"echo">; set: Setter }) {
  return (
    <>
      <NumberField
        label="Time"
        unit="beats"
        hint="Until the sound comes back. You can also type 1/3."
        value={effect.time}
        slider={{ min: 0.05, max: 4, step: 0.05 }}
        onChange={set("time")}
      />
      <NumberField
        label="Feedback"
        hint="How much of each echo comes back again."
        value={effect.feedback}
        slider={{ min: 0, max: 0.9, step: 0.01, says: percent }}
        onChange={set("feedback")}
      />
      <NumberField
        label="Mix"
        hint="0 is only the part, 1 only the echo."
        value={effect.mix}
        slider={SHARE}
        onChange={set("mix")}
      />
    </>
  );
}
