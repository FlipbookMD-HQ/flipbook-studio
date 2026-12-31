import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { parseNote, type Score, type WrittenNote } from "@flipbook-md/score/browser";
import { guessEnd } from "./blocks";
import type { SongEdits } from "./document";
import { ChoiceField, NumberField, TextField } from "./fields";
import * as edits from "./notes";
import type { Chosen, NoteChange } from "./notes";
import { placeOf } from "./Pattern";
import { inScale, noteName } from "./pitch";
import { beatsOf, type Player, timeAt } from "./player";
import type { SoundClient } from "./sound-client";
import { clockOf } from "./tempo";

/** Pixels. The styles use the same sizes. */
const ROW = 14;
const RULER = 22;
const NAMES = 44;
const HANDLE = 7;
const ZOOM = { start: 48, least: 12, most: 192, step: 2 };
const PITCHES = Array.from({ length: 128 }, (_, i) => 127 - i);

const GRIDS = [
  ["1", "1 beat"],
  ["1/2", "1/2 beat"],
  ["1/3", "1/3 beat"],
  ["1/4", "1/4 beat"],
  ["1/6", "1/6 beat"],
  ["1/8", "1/8 beat"],
] as const;
type Grid = (typeof GRIDS)[number][0];
const NONE: Chosen = new Set();
const count = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "note" : "notes"}`;
const beats = (n: number) => `${Math.round(n * 100) / 100} ${n === 1 ? "beat" : "beats"}`;

/** The name of a drag or of a held key, so that Undo takes it back whole. */
let steps = 0;
interface Spot {
  beat: number;
  pitch: number;
}
interface Drag {
  kind: "draw" | "move" | "stretch" | "choose";
  /** Where it began, exactly. */
  from: Spot;
  notes: readonly WrittenNote[];
  chosen: Chosen;
  /** The note under the pointer, or the one that is drawn. */
  note: WrittenNote;
}

/** US-64: the notes of one part on a grid, to draw and change them. */
export function NoteEditor({
  doc,
  score,
  index,
  player,
  client,
}: {
  doc: SongEdits;
  score: Score;
  /** A part with written notes. */
  index: number;
  player: Player;
  client: SoundClient;
}) {
  const part = score.parts[index]!;
  const notes = useMemo(() => part.notes ?? [], [part.notes]);
  const { beatsPerBar } = score;
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  const end = sound?.endBeat ?? guessEnd(score);

  const [gridName, setGridName] = useState<Grid>("1/4");
  const grid = 1 / Number(gridName.split("/")[1] ?? 1);
  const [size, setSize] = useState(ZOOM.start);
  const [picked, setPicked] = useState<Chosen>(NONE);
  // Undo can take away notes that were chosen.
  const chosen = useMemo(() => new Set([...picked].filter((i) => i < notes.length)), [picked, notes]);
  const [cursor, setCursor] = useState<Spot>(() => ({
    beat: 0,
    pitch: notes[edits.inOrder(notes)[0]!]?.pitch ?? score.scale.root + 24,
  }));
  /** The length of the next note: the same as the last one. */
  const [length, setLength] = useState<number | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);

  /** What a drag or a held key has changed so far. The file changes once, at the end. */
  const [draft, setDraft] = useState<NoteChange | null>(null);
  const drag = useRef<Drag | null>(null);
  const held = useRef<{ change: NoteChange; step: string } | null>(null);
  const [frame, setFrame] = useState<{ from: Spot; to: Spot } | null>(null);
  const shown = useMemo(() => (draft ? edits.changedNotes(notes, draft) : notes), [notes, draft]);

  const view = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const element = view.current!;
    const look = () => setSeen({ left: element.scrollLeft, width: element.clientWidth });
    const observer = new ResizeObserver(look);
    observer.observe(element);
    element.addEventListener("scroll", look, { passive: true });
    // Starts at the first notes.
    element.scrollTop = RULER + (127 - cursor.pitch) * ROW - element.clientHeight / 2;
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", look);
    };
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const last = notes.reduce((most, note) => Math.max(most, note.beat + note.length), end);
  const width = NAMES + Math.ceil(last) * size;
  const height = RULER + PITCHES.length * ROW;
  const xOf = (beat: number) => NAMES + beat * size;
  const yOf = (pitch: number) => RULER + (127 - pitch) * ROW;

  const describe = (note: WrittenNote) =>
    `${noteName(note.pitch)}${inScale(note.pitch, score.scale) ? "" : ", outside the scale"}, ${placeOf(note.beat, beatsPerBar).toLowerCase()}, ${beats(note.length)} long`;
  function say(all: readonly WrittenNote[], which: Chosen) {
    const lead = edits.leadOf(all, which);
    if (lead) setSaid(which.size === 1 ? describe(lead) : `${count(which.size)}, first ${describe(lead)}`);
  }

  /** Only the newest note is played, so a quick move does not leave a queue behind. */
  const newest = useRef(0);
  function hear(note: WrittenNote) {
    const mine = ++newest.current;
    const clock = clockOf(score.tempo);
    const seconds = clock.timeAt(note.beat + note.length) - clock.timeAt(note.beat);
    // The other notes do not matter for this one, and there can be thousands.
    const alone = { ...part, notes: [] };
    void client
      .note({
        name: part.sound,
        sound: score.sounds[part.sound]!,
        ...{ pitch: note.pitch, velocity: note.strength, hold: Math.min(2, seconds) },
        score: { ...score, parts: [alone] },
      })
      .then(({ samples }) => {
        if (samples && mine === newest.current) return player.audition(samples);
      })
      // The notes are also seen, and Play explains a browser that cannot play.
      .catch(() => undefined);
  }

  /** Writes a change into the song, and chooses the notes that it was about. */
  function commit(change: NoteChange, step: string | null = null): string | null {
    // Read again: the song may be newer than this page.
    const now = doc.score.parts[index]!.notes ?? [];
    const problem = doc.edit((text) => edits.editNotes(text, index, now, change), step);
    setRefused(problem);
    if (problem) return problem;
    const next = doc.score.parts[index]!.notes!;
    if (change.remove) {
      setPicked(NONE);
      setSaid(`${count(change.remove.size)} removed.`);
      return null;
    }
    const about: Chosen = change.add
      ? new Set(change.add.map((_, i) => now.length + i))
      : new Set(change.change!.keys());
    setPicked(about);
    say(next, about);
    const lead = edits.leadOf(next, about)!;
    setLength(lead.length);
    setCursor({ beat: Math.min(afterOf(lead), lastLine), pitch: lead.pitch });
    return null;
  }
  const afterOf = (note: WrittenNote) =>
    edits.tidy(Math.ceil((note.beat + note.length) / grid - 1e-5) * grid);
  const lastLine = Math.max(0, edits.nextLine(end, grid, -1));

  /** Ends a held key. */
  function release() {
    const now = held.current;
    held.current = null;
    if (!now) return;
    setDraft(null);
    commit(now.change, now.step);
  }
  function cancel() {
    drag.current = null;
    setDraft(null);
    setFrame(null);
  }

  function copy() {
    if (!chosen.size) return;
    const copies = edits.copiesOf(notes, chosen, end);
    if (!copies) return setRefused("There is no room after these notes. Make the song longer first.");
    commit({ add: copies });
  }
  const remove = () => void (chosen.size && commit({ remove: chosen }));
  function chooseAll() {
    const all = new Set(notes.keys());
    setPicked(all);
    say(notes, all);
  }

  // --- The mouse, a pen and touch ---

  const spotOf = (event: { clientX: number; clientY: number }): Spot => {
    const element = view.current!;
    const box = element.getBoundingClientRect();
    const y = event.clientY - box.top - element.clientTop + element.scrollTop - RULER;
    return {
      beat: (event.clientX - box.left - element.clientLeft + element.scrollLeft - NAMES) / size,
      pitch: Math.min(127, Math.max(0, 127 - Math.floor(y / ROW))),
    };
  };

  function grab(event: PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    // The view itself is its scroll bars.
    if (event.button !== 0 || target === view.current) return;
    const from = spotOf(event);
    if (target.closest(".note-ruler")) {
      if (sound) player.seek(timeAt(sound, Math.min(end, Math.max(0, from.beat))));
      return;
    }
    if (target.closest(".note-names")) return hear({ beat: 0, pitch: from.pitch, length: 1, strength: 0.8 });
    release();
    const place = target.closest<HTMLElement>("[data-note]")?.dataset.note;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (place !== undefined) {
      const at = Number(place);
      const note = notes[at]!;
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        const next = new Set(chosen);
        if (!next.delete(at)) next.add(at);
        setPicked(next);
        return say(notes, next);
      }
      const box = target.getBoundingClientRect();
      const isEnd = box.right - event.clientX < Math.min(HANDLE, box.width / 3);
      const own = chosen.has(at) ? chosen : new Set([at]);
      setPicked(own);
      say(notes, own);
      hear(note);
      drag.current = { kind: isEnd ? "stretch" : "move", from, notes, chosen: own, note };
      return;
    }
    const kind = event.shiftKey ? "choose" : "draw";
    const beat = edits.tidy(Math.floor(from.beat / grid + 1e-5) * grid);
    const note = { beat, pitch: from.pitch, length: length ?? grid, strength: 0.8 };
    if (kind === "draw") {
      if (beat >= end - 1e-6) return setRefused("The song ends before this place.");
      setRefused(null);
      setPicked(NONE);
      setDraft({ add: [note] });
      hear(note);
    }
    drag.current = { kind, from, notes, chosen, note };
  }

  function pull(event: PointerEvent) {
    const now = drag.current;
    if (!now) return;
    const { kind, from, note } = now;
    const to = spotOf(event);
    const moved = to.beat - from.beat;
    if (kind === "choose") {
      setFrame({ from, to });
      const [left, right] = [Math.min(from.beat, to.beat), Math.max(from.beat, to.beat)];
      const [low, high] = [Math.min(from.pitch, to.pitch), Math.max(from.pitch, to.pitch)];
      const inside = [...now.notes.entries()].filter(
        ([, n]) => n.beat < right && n.beat + n.length > left && n.pitch >= low && n.pitch <= high,
      );
      return setPicked(new Set([...now.chosen, ...inside.map(([i]) => i)]));
    }
    if (kind === "draw") {
      // A click without a move keeps the length of the last note.
      if (Math.abs(moved) * size < 4 && draft?.add?.[0]!.length === note.length) return;
      const cells = Math.max(1, Math.ceil((to.beat - note.beat) / grid - 1e-5));
      return setDraft({ add: [{ ...note, length: edits.tidy(cells * grid) }] });
    }
    /** To the closest line of the grid. A small move does not pull a note that lies between two lines. */
    const by = (place: number) => (Math.abs(moved) < grid / 2 ? 0 : edits.snap(place + moved, grid) - place);
    const change =
      kind === "stretch"
        ? edits.stretchNotes(now.notes, now.chosen, by(note.beat + note.length), grid)
        : edits.moveNotes(
            now.notes,
            now.chosen,
            { beats: by(note.beat), pitch: to.pitch - from.pitch },
            grid,
            end,
          );
    const isSame = [...change].every(([i, next]) => {
      const old = now.notes[i]!;
      return next.beat === old.beat && next.pitch === old.pitch && next.length === old.length;
    });
    const at = now.notes.indexOf(note);
    const before = (draft?.change?.get(at) ?? note).pitch;
    setDraft(isSame ? null : { change });
    const next = change.get(at)!;
    if (next.pitch !== before) hear(next);
  }

  function drop() {
    const now = drag.current;
    const change = draft;
    cancel();
    if (now?.kind === "choose") say(notes, chosen);
    else if (now && change) commit(change);
  }

  // --- The keyboard ---

  function show({ beat, pitch }: Spot) {
    const element = view.current!;
    const [x, y] = [xOf(beat), yOf(pitch)];
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = element;
    if (x < scrollLeft + NAMES || x > scrollLeft + clientWidth - size)
      element.scrollLeft = x - clientWidth / 3;
    if (y < scrollTop + RULER || y > scrollTop + clientHeight - ROW) element.scrollTop = y - clientHeight / 2;
  }

  function arrow(event: KeyboardEvent, right: number, up: number) {
    if (!chosen.size) {
      const next = {
        beat: right ? Math.min(lastLine, Math.max(0, edits.nextLine(cursor.beat, grid, right))) : cursor.beat,
        pitch: Math.min(127, Math.max(0, cursor.pitch + up * (event.shiftKey ? 12 : 1))),
      };
      setCursor(next);
      setSaid(`${noteName(next.pitch)}, ${placeOf(next.beat, beatsPerBar).toLowerCase()}`);
      return show(next);
    }
    const now = held.current ? edits.changedNotes(notes, held.current.change) : notes;
    const lead = edits.leadOf(now, chosen)!;
    const line = (place: number) => (right ? edits.nextLine(place, grid, right) - place : 0);
    const change =
      event.shiftKey && right
        ? edits.stretchNotes(now, chosen, line(lead.beat + lead.length), grid)
        : edits.moveNotes(
            now,
            chosen,
            { beats: line(lead.beat), pitch: up * (event.shiftKey ? 12 : 1) },
            grid,
            end,
          );
    const next = edits.changedNotes(now, { change });
    const moved = edits.leadOf(next, chosen)!;
    show(moved);
    if (up || !event.repeat) hear(moved);
    if (!event.repeat) {
      const step = `note ${++steps}`;
      pressed.current = step;
      return void commit({ change }, step);
    }
    held.current = { change: { change }, step: pressed.current };
    setDraft({ change });
  }
  const pressed = useRef("");

  /** Chooses the note after or before the chosen ones, or the cursor. */
  function next(step: number, adds: boolean) {
    const order = edits.inOrder(notes);
    const own = order.flatMap((i, at) => (chosen.has(i) ? [at] : []));
    const free = order.findIndex((i) => notes[i]!.beat >= cursor.beat - 1e-6);
    const from = own.length ? (step > 0 ? own.at(-1)! : own[0]!) + step : step > 0 ? free : free - 1;
    const found = order[from] ?? (own.length ? undefined : order.at(step > 0 ? 0 : -1));
    if (found === undefined) return;
    const which = new Set(adds ? [...chosen, found] : [found]);
    setPicked(which);
    const note = notes[found]!;
    setSaid(describe(note));
    setCursor({ beat: Math.min(lastLine, note.beat), pitch: note.pitch });
    show(note);
    hear(note);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.altKey) return;
    if (!event.repeat) release();
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.ctrlKey || event.metaKey) {
      if (key !== "a") return;
      event.preventDefault();
      return chooseAll();
    }
    const act = {
      ArrowLeft: () => arrow(event, -1, 0),
      ArrowRight: () => arrow(event, 1, 0),
      ArrowUp: () => arrow(event, 0, 1),
      ArrowDown: () => arrow(event, 0, -1),
      Enter: () => {
        const note = { ...cursor, length: length ?? grid, strength: 0.8 };
        if (!commit({ add: [note] })) hear(note);
      },
      n: () => next(1, event.shiftKey),
      p: () => next(-1, event.shiftKey),
      d: copy,
      Delete: remove,
      Backspace: remove,
      Escape: () => {
        cancel();
        setPicked(NONE);
        setSaid("No note is chosen.");
      },
    }[key];
    if (!act || (event.repeat && key === "Enter")) return;
    event.preventDefault();
    act();
  }

  const lead = edits.leadOf(notes, chosen);
  const outside = notes.filter((note) => !inScale(note.pitch, score.scale)).length;
  const past = edits.notesPast(part, end);
  const set = (change: (note: WrittenNote) => WrittenNote) => (drag: string | null) =>
    commit({ change: new Map([...chosen].map((i) => [i, change(notes[i]!)])) }, drag);
  const from = (seen.left - NAMES) / size - 1;
  const to = (seen.left + seen.width) / size + 1;
  const bars = Math.ceil((width - NAMES) / size / beatsPerBar);
  /** Lines closer than this would be one grey area. */
  const lines = [beatsPerBar, 1, grid].map((step) => (step * size < 6 ? 0 : step * size));
  const barsApart = Math.max(1, 2 ** Math.ceil(Math.log2(34 / (beatsPerBar * size))));

  return (
    <div data-testid="note-editor">
      <p className="muted" data-testid="notes-summary">
        {count(notes.length)} written by hand
        {outside ? `, ${outside.toLocaleString("en")} outside the scale` : ""}.
        {past ? ` ${count(past)} after the end of the song ${past === 1 ? "is" : "are"} not heard.` : ""}
      </p>
      <div className="timeline-actions">
        <button
          type="button"
          disabled={size <= ZOOM.least}
          onClick={() => setSize(size / ZOOM.step)}
          aria-label="Zoom out of the notes"
        >
          Zoom out
        </button>
        <button
          type="button"
          disabled={size >= ZOOM.most}
          onClick={() => setSize(size * ZOOM.step)}
          aria-label="Zoom into the notes"
        >
          Zoom in
        </button>
        <button type="button" disabled={!notes.length} onClick={chooseAll}>
          Choose all notes
        </button>
        <button type="button" disabled={!lead} onClick={copy}>
          Copy notes
        </button>
        <button type="button" disabled={!lead} onClick={remove}>
          Remove notes
        </button>
        <button type="button" onClick={() => setAsking(true)}>
          Go back to the rules
        </button>
      </div>
      <div
        ref={view}
        className="note-view"
        tabIndex={0}
        role="application"
        aria-label={`Notes of ${part.id}`}
        aria-describedby="note-keys"
        onPointerDown={grab}
        onPointerMove={pull}
        onPointerUp={drop}
        onPointerCancel={cancel}
        onKeyDown={onKeyDown}
        onKeyUp={release}
        onBlur={release}
      >
        <div className="note-space" style={{ width, height }}>
          <div className="note-ruler" data-testid="note-ruler">
            {Array.from({ length: Math.ceil(bars / barsApart) }, (_, i) => i * barsApart).map((bar) => (
              <span key={bar} style={{ left: xOf(bar * beatsPerBar) + 4 }}>
                {bar + 1}
              </span>
            ))}
          </div>
          <div className="note-names" aria-hidden="true">
            {PITCHES.map((pitch) => (
              <span
                key={pitch}
                data-in={inScale(pitch, score.scale) || undefined}
                data-root={(pitch - score.scale.root) % 12 === 0 || undefined}
              >
                {noteName(pitch)}
              </span>
            ))}
          </div>
          <div className="note-rows" aria-hidden="true">
            {PITCHES.map((pitch) => (
              <div key={pitch} data-in={inScale(pitch, score.scale) || undefined} />
            ))}
          </div>
          <div
            className="note-lines"
            style={{
              backgroundImage: lines
                .flatMap((step, i) => {
                  const strength = [100, 45, 18][i];
                  const colour = `color-mix(in srgb, var(--border-strong) ${strength}%, transparent)`;
                  return step ? [`linear-gradient(90deg, ${colour} 1px, transparent 1px)`] : [];
                })
                .join(", "),
              backgroundSize: lines.flatMap((step) => (step ? [`${step}px 100%`] : [])).join(", "),
            }}
          />
          {shown.map((note, i) =>
            note.beat < to && note.beat + note.length > from ? (
              <div
                key={i}
                className="note"
                data-testid="note"
                data-note={i}
                data-name={noteName(note.pitch)}
                data-chosen={chosen.has(i) || i >= notes.length || undefined}
                data-outside={!inScale(note.pitch, score.scale) || undefined}
                title={describe(note)}
                style={{
                  left: xOf(note.beat),
                  top: yOf(note.pitch),
                  width: Math.max(4, note.length * size - 1),
                  // How hard it is played.
                  ["--strength" as string]: `${35 + 65 * note.strength}%`,
                }}
              />
            ) : null,
          )}
          <div
            className="note-cursor"
            style={{ left: xOf(cursor.beat), top: yOf(cursor.pitch), width: Math.max(4, grid * size) }}
          />
          {frame ? (
            <div
              className="note-frame"
              style={{
                left: xOf(Math.min(frame.from.beat, frame.to.beat)),
                top: yOf(Math.max(frame.from.pitch, frame.to.pitch)),
                width: Math.abs(frame.to.beat - frame.from.beat) * size,
                height: (Math.abs(frame.to.pitch - frame.from.pitch) + 1) * ROW,
              }}
            />
          ) : null}
          {Math.ceil(last) > end ? (
            <div className="track-end" style={{ left: xOf(end), width: (Math.ceil(last) - end) * size }} />
          ) : null}
          <NoteMarker player={player} size={size} view={view} isDragging={() => drag.current !== null} />
        </div>
      </div>
      <p className="sr-only" role="status" data-testid="notes-said">
        {said}
      </p>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      <fieldset className="song-settings">
        <legend>{chosen.size > 1 ? `${count(chosen.size)} chosen` : "Note"}</legend>
        <ChoiceField
          label="Grid"
          hint="Notes start and end on its lines."
          value={gridName}
          options={GRIDS}
          onChange={setGridName}
        />
        {lead ? (
          <>
            {chosen.size === 1 ? (
              <>
                <TextField
                  label="Note name"
                  hint={inScale(lead.pitch, score.scale) ? "Such as C4 or Bb3." : "It is outside the scale."}
                  value={noteName(lead.pitch)}
                  onChange={(text) => {
                    const pitch = parseNote(text.trim());
                    if (pitch === null) return "Use a note and its octave, such as C4 or Bb3.";
                    return set((note) => ({ ...note, pitch }))(null);
                  }}
                />
                <NumberField
                  label="Starts on beat"
                  hint={placeOf(lead.beat, beatsPerBar)}
                  value={lead.beat + 1}
                  limit={{ min: 1, max: edits.tidy(end + 1), why: `Use a beat from 1 to ${beats(end)}.` }}
                  onChange={(beat) => set((note) => ({ ...note, beat: edits.tidy(beat - 1) }))(null)}
                />
                <NumberField
                  label="Lasts"
                  unit="beats"
                  value={lead.length}
                  onChange={(length) => set((note) => ({ ...note, length }))(null)}
                />
              </>
            ) : null}
            <NumberField
              label="Strength"
              hint={chosen.size > 1 ? "How hard all of them are played." : "How hard the note is played."}
              value={lead.strength}
              slider={{ min: 0, max: 1, step: 0.05 }}
              onChange={(strength, drag) =>
                commit({ change: edits.strengthen(notes, chosen, strength) }, drag ?? null)
              }
            />
          </>
        ) : (
          <p className="muted">Choose a note to change it, or press an empty place to draw one.</p>
        )}
      </fieldset>
      <details>
        <summary>Keys for notes</summary>
        <p className="muted" id="note-keys">
          N and P choose the next and the previous note, and with Shift they add it to the chosen ones. Arrows
          move the chosen notes, with Shift by an octave. Shift with Left and Right makes them shorter or
          longer. D copies them and Delete removes them. Escape lets go of them: then the arrows move the
          cursor, and Enter puts a note there. With the mouse, press an empty place to draw a note, drag notes
          or their ends, and hold Shift to choose several.
        </p>
      </details>
      {asking ? (
        <BackToRules
          notes={notes.length}
          onKeep={() => setAsking(false)}
          onRules={() => {
            setAsking(false);
            setRefused(doc.edit((text) => edits.backToRules(text, index)));
          }}
        />
      ) : null}
    </div>
  );
}

/** Where the song is now. Only this moves while it plays. */
function NoteMarker({
  player,
  size,
  view,
  isDragging,
}: {
  player: Player;
  size: number;
  view: React.RefObject<HTMLDivElement | null>;
  isDragging: () => boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      const { sound } = player;
      const isPlaying = player.state === "playing";
      const at = NAMES + (sound ? beatsOf(sound)(player.position) : 0) * size;
      if (marker.current) marker.current.style.transform = `translateX(${at}px)`;
      const scroller = view.current;
      if (isPlaying && scroller && !isDragging()) {
        const { scrollLeft, clientWidth } = scroller;
        if (at < scrollLeft + NAMES || at > scrollLeft + clientWidth) scroller.scrollLeft = at - NAMES * 2;
      }
      if (isPlaying) frame = requestAnimationFrame(show);
    };
    const stop = player.subscribe(show);
    show();
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  });
  return <div ref={marker} className="pattern-marker" />;
}

function BackToRules({ notes, onKeep, onRules }: { notes: number; onKeep: () => void; onRules: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="rules-title" onClose={onKeep}>
      <h2 id="rules-title">Go back to the rules?</h2>
      <p>
        The part plays its rhythm and melody rules again. {count(notes)} written by hand{" "}
        {notes === 1 ? "goes" : "go"} away. You can undo it.
      </p>
      <div className="song-choice">
        <button type="button" className="primary" onClick={onRules}>
          Use the rules
        </button>
        <button type="button" onClick={onKeep}>
          Keep the notes
        </button>
      </div>
    </dialog>
  );
}
