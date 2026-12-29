import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Score, Sound, Value } from "@flipbook-md/score/browser";
import type { SongIssue } from "../../shared/api";
import type { SongDocument } from "./document";
import { type SongPath, type SongValue, valueAt } from "./edit";
import { type Change, ChoiceField, NumberField, Slider, type SliderRange, TextField } from "./fields";
import { noteName } from "./pitch";
import type { Player } from "./player";
import type { NoteRequest } from "./sound";
import type { SoundClient } from "./sound-client";
import * as sounds from "./sounds";
import { closeUp, outline } from "./wave";

const KINDS: Record<sounds.SoundKind, { name: string; hint: string }> = {
  additive: { name: "Added waves (additive)", hint: "Adds simple waves, each faster than the one before." },
  fm: { name: "Bent wave (fm)", hint: "One wave bends another. Good for bells and basses." },
  resonator: { name: "Struck object (resonator)", hint: "Rings like a string or a bar that is hit once." },
  noise: { name: "Filtered noise (noise)", hint: "Random sound through a filter. Good for drums and wind." },
};
const FILTERS = [
  ["low", "Keep the low sounds"],
  ["band", "Keep a band of sounds"],
  ["high", "Keep the high sounds"],
] as const;
const HOLDS = [0.1, 0.25, 0.5, 1, 2, 4];
/** Score's limit for partials and modes. */
const MOST_ITEMS = 32;
/** From C1 to C8, like most keyboards. */
const KEYS = Array.from({ length: 85 }, (_, i) => i + 24);

const said = (issue: { message: string; hint: string }) => `${issue.message} ${issue.hint}`;
/** `["partials", 1]` is "partials[1]", as in Score's problems. */
const pathText = (path: SongPath) =>
  path.reduce<string>((text, at) => text + (typeof at === "number" ? `[${at}]` : `.${at}`), "").slice(1);
