import { type ReactNode, useId, useRef, useState } from "react";

/** Returns why a value was refused, or null. */
export type Change<T> = (value: T, drag?: string) => string | null;

interface FieldProps {
  label: string;
  unit?: string | undefined;
  hint?: ReactNode;
}

/** Text that changes the song when it is finished: on Enter or on leaving it. */
export function TextField({
  label,
  unit,
  hint,
  value,
  onChange,
  number = false,
  problem: outside = null,
  check,
  children,
}: FieldProps & {
  value: string;
  onChange: Change<string>;
  number?: boolean;
  /** Something wrong that did not come from typing. */
  problem?: string | null;
  /** Looks for mistakes while typing. Only text without one is used. */
  check?: ((draft: string) => string | null | Promise<string | null>) | undefined;
  children?: ReactNode;
}) {
  const id = useId();
  // What is typed counts only for the value it started from: Undo or the slider replace both.
  const [typed, setTyped] = useState<{ from: string; draft: string; refused: string | null } | null>(null);
  const { draft = null, refused = null } = typed?.from === value ? typed : {};
  const problem = refused ?? outside;
  /** What is being checked, or was checked last. */
  const checked = useRef<{ draft: string; result?: string | null; use?: boolean } | null>(null);

  function commit(draft: string) {
    const result = onChange(draft);
    setTyped(result ? { from: value, draft, refused: result } : null);
  }
  function type(draft: string) {
    setTyped({ from: value, draft, refused });
    if (!check) return;
    const mine: NonNullable<typeof checked.current> = { draft };
    checked.current = mine;
    const done = (result: string | null) => {
      if (checked.current !== mine) return;
      mine.result = result;
      // The field was left before the answer came.
      if (mine.use && !result) commit(draft);
      else setTyped((typed) => (typed?.draft === draft ? { ...typed, refused: result } : typed));
    };
    const result = check(draft);
    if (result instanceof Promise) void result.then(done);
    else done(result);
  }
  function finish() {
    if (draft === null) return;
    if (draft === value) return cancel();
    const known = checked.current?.draft === draft ? checked.current : null;
    if (known?.result) return;
    if (known && known.result === undefined) known.use = true;
    else commit(draft);
  }
  function cancel() {
    checked.current = null;
    setTyped(null);
  }

  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {unit ? <small className="hint"> {unit}</small> : null}
      </label>
      <div className="song-value">
        {children}
        <input
          id={id}
          inputMode={number ? "decimal" : undefined}
          spellCheck={false}
          value={draft ?? value}
          aria-invalid={Boolean(refused)}
          aria-describedby={problem || hint ? `${id}-note` : undefined}
          onChange={(event) => type(event.target.value)}
          onBlur={finish}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              // US-86: finishing can open a question. The same key must not answer it.
              event.preventDefault();
              finish();
            }
            // Save what is being typed too.
            if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey))
              event.currentTarget.blur();
            if (event.key === "Escape") cancel();
          }}
          data-typing={draft === null ? undefined : ""}
        />
      </div>
      {problem ? (
        <small id={`${id}-note`} className="field-error" role="alert">
          {problem}
        </small>
      ) : hint ? (
        <small id={`${id}-note`} className="hint">
          {hint}
        </small>
      ) : null}
    </div>
  );
}

/** Also reads "1/3", which is easier to type than 0.3333. */
function readNumber(text: string): number {
  const [, top, bottom] = /^\s*([\d.]+)\s*\/\s*([\d.]+)\s*$/.exec(text) ?? [];
  if (top && bottom) return Number(top) / Number(bottom);
  return text.trim() === "" ? NaN : Number(text);
}

/** The slider's name for one drag, or for one press of a key, so that Undo takes it back whole. */
let drags = 0;

export interface SliderRange {
  min: number;
  max: number;
  step?: number;
  /** Equal moves multiply the value, as ears hear it. */
  log?: boolean;
  /** Finer steps near zero: the middle is a quarter of the most. Starts at 0. */
  square?: boolean;
  /** What the value means, for screen readers. */
  says?: (value: number) => string;
}

export function Slider({
  label,
  value,
  range: { min, max, step = 1, log = false, square = false, says },
  onChange,
  onBlur,
}: {
  label: string;
  value: number;
  range: SliderRange;
  onChange: (value: number, drag: string) => void;
  onBlur?: () => void;
}) {
  const drag = useRef("");
  const begin = () => (drag.current = `slider ${++drags}`);
  const inside = Math.min(max, Math.max(min, value));
  const place = log
    ? (100 * Math.log(inside / min)) / Math.log(max / min)
    : square
      ? 100 * Math.sqrt(inside / max)
      : value;
  const valueOf = (place: number) => {
    if (!log && !square) return place;
    const exact = square ? max * (place / 100) ** 2 : min * (max / min) ** (place / 100);
    return Math.round(Math.round(exact / step) * step * 1e4) / 1e4;
  };
  return (
    <input
      type="range"
      aria-label={`${label} slider`}
      aria-valuetext={says?.(value) ?? (log ? String(value) : undefined)}
      min={log || square ? 0 : min}
      max={log || square ? 100 : max}
      step={log ? 0.5 : square ? 2 : step}
      value={place}
      onPointerDown={begin}
      onKeyDown={(event) => {
        if (!event.repeat) begin();
      }}
      onBlur={onBlur}
      onChange={(event) => onChange(valueOf(Number(event.target.value)), drag.current)}
    />
  );
}

/** A number, with a slider when it has a range. */
export function NumberField({
  value,
  onChange,
  slider,
  limit,
  ...rest
}: FieldProps & {
  value: number;
  onChange: Change<number>;
  slider?: SliderRange;
  /** A limit that comes from another value, and why it is there. */
  limit?: { min?: number; max?: number; why: string };
}) {
  const [stopped, setStopped] = useState<string | null>(null);
  const inLimit = (next: number) => Math.min(limit?.max ?? Infinity, Math.max(limit?.min ?? -Infinity, next));
  return (
    <TextField
      {...rest}
      number
      value={String(Math.round(value * 1e4) / 1e4)}
      problem={stopped}
      onChange={(text) => {
        setStopped(null);
        const next = readNumber(text);
        if (!Number.isFinite(next)) return "Type a number.";
        return inLimit(next) === next ? onChange(next) : limit!.why;
      }}
    >
      {slider ? (
        <Slider
          label={rest.label}
          value={value}
          range={slider}
          onBlur={() => setStopped(null)}
          onChange={(wanted, drag) => {
            const next = inLimit(wanted);
            setStopped(next === wanted ? null : limit!.why);
            if (next !== value) onChange(next, drag);
          }}
        />
      ) : null}
    </TextField>
  );
}

export function ChoiceField<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: FieldProps & { value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        aria-describedby={hint ? `${id}-note` : undefined}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      {hint ? (
        <small id={`${id}-note`} className="hint">
          {hint}
        </small>
      ) : null}
    </div>
  );
}
