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
  children,
}: FieldProps & {
  value: string;
  onChange: Change<string>;
  number?: boolean;
  /** Something wrong that did not come from typing. */
  problem?: string | null;
  children?: ReactNode;
}) {
  const id = useId();
  // What is typed counts only for the value it started from: Undo or the slider replace both.
  const [typed, setTyped] = useState<{ from: string; draft: string; refused: string | null } | null>(null);
  const { draft = null, refused = null } = typed?.from === value ? typed : {};
  const problem = refused ?? outside;

  function finish() {
    if (draft === null) return;
    const result = draft === value ? null : onChange(draft);
    setTyped(result ? { from: value, draft, refused: result } : null);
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
          onChange={(event) => setTyped({ from: value, draft: event.target.value, refused })}
          onBlur={finish}
          onKeyDown={(event) => {
            if (event.key === "Enter") finish();
            // Save what is being typed too.
            if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey))
              event.currentTarget.blur();
            if (event.key === "Escape") setTyped(null);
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
  slider?: { min: number; max: number; step?: number };
  /** A limit that comes from another value, and why it is there. */
  limit?: { min?: number; max?: number; why: string };
}) {
  const drag = useRef("");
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
        <input
          type="range"
          aria-label={`${rest.label} slider`}
          min={slider.min}
          max={slider.max}
          step={slider.step ?? 1}
          value={value}
          onPointerDown={() => (drag.current = `slider ${++drags}`)}
          onKeyDown={(event) => {
            if (!event.repeat) drag.current = `slider ${++drags}`;
          }}
          onBlur={() => setStopped(null)}
          onChange={(event) => {
            const wanted = Number(event.target.value);
            const next = inLimit(wanted);
            setStopped(next === wanted ? null : limit!.why);
            if (next !== value) onChange(next, drag.current);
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