const range = (ids: string[]) =>
  ids.length < 2 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids.at(-1)}`;

/** US-63: the song's sounds, and every setting of one of them. */
export function SoundEditor({
  doc,
  score,
  text,
  index,
  chosen,
  onChoose,
  player,
  client,
  problem,
  readOnly,
}: {
  doc: SongDocument;
  score: Score;
  text: string;
  /** The chosen part. */
  index: number;
  chosen: string | null;
  onChoose: (name: string | null) => void;
  player: Player;
  client: SoundClient;
  problem: SongIssue | null;
  readOnly: boolean;
}) {
  const part = score.parts[index]!;
  const names = useMemo(() => sounds.soundNames(text, score), [text, score]);
  const name = chosen !== null && names.includes(chosen) ? chosen : part.sound;
  const sound = score.sounds[name]!;
  const users = sounds.partsWith(score, name);
  const [refused, setRefused] = useState<string | null>(null);

  const [key, setKey] = useState<number | null>(null);
  const [hold, setHold] = useState(0.5);
  const heard = useSyncExternalStore(player.subscribe, () => player.sound);
  // A note that the part really plays: a drum sounds wrong on a high key.
  const usual = heard?.notes.find((note) => note.part === (users.includes(part.id) ? part.id : users[0]));
  const pitch = key ?? usual?.pitch ?? score.scale.root;
  const request = (sound: Sound): NoteRequest => ({ name, sound, pitch, hold, score });

  /** Does something with the list, and then shows the sound called `next`. */
  function act(change: () => string | null, next: string | null) {
    const result = change();
    setRefused(result);
    if (!result) onChoose(next);
    return result;
  }
  const create = () => {
    const next = sounds.freeName(score, "sound");
    act(() => doc.edit((text) => sounds.addSound(text, next)), next);
  };
  const copy = (forPart: boolean) => {
    const next = sounds.freeName(score, name);
    act(
      () => doc.edit((text, score) => sounds.copySound(text, score, name, next, forPart ? index : undefined)),
      forPart ? null : next,
    );
  };

  /** Finds mistakes in one setting, before it gets into the song. */
  const check = (at: SongPath) => async (value: Value) => {
    const { issues } = await client.note(request(withValue(sound, at, value)));
    const mine = `sounds.${name}.${pathText(at)}`;
    const issue = issues.find((issue) => !issue.path || issue.path === mine);
    return issue ? said(issue) : null;
  };
  const controls: Controls = {
    set: (at) => (value, drag) =>
      doc.edit((text, score) => sounds.setSound(text, score, name, at, value), drag ?? null),
    check,
    problemAt: (at) => (problem?.path === `sounds.${name}.${pathText(at)}` ? said(problem) : null),
  };

  return (
    <section className="sound-editor" aria-labelledby="sounds-title" data-testid="sound-editor">
      <h2 id="sounds-title">Sounds</h2>
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Part {part.id}</legend>
        <ChoiceField
          label="Plays with"
          value={part.sound}
          options={names.map((name) => [name, name] as const)}
          onChange={(next) => act(() => doc.set(["parts", index, "sound"], next), null)}
        />
      </fieldset>
      <ul className="sound-list">
        {names.map((other) => {
          const parts = sounds.partsWith(score, other);
          return (
            <li key={other} data-testid="song-sound">
              <button
                type="button"
                className="part-button"
                aria-pressed={other === name}
                onClick={() => {
                  setRefused(null);
                  onChoose(other);
                }}
              >
                <strong>{other}</strong>
                <span className="muted">{parts.length ? `in ${range(parts)}` : "not used"}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="sound-actions">
        <button type="button" disabled={readOnly} onClick={create}>
          New sound
        </button>
        <button type="button" disabled={readOnly} onClick={() => copy(false)}>
          Copy {name}
        </button>
        <button
          type="button"
          disabled={readOnly || users.length > 0}
          aria-describedby="sound-users"
          onClick={() => act(() => doc.edit((text, score) => sounds.removeSound(text, score, name)), null)}
        >
          Remove {name}
        </button>
      </div>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      <p id="sound-users" data-testid="sound-users">
        {users.length > 1
          ? `${users.length} parts use ${name}: ${range(users)}. A change here changes all of them.`
          : users.length
            ? `Only ${users[0]} uses ${name}.`
            : `No part uses ${name}, so it is not heard in the song.`}
        {users.length ? " A sound that is in use cannot be removed." : null}{" "}
        {users.length > 1 && users.includes(part.id) && !readOnly ? (
          <button type="button" className="link" onClick={() => copy(true)}>
            Copy it for {part.id} only
          </button>
        ) : null}
      </p>
      <TryNote client={client} player={player} request={request(sound)} songProblem={problem}>
        <label>
          Key{" "}
          <select value={pitch} onChange={(event) => setKey(Number(event.target.value))}>
            {(KEYS.includes(pitch) ? KEYS : [pitch, ...KEYS]).map((pitch) => (
              <option key={pitch} value={pitch}>
                {noteName(pitch)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Hold it for{" "}
          <select value={hold} onChange={(event) => setHold(Number(event.target.value))}>
            {HOLDS.map((seconds) => (
              <option key={seconds} value={seconds}>
                {seconds} s
              </option>
            ))}
          </select>
        </label>
      </TryNote>
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>{name}</legend>
        <TextField
          key={`name of ${name}`}
          label="Name"
          value={name}
          onChange={(next) => {
            const result = doc.edit((text, score) => sounds.renameSound(text, score, name, next.trim()));
            if (!result) onChoose(next.trim());
            return result;
          }}
        />
        <ChoiceField
          label="Kind of sound"
          value={sound.kind}
          options={(Object.keys(KINDS) as sounds.SoundKind[]).map(
            (kind) => [kind, KINDS[kind].name] as const,
          )}
          hint={KINDS[sound.kind].hint}
          onChange={(kind) =>
            setRefused(doc.edit((text, score) => sounds.changeKind(text, score, name, kind)))
          }
        />
      </fieldset>
      {/* What is typed for one sound must not stay for the next one. */}
      <SoundControls key={`${name} ${sound.kind}`} {...{ sound, name, text, controls, readOnly }} />
      <FormulaHelp />
    </section>
  );
}

function withValue(sound: Sound, [key, item]: SongPath, value: Value): Sound {
  const old = (sound as unknown as Record<string, Value[]>)[key!];
  return { ...sound, [key!]: item === undefined ? value : old!.with(item as number, value) } as Sound;
}

interface Controls {
  set: (at: SongPath) => Change<SongValue>;
  check: (at: SongPath) => (value: Value) => Promise<string | null>;
  /** What the song found wrong with a setting, for example a formula that fails in a later note. */
  problemAt: (at: SongPath) => string | null;
}

/** A plain number stays a number; everything else is a formula. */
const readValue = (text: string): Value => {
  const number = text.trim() === "" ? NaN : Number(text);
  return Number.isFinite(number) ? number : text.trim();
};

/** A number with a slider, or a formula. */
function ValueField({
  at,
  value,
  slider,
  controls,
  ...rest
}: {
  at: SongPath;
  label: string;
  unit?: string;
  hint?: React.ReactNode;
  value: Value;
  slider: SliderRange;
  controls: Controls;
}) {
  const set = controls.set(at);
  return (
    <TextField
      {...rest}
      value={typeof value === "number" ? String(Math.round(value * 1e4) / 1e4) : value}
      problem={controls.problemAt(at)}
      // The song itself checks numbers, at once.
      check={(draft) => {
        const next = readValue(draft);
        return typeof next === "number" || !next ? null : controls.check(at)(next);
      }}
      onChange={(draft) => set(readValue(draft))}
    >
      {typeof value === "number" ? (
        <Slider
          label={rest.label}
          value={value}
          range={slider}
          onChange={(next, drag) => {
            if (next !== value) set(next, drag);
          }}
        />
      ) : null}
    </TextField>
  );
}

function SoundControls({
  sound,
  name,
  text,
  controls,
  readOnly,
}: {
  sound: Sound;
  name: string;
  text: string;
  controls: Controls;
  readOnly: boolean;
}) {
  const { set } = controls;
  const { attack, decay, sustain, release } = sound.envelope;
  return (
    <>
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Tone</legend>
        {sound.kind === "additive" ? (
          <Items
            at="partials"
            one="Wave"
            values={sound.partials}
            added={0.25}
            {...{ name, text, controls }}
            field={(i, rest) => (
              <ValueField
                {...rest}
                at={["partials", i]}
                value={sound.partials[i]!}
                slider={{ min: 0, max: 3, step: 0.01 }}
                controls={controls}
              />
            )}
          />
        ) : sound.kind === "fm" ? (
          <>
            <NumberField
              label="Ratio"
              hint="How fast the bending wave is. Whole numbers sound clean, others like metal."
              value={sound.ratio}
              slider={{ min: 0.25, max: 12, step: 0.25 }}
              onChange={set(["ratio"])}
            />
            <ValueField
              label="Bend"
              hint="How far the wave is bent. More is brighter. A number or a formula."
              at={["index"]}
              value={sound.index}
              slider={{ min: 0, max: 20, step: 0.1 }}
              controls={controls}
            />
          </>
        ) : sound.kind === "resonator" ? (
          <>
            <Items
              at="modes"
              one="Mode"
              values={sound.modes}
              added={Math.min(64, Math.round((sound.modes.at(-1) ?? 0) + 1))}
              {...{ name, text, controls }}
              field={(i, rest) => (
                <NumberField
                  {...rest}
                  value={sound.modes[i]!}
                  slider={{ min: 0.5, max: 16, step: 0.01 }}
                  onChange={set(["modes", i])}
                />
              )}
            />
            <NumberField
              label="Ringing"
              unit="seconds"
              hint="How long it rings after it is hit."
              value={sound.decay}
              slider={{ min: 0.1, max: 10, step: 0.1 }}
              onChange={set(["decay"])}
            />
          </>
        ) : (
          <>
            <ChoiceField
              label="Filter"
              value={sound.filter}
              options={FILTERS}
              onChange={(filter) => set(["filter"])(filter)}
            />
            <ValueField
              label="Cutoff"
              unit="Hz"
              hint="Where the filter works. freq follows the note."
              at={["cutoff"]}
              value={sound.cutoff}
              slider={{ min: 20, max: 20_000, log: true }}
              controls={controls}
            />
            <NumberField
              label="Narrowness"
              hint="More makes the noise sound like a note."
              value={sound.q}
              slider={{ min: 0.5, max: 50, step: 0.1, log: true }}
              onChange={set(["q"])}
            />
          </>
        )}
        <ValueField
          label="Pitch"
          unit="semitones"
          hint="Moves the note up or down. A number or a formula."
          at={["pitch"]}
          value={sound.pitch ?? 0}
          slider={{ min: -24, max: 24 }}
          controls={controls}
        />
      </fieldset>
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>Loudness over time</legend>
        <NumberField
          label="Attack"
          unit="seconds"
          hint="Until it is at its loudest."
          value={attack}
          slider={{ min: 0, max: 2, step: 0.005 }}
          onChange={set(["envelope", "attack"])}
        />
        <NumberField
          label="Decay"
          unit="seconds"
          hint="From the loudest moment down to the level below."
          value={decay}
          slider={{ min: 0, max: 4, step: 0.01 }}
          onChange={set(["envelope", "decay"])}
        />
        <NumberField
          label="Sustain"
          hint="The level while the key is held. 0 is silent and 1 the loudest."
          value={sustain}
          slider={{ min: 0, max: 1, step: 0.01 }}
          onChange={set(["envelope", "sustain"])}
        />
        <NumberField
          label="Release"
          unit="seconds"
          hint="Until it is silent after the key is let go."
          value={release}
          slider={{ min: 0, max: 3, step: 0.01 }}
          onChange={set(["envelope", "release"])}
        />
      </fieldset>
    </>
  );
}

/** A list of 1 to 32 settings of the same type. */
function Items({
  at,
  one,
  values,
  added,
  name,
  text,
  controls,
  field,
}: {
  at: "partials" | "modes";
  /** What one item is called. */
  one: string;
  values: Value[];
  /** The value of a new item. */
  added: number;
  name: string;
  text: string;
  controls: Controls;
  field: (index: number, rest: { label: string; hint: React.ReactNode }) => React.ReactNode;
}) {
  /** As written in the file. Score's own "basic" may not be there. */
  const written = () => {
    const all = valueAt(text, ["sounds"]) as Record<string, Record<string, SongValue[]>> | null | undefined;
    return all && Object.hasOwn(all, name) ? all[name]![at]! : values;
  };
  const set = controls.set([at]);
  return (
    <>
      {values.map((_, i) => (
        // The number of items is part of the key: after one is removed, the others are different ones.
        <div key={`${i} of ${values.length}`}>
          {field(i, {
            label: `${one} ${i + 1}`,
            hint:
              values.length > 1 ? (
                <button
                  type="button"
                  className="link"
                  aria-label={`Remove ${one.toLowerCase()} ${i + 1}`}
                  onClick={() => set(written().toSpliced(i, 1))}
                >
                  Remove
                </button>
              ) : undefined,
          })}
        </div>
      ))}
      <div className="field">
        <span>{at === "partials" ? "Strength of each wave" : "Speed of each mode"}</span>
        <button
          type="button"
          disabled={values.length >= MOST_ITEMS}
          onClick={() => set([...written(), added])}
        >
          Add a {one.toLowerCase()}
        </button>
        <small className="hint">
          {at === "partials"
            ? "Wave 2 is twice as fast as wave 1, wave 3 three times, and so on. Numbers or formulas."
            : "2 moves twice as fast as the note. Whole numbers sound like a string, others like a bar."}
        </small>
      </div>
    </>
  );
}

const HELP = [
  ["t", "Seconds since the note began"],
  ["beat", "Beats since the song began"],
  ["freq", "The note's frequency in Hz"],
  ["velocity", "How hard the note is played, from 0 to 1"],
  ["+ - * / ^ ( )", "Calculate. ^ is “to the power of”"],
  ["sin(x) cos(x)", "Waves, with angles in radians"],
  ["exp(x) log(x)", "Growing and fading, and the opposite"],
  ["abs(x)", "Without the minus sign"],
  ["min(a, b) max(a, b)", "The smaller or larger one"],
] as const;

function FormulaHelp() {
  return (
    <details className="formula-help">
      <summary>What a formula can use</summary>
      <dl>
        {HELP.map(([name, meaning]) => (
          <div key={name} style={{ display: "contents" }}>
            <dt>{name}</dt>
            <dd>{meaning}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">
        For example, 4 * exp(-3 * t) starts at 4 and fades. A formula must work at every moment of a note.
      </p>
    </details>
  );
}

interface Drawing {
  key: string;
  samples: Float32Array<ArrayBuffer>;
  pitch: number;
  hold: number;
}

/** Plays one note, and draws what the engine made for it. */
function TryNote({
  client,
  player,
  request,
  songProblem,
  children,
}: {
  client: SoundClient;
  player: Player;
  request: NoteRequest;
  songProblem: SongIssue | null;
  children: React.ReactNode;
}) {
  const { score, ...own } = request;
  const key = JSON.stringify([own, score.tempo]);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const [silent, setSilent] = useState(false);

  // Only the newest change waits while the worker is busy, so a slider never leaves a queue behind.
  const wanted = useRef<{ key: string; request: NoteRequest } | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    wanted.current = { key, request };
    if (busy.current) return;
    busy.current = true;
    void (async () => {
      for (let done = null; done !== wanted.current;) {
        const now = (done = wanted.current!);
        const { samples, issues } = await client.note(now.request);
        const { pitch, hold } = now.request;
        if (samples) setDrawing({ key: now.key, samples, pitch, hold });
        setFailed(issues[0] ? { key: now.key, text: said(issues[0]) } : null);
      }
      busy.current = false;
    })();
    // `key` says everything about the request that can be heard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, key]);

  async function play() {
    setSilent(false);
    const samples = drawing?.key === key ? drawing.samples : (await client.note(request)).samples;
    if (samples) await player.audition(samples).catch(() => setSilent(true));
  }

  const problem = failed?.key === key ? failed.text : null;
  return (
    <>
      <div className="sound-try">
        <button type="button" className="primary" disabled={problem !== null} onClick={() => void play()}>
          Try a note
        </button>
        {children}
      </div>
      {problem && problem !== (songProblem && said(songProblem)) ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      {silent ? (
        <p className="field-error" role="alert">
          The browser could not start the sound. Check your sound output, then try again.
        </p>
      ) : null}
      {drawing ? (
        <Waves {...drawing} busy={drawing.key !== key && !problem} />
      ) : (
        <p className="muted">The wave appears here when it is ready.</p>
      )}
    </>
  );
}

const COLUMNS = 400;

function Waves({ samples, pitch, hold, busy }: Drawing & { busy: boolean }) {
  const { shape, line, peak } = useMemo(() => {
    const { columns, peak } = outline(samples, COLUMNS);
    // A quiet sound looks quiet, and a very loud one still fits.
    const scale = Math.max(1, peak);
    const y = (value: number) => (50 - (value / scale) * 48).toFixed(2);
    const top = columns.map(({ high }, i) => `${i},${y(high)}`);
    const bottom = columns.map(({ low }, i) => `${i},${y(low)}`).reverse();
    const near = closeUp(samples, pitch);
    // More points than pixels would only be slower.
    const step = Math.max(1, Math.floor(near.length / 1000));
    const points = near.flatMap((value, i) =>
      i % step ? [] : [`${((i / (near.length - 1)) * COLUMNS).toFixed(2)},${(50 - value * 45).toFixed(2)}`],
    );
    return { shape: [...top, ...bottom].join(" "), line: points.join(" "), peak };
  }, [samples, pitch]);
  const seconds = samples.length / 48_000;
  const length = `${Math.round(seconds * 100) / 100} seconds`;
  const release = (hold / seconds) * COLUMNS;
  const view = { viewBox: `0 0 ${COLUMNS} 100`, preserveAspectRatio: "none", role: "img" };
  return (
    <div className="sound-waves" aria-busy={busy}>
      <figure>
        <svg {...view} aria-label={`The whole note: ${length}, up to ${Math.round(peak * 100)}% loud`}>
          <polygon className="wave-shape" data-testid="wave-shape" points={shape} />
          {release < COLUMNS ? (
            <line className="wave-release" x1={release} x2={release} y1={0} y2={100} />
          ) : null}
        </svg>
        <figcaption className="muted" data-testid="wave-summary">
          The whole note: {length}, up to {Math.round(peak * 100)}% loud.
          {release < COLUMNS ? " The line is where the key is let go." : ""}
        </figcaption>
      </figure>
      <figure>
        <svg {...view} aria-label={`A few waves of ${noteName(pitch)} from close up`}>
          <line className="wave-axis" x1={0} x2={COLUMNS} y1={50} y2={50} />
          <polyline className="wave-line" data-testid="wave-line" points={line} />
        </svg>
        <figcaption className="muted">A few waves from close up, at the loudest moment.</figcaption>
      </figure>
    </div>
  );
}
