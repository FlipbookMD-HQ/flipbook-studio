import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { PartAudio, Score } from "@flipbook-md/score/browser";
import { AddRecording } from "./AddRecording";
import { WAVE_RATE } from "./audio-files";
import * as arrange from "./blocks";
import type { SongEdits } from "./document";
import { NumberField, TextField } from "./fields";
import { type LinkedChange, LinkedPart, type PartLinks } from "./LinkedPart";
import { addPart, copyPart, freeId, removePart, renamePart, renameProblem } from "./parts";
import { placeOf } from "./Pattern";
import { beatsOf, type Player, timeAt } from "./player";
import {
  lengthOf,
  moveRecording,
  recordedPart,
  type Recordings,
  setRecording,
  spanOf,
  trimRecording,
} from "./recording";
import { RecordingFields } from "./RecordingFields";
import { addPoint, bpmAt, clockOf, freeBeat, rangeOf, removePoint, setPoint, type TempoRange } from "./tempo";
import { describePoint, heightOf, TEMPO, type TempoEdits, TempoFields, TempoPoints } from "./TempoLine";

/** Pixels. The styles use the same sizes. */
const RULER = 26;
/** US-83: the parts start below the ruler and the tempo line. */
const TOP = RULER + TEMPO;
const TRACK = 52;
const HANDLE = 8;
/** The widest beat. */
const MOST_ZOOM = 96;
const ZOOM_STEP = 1.5;

const WRITTEN =
  "The notes of this part are written by hand, so it has no blocks. Move the notes, or go back to the rules first.";
const RECORDED = "This part plays a recording once, so it has no other blocks. Copy the part instead.";

/** Where a part is on the timeline. */
const shownBlocks = (part: Score["parts"][number], tempo: Score["tempo"], known: Recordings, last: number) =>
  recordedPart(part)
    ? [spanOf(part.audio, tempo, lengthOf(part.audio, known), last)]
    : arrange.blocksOf(part);

const beats = (count: number) => {
  const short = Math.round(count * 100) / 100;
  return `${short} ${short === 1 ? "beat" : "beats"}`;
};
/** Bars with a number, so that the numbers never touch. */
export const barStep = (barWidth: number) => {
  let step = 1;
  while (barWidth * step < 34) step *= 2;
  return step;
};

/** US-65: every part on its own track, and the blocks where it plays. */
export function Timeline({
  id: songId,
  doc,
  score,
  recordings,
  index,
  onSelect,
  player,
  readOnly,
  links = null,
}: {
  /** The song's. */
  id: string;
  doc: SongEdits;
  score: Score;
  /** US-66: what is known about the files that parts play. */
  recordings: Recordings;
  /** The chosen part. */
  index: number;
  onSelect: (id: string) => void;
  player: Player;
  readOnly: boolean;
  /** US-86: the scenes that follow this song, if any. */
  links?: PartLinks | null;
}) {
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  const endBeat = sound?.endBeat ?? arrange.guessEnd(score);
  const last = arrange.lastBeat(endBeat);
  const { beatsPerBar } = score;
  const part = score.parts[index]!;
  const blocks = shownBlocks(part, score.tempo, recordings, last);
  // The block of another part does not count any more.
  const [chosen, setChosen] = useState({ part: part.id, block: 0 });
  const at = chosen.part === part.id ? Math.min(chosen.block, blocks.length - 1) : 0;
  const block = blocks[at]!;
  const [refused, setRefused] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(false);
  const [linked, setLinked] = useState<LinkedChange | null>(null);

  /** The chosen tempo, if any. */
  const [tempoAt, setTempoAt] = useState<number | null>(null);
  const point = tempoAt !== null && tempoAt < score.tempo.length ? tempoAt : null;
  const sayTempo = (i: number) => setSaid(describePoint(doc.score.tempo, i, doc.score.beatsPerBar));
  const tempo: TempoEdits = {
    set(i, change, step) {
      const problem = doc.edit((text, score) => setPoint(text, score.tempo, i, change), step ?? null);
      setRefused(problem);
      if (!problem) sayTempo(i);
      return problem;
    },
    remove(i) {
      const problem = doc.edit((text) => removePoint(text, i));
      setRefused(problem);
      if (problem) return problem;
      setTempoAt(i - 1);
      sayTempo(i - 1);
      return null;
    },
    refuse: setRefused,
  };
  function addTempo(wanted: number) {
    const beat = freeBeat(score.tempo, wanted, beatsPerBar, last);
    if (beat === null)
      return setRefused(
        "There is no room for a tempo change from there on. Move the marker to an earlier beat.",
      );
    let index = 0;
    const problem = doc.edit((text, { tempo }) => {
      const added = addPoint(text, tempo, beat);
      index = added.index;
      return added.text;
    });
    setRefused(problem);
    if (problem) return;
    setTempoAt(index);
    sayTempo(index);
  }

  const describe = (id: string, all: arrange.Block[], i: number) => {
    const { from, to } = all[i]!;
    if (score.parts.some((part) => part.id === id && part.notes)) return `${id}: notes written by hand`;
    const known = score.parts.find((part) => part.id === id);
    if (known?.audio)
      return `${id}: recording, ${beats((to ?? last) - from)} from ${placeOf(from, beatsPerBar).toLowerCase()}`;
    const which = all.length > 1 ? `${id}, block ${i + 1} of ${all.length}` : id;
    return `${which}: ${beats((to ?? Math.max(last, from)) - from)} from ${placeOf(from, beatsPerBar).toLowerCase()}`;
  };
  const choose = (p: number, block: number) => {
    const { id } = score.parts[p]!;
    setChosen({ part: id, block });
    if (id !== part.id) onSelect(id);
  };

  /** US-66: moves or cuts a recording, and says where it is now. */
  function changeRecording(p: number, next: PartAudio, drag: string | null = null) {
    const problem = doc.edit((text, { parts }) => setRecording(text, p, parts[p]!.audio!, next), drag);
    setRefused(problem);
    if (problem) return problem;
    const { tempo, parts } = doc.score;
    const { id } = parts[p]!;
    setChosen({ part: id, block: 0 });
    setSaid(describe(id, [spanOf(next, tempo, lengthOf(next, recordings), last)], 0));
    return null;
  }

  /** Uses a new list of blocks for a part, and says where the block is now. */
  function change(p: number, next: arrange.Block[], block: number, drag: string | null = null) {
    // Read again: during a drag, the song may be newer than this page.
    const now = doc.score.parts[p]!;
    if (now.notes) {
      setRefused(WRITTEN);
      return WRITTEN;
    }
    const problem = doc.edit((text) => arrange.setBlocks(text, p, next, last), drag);
    setRefused(problem);
    if (problem) return problem;
    setChosen({ part: now.id, block });
    setSaid(describe(now.id, next, block));
    return null;
  }
  function add(p: number, length: number, after: number) {
    if (score.parts[p]!.notes) return setRefused(WRITTEN);
    if (score.parts[p]!.audio) return setRefused(RECORDED);
    const found = arrange.addBlock(arrange.blocksOf(score.parts[p]!), length, after, last);
    if (!found) return setRefused("There is no room for another block. Make one shorter first.");
    change(p, found.blocks, found.index);
    if (p !== index) onSelect(score.parts[p]!.id);
  }
  function remove(p: number, i: number) {
    const all = arrange.blocksOf(score.parts[p]!);
    if (all.length === 1) return setAsking(true);
    change(p, all.toSpliced(i, 1), Math.max(0, i - 1));
  }

  function onKeyDown(event: KeyboardEvent, p: number, i: number) {
    if (readOnly || event.ctrlKey || event.metaKey) return;
    const all = shownBlocks(score.parts[p]!, score.tempo, recordings, last);
    const { from, to } = all[i]!;
    const { audio } = score.parts[p]!;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step) {
      event.preventDefault();
      // From an edge between two beats, the next beat is the nearest one in that direction.
      const next = (beat: number) => (step < 0 ? Math.ceil(beat) : Math.floor(beat)) + step;
      if (audio) {
        const length = lengthOf(audio, recordings);
        const cut = (edge: arrange.Edge, beat: number) =>
          trimRecording(audio, edge, next(beat), score.tempo, length);
        const cutTo = event.shiftKey ? cut("to", to ?? last) : event.altKey ? cut("from", from) : null;
        return void changeRecording(p, cutTo ?? moveRecording(audio, next(from), last));
      }
      const moved = event.shiftKey
        ? arrange.resizeBlock(all, i, "to", next(to ?? last), last)
        : event.altKey
          ? arrange.resizeBlock(all, i, "from", next(from), last)
          : arrange.moveBlock(all, i, next(from), last);
      change(p, moved, i);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      choose(p, i);
      remove(p, i);
    }
  }

  /** The name field and the question of US-86 show a problem themselves. */
  function perform(edit: () => string | null, next: string) {
    const problem = edit();
    if (problem) return problem;
    setRefused(null);
    onSelect(next);
    return null;
  }
  const act = (edit: () => string | null, next: string) => setRefused(perform(edit, next));
  const create = () => {
    const id = freeId(score, "part");
    act(() => doc.edit((text, score) => addPart(text, score, id)), id);
  };
  const copy = () => {
    const id = freeId(score, part.id);
    act(() => doc.edit((text) => copyPart(text, index, id)), id);
  };
  const next = score.parts[index + 1] ?? score.parts[index - 1];
  const dropFromSong = () => doc.edit((text) => removePart(text, index));
  const drop = () => {
    if (!next) return;
    const uses = links?.usesOf(part.id);
    if (uses) setLinked({ id: part.id, to: null, uses });
    else act(dropFromSong, next.id);
  };
  const renameInSong = (to: string) =>
    perform(() => doc.edit((text, score) => renamePart(text, score, index, to)), to);
  function rename(to: string) {
    const uses = to === part.id ? null : links?.usesOf(part.id);
    if (!uses) return renameInSong(to);
    // A name that cannot be used is no reason to ask.
    let problem: string | null = null;
    doc.edit((text, score) => {
      problem = renameProblem(text, score, index, to);
      return text;
    });
    if (!problem) setLinked({ id: part.id, to, uses });
    return problem;
  }
  /** Closes the question when it was answered. */
  const answered = (problem: string | null) => {
    if (!problem) setLinked(null);
    return problem;
  };
  const only = score.parts.length === 1;
  const before = at ? (blocks[at - 1]!.to ?? last) : 0;
  const after = blocks[at + 1]?.from ?? Math.max(last, block.to ?? last);
  const end = block.to ?? Math.max(last, block.from + 1);

  return (
    <section aria-labelledby="timeline-title" className="timeline" data-testid="timeline">
      <h2 id="timeline-title">Timeline</h2>
      <Tracks
        {...{ score, recordings, index, last, endBeat, player, readOnly, choose, onKeyDown, describe }}
        chosen={at}
        {...{ tempo, point }}
        onPoint={setTempoAt}
        onAddTempo={addTempo}
        onDrag={change}
        onDragRecording={changeRecording}
        onAdd={(p, beat) => {
          if (beat >= last) return;
          // Here and nowhere else, so shorter when the next block is close.
          const next = arrange.blocksOf(score.parts[p]!).find((block) => block.from > beat);
          add(p, Math.min(beatsPerBar, (next?.from ?? last) - beat), beat);
        }}
      />
      <p className="sr-only" role="status" data-testid="timeline-said">
        {said}
      </p>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      {point === null ? null : <TempoFields {...{ score, readOnly }} index={point} edits={tempo} />}
      <fieldset className="song-settings" disabled={readOnly}>
        <legend>
          {part.notes || part.audio ? part.id : `${part.id}, block ${at + 1} of ${blocks.length}`}
        </legend>
        {part.audio ? (
          <RecordingFields
            {...{ score, recordings }}
            id={part.id}
            audio={part.audio}
            onChange={(next) => changeRecording(index, next)}
          />
        ) : part.notes ? null : (
          <>
            <NumberField
              key={`first ${part.id} ${at}`}
              label="First beat"
              hint={placeOf(block.from, beatsPerBar)}
              value={block.from + 1}
              limit={{
                min: before + 1,
                max: Math.max(end, block.from + 1),
                why: `Use a beat from ${before + 1} to ${end}.`,
              }}
              onChange={(beat) => change(index, arrange.resizeBlock(blocks, at, "from", beat - 1, last), at)}
            />
            <NumberField
              key={`last ${part.id} ${at}`}
              label="Last beat"
              hint={
                block.to === null
                  ? "Plays until the song ends."
                  : `Ends before ${placeOf(end, beatsPerBar).toLowerCase()}`
              }
              value={end}
              limit={{
                min: Math.min(end, block.from + 1),
                max: after,
                why: `Use a beat from ${block.from + 1} to ${after}.`,
              }}
              onChange={(beat) => change(index, arrange.resizeBlock(blocks, at, "to", beat, last), at)}
            />
            <div className="field">
              <span>Blocks</span>
              <div className="timeline-actions">
                <button type="button" onClick={() => add(index, beatsPerBar, block.to ?? last)}>
                  Add a block
                </button>
                <button type="button" onClick={() => add(index, end - block.from, block.to ?? last)}>
                  Copy block
                </button>
                <button type="button" onClick={() => remove(index, at)}>
                  Remove block
                </button>
              </div>
              <small className="hint">The part starts its phrase again in every block.</small>
            </div>
          </>
        )}
        <TextField
          key={`name of ${part.id}`}
          label="Part name"
          value={part.id}
          onChange={(typed) => rename(typed.trim())}
        />
        <div className="field">
          <span>Parts</span>
          <div className="timeline-actions">
            <button type="button" onClick={create}>
              Add a part
            </button>
            {readOnly ? null : (
              <AddRecording
                {...{ id: songId, doc }}
                beatNow={() => {
                  const { sound } = player;
                  const beat = sound ? Math.round(beatsOf(sound)(player.position)) : 0;
                  return beat < last ? beat : 0;
                }}
                onAdded={onSelect}
                onProblem={setRefused}
              />
            )}
            <button type="button" onClick={copy}>
              Copy part
            </button>
            <button type="button" disabled={only} onClick={drop}>
              Remove part
            </button>
          </div>
          <small className="hint">
            {only
              ? "A song needs at least one part."
              : `A copy plays the same ${part.audio ? "recording" : "notes"} until you change it.`}
          </small>
        </div>
      </fieldset>
      <details>
        <summary>Keys for a tempo</summary>
        <p className="muted">
          Up and Down make it faster or slower by one, and with Shift by ten. Left and Right move it by a
          beat, and with Shift by a bar. Delete removes it. With the mouse, drag it up, down or sideways, and
          double-click an empty place on the line to add one.
        </p>
      </details>
      <details>
        <summary>Keys for a block</summary>
        <p className="muted">
          Left and Right move it by a beat. With Shift they move its end, and with Alt its start. Delete
          removes it. With the mouse, drag the block or its edges, and double-click an empty place to add one.
          For a recording, the same keys move and cut it.
        </p>
      </details>
      {asking ? (
        <LastBlock
          id={part.id}
          only={only}
          onKeep={() => setAsking(false)}
          onRemove={() => {
            setAsking(false);
            drop();
          }}
        />
      ) : null}
      {linked && links ? (
        <LinkedPart
          change={linked}
          onBoth={() => {
            const { id, to } = linked;
            return answered(
              to === null
                ? perform(() => links.remove(id), next!.id)
                : perform(() => links.rename(id, to), to),
            );
          }}
          onSong={() =>
            answered(linked.to === null ? perform(dropFromSong, next!.id) : renameInSong(linked.to))
          }
          onKeep={() => setLinked(null)}
        />
      ) : null}
    </section>
  );
}

function LastBlock({
  id,
  only,
  onKeep,
  onRemove,
}: {
  id: string;
  only: boolean;
  onKeep: () => void;
  onRemove: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="last-block-title" onClose={onKeep}>
      <h2 id="last-block-title">This is the last block of {id}</h2>
      <p>
        {only
          ? "A song needs at least one part, and a part needs at least one block."
          : "A part without blocks is never heard. Do you want to remove the whole part? You can undo it."}
      </p>
      <div className="song-choice">
        {only ? null : (
          <button type="button" className="primary" onClick={onRemove}>
            Remove {id}
          </button>
        )}
        <button type="button" onClick={onKeep}>
          Keep it
        </button>
      </div>
    </dialog>
  );
}

/** The name of a drag, so that Undo takes it back whole. */
let drags = 0;
interface Drag {
  name: string;
  part: number;
  block: number;
  /** What moves: one edge, or everything. */
  edge: arrange.Edge | null;
  /** The blocks and the beat where the drag began. */
  blocks: arrange.Block[];
  beat: number;
  /** US-66: the recording as it was then. */
  audio: PartAudio | undefined;
}

function Tracks({
  score,
  recordings,
  index,
  chosen,
  last,
  endBeat,
  player,
  readOnly,
  choose,
  onKeyDown,
  onDrag,
  onDragRecording,
  onAdd,
  describe,
  tempo,
  point,
  onPoint,
  onAddTempo,
}: {
  score: Score;
  recordings: Recordings;
  index: number;
  /** The chosen block of the chosen part. */
  chosen: number;
  last: number;
  endBeat: number;
  player: Player;
  readOnly: boolean;
  choose: (part: number, block: number) => void;
  onKeyDown: (event: KeyboardEvent, part: number, block: number) => void;
  onDrag: (part: number, blocks: arrange.Block[], block: number, drag: string) => void;
  onDragRecording: (part: number, audio: PartAudio, drag: string) => void;
  onAdd: (part: number, beat: number) => void;
  describe: (id: string, blocks: arrange.Block[], index: number) => string;
  tempo: TempoEdits;
  /** The chosen tempo. */
  point: number | null;
  onPoint: (i: number) => void;
  onAddTempo: (beat: number) => void;
}) {
  const { parts, beatsPerBar } = score;
  const view = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [room, setRoom] = useState(0);
  /** How many times wider than the whole song in view. */
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom(Math.floor(entry!.contentRect.width)));
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);
  // A block can lie past the end after the song got shorter. It must stay within reach.
  const all = Math.max(
    last,
    ...parts.flatMap((part) => arrange.blocksOf(part).map((b) => b.to ?? b.from + 1)),
    score.tempo.at(-1)!.beat + 1,
  );
  /** US-83: another tempo gives the song more or fewer beats. The sizes wait for the end of a drag. */
  const [held, setHeld] = useState<{ shown: number; range: TempoRange } | null>(null);
  const { shown, range } = held ?? { shown: all, range: rangeOf(score.tempo) };
  const fit = Math.max(1, room) / shown;
  const mostZoom = Math.max(1, MOST_ZOOM / fit);
  const size = fit * Math.min(zoom, mostZoom);
  const width = shown * size;
  const height = TOP + parts.length * TRACK;

  /** Zooms around the marker when it is in view, and else around the middle. */
  const [center, setCenter] = useState<{ beat: number; x: number } | null>(null);
  function zoomTo(next: number) {
    const { scrollLeft, clientWidth } = view.current!;
    const { sound } = player;
    const marker = sound ? beatsOf(sound)(player.position) * size - scrollLeft : -1;
    const x = marker >= 0 && marker <= clientWidth ? marker : clientWidth / 2;
    setCenter({ beat: (scrollLeft + x) / size, x });
    setZoom(Math.min(mostZoom, Math.max(1, next)));
  }
  useLayoutEffect(() => {
    if (center) view.current!.scrollLeft = center.beat * size - center.x;
    // Only a zoom moves the view, not a wider window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center]);

  const beatOf = (event: { clientX: number }) => {
    const { left } = view.current!.getBoundingClientRect();
    return (event.clientX - left - view.current!.clientLeft + view.current!.scrollLeft) / size;
  };

  function grab(event: PointerEvent<HTMLButtonElement>, part: number, block: number) {
    if (event.button !== 0) return;
    choose(part, block);
    if (readOnly || parts[part]!.notes) return;
    const box = event.currentTarget.getBoundingClientRect();
    const handle = Math.min(HANDLE, box.width / 4);
    const edge =
      event.clientX - box.left < handle ? "from" : box.right - event.clientX < handle ? "to" : null;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      ...{ name: `block ${++drags}`, part, block, edge },
      blocks: shownBlocks(parts[part]!, score.tempo, recordings, last),
      beat: beatOf(event),
      audio: parts[part]!.audio,
    };
  }
  function pull(event: PointerEvent) {
    const now = drag.current;
    if (!now) return;
    const { blocks, block, edge } = now;
    const moved = beatOf(event) - now.beat;
    const { from, to } = blocks[block]!;
    const start = edge === "to" ? (to ?? last) : from;
    // A small move does not pull an edge that lies between two beats.
    const wanted = Math.abs(moved) < 0.5 ? start : start + moved;
    if (now.audio) {
      const { audio } = now;
      const length = lengthOf(audio, recordings);
      const next =
        wanted === start
          ? audio
          : edge
            ? trimRecording(audio, edge, wanted, score.tempo, length)
            : moveRecording(audio, wanted, last);
      if (JSON.stringify(next) !== JSON.stringify(parts[now.part]!.audio))
        onDragRecording(now.part, next, now.name);
      return;
    }
    const next =
      wanted === start
        ? blocks
        : edge
          ? arrange.resizeBlock(blocks, block, edge, wanted, last)
          : arrange.moveBlock(blocks, block, wanted, last);
    const current = arrange.blocksOf(parts[now.part]!);
    if (JSON.stringify(next) !== JSON.stringify(current)) onDrag(now.part, next, block, now.name);
  }

  return (
    <>
      <div className="timeline-actions">
        <button type="button" disabled={zoom <= 1} onClick={() => zoomTo(zoom / ZOOM_STEP)}>
          Zoom out
        </button>
        <button type="button" disabled={zoom >= mostZoom} onClick={() => zoomTo(zoom * ZOOM_STEP)}>
          Zoom in
        </button>
        <button type="button" disabled={zoom <= 1} onClick={() => zoomTo(1)}>
          Whole song
        </button>
        {readOnly ? null : (
          <button
            type="button"
            onClick={() => {
              const { sound } = player;
              onAddTempo(sound ? Math.round(beatsOf(sound)(player.position)) : 0);
            }}
          >
            Add a tempo change
          </button>
        )}
      </div>
      <div className="tracks">
        <div className="track-names">
          <div className="tempo-name">
            <strong>Tempo</strong>
            <span className="muted">
              {score.tempo.length === 1 ? score.tempo[0]!.bpm : `${score.tempo.length} tempos`}
            </span>
          </div>
          <ul aria-label="Parts">
            {parts.map((part, p) => (
              <li key={part.id} data-testid="song-part">
                <button
                  type="button"
                  className="part-button"
                  aria-pressed={p === index}
                  onClick={() => choose(p, 0)}
                >
                  <strong>{part.id}</strong>
                  <span className="muted">
                    {part.audio ? "recording" : part.sound}
                    {part.mute ? " · muted" : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        {/* It scrolls, so the keyboard has to reach it. */}
        <div ref={view} className="track-view" tabIndex={0} role="group" aria-label="Tracks">
          <div className="track-space" style={{ width, height }}>
            {/* The Position slider does the same for the keyboard. */}
            <div
              className="track-ruler"
              data-testid="timeline-ruler"
              onPointerDown={(event) => {
                const { sound } = player;
                if (sound) player.seek(timeAt(sound, Math.min(endBeat, beatOf(event))));
              }}
            />
            <div
              className="tempo-line"
              data-testid="tempo-line"
              onDoubleClick={(event) => {
                if (!(event.target as Element).closest("button") && !readOnly)
                  onAddTempo(Math.floor(beatOf(event)));
              }}
            >
              <TempoPoints
                {...{ score, last, range, size, readOnly, beatOf }}
                chosen={point}
                edits={tempo}
                onChoose={onPoint}
                onHold={(isHeld) => setHeld(isHeld ? { shown, range } : null)}
              />
            </div>
            {parts.map((part, p) => {
              const blocks = shownBlocks(part, score.tempo, recordings, last);
              return (
                <div
                  key={part.id}
                  className="track"
                  data-testid="track"
                  data-chosen={p === index || undefined}
                  style={{ top: TOP + p * TRACK }}
                  onDoubleClick={(event) => {
                    if (event.target === event.currentTarget && !readOnly)
                      onAdd(p, Math.floor(beatOf(event)));
                  }}
                >
                  {blocks.map((block, i) => {
                    const to = block.to ?? Math.max(last, block.from + 1);
                    return (
                      <button
                        key={i}
                        type="button"
                        className="block"
                        data-testid="block"
                        data-muted={part.mute || undefined}
                        data-written={part.notes ? "" : undefined}
                        data-recorded={part.audio ? "" : undefined}
                        aria-label={describe(part.id, blocks, i)}
                        aria-pressed={p === index && i === chosen}
                        style={{ left: block.from * size, width: (to - block.from) * size }}
                        onPointerDown={(event) => grab(event, p, i)}
                        onPointerMove={pull}
                        onPointerUp={() => (drag.current = null)}
                        onPointerCancel={() => (drag.current = null)}
                        onClick={() => choose(p, i)}
                        onKeyDown={(event) => onKeyDown(event, p, i)}
                      />
                    );
                  })}
                </div>
              );
            })}
            {endBeat < shown ? (
              <div className="track-end" style={{ left: endBeat * size, width: (shown - endBeat) * size }} />
            ) : null}
            <Drawing
              {...{ view, player, parts, recordings, last, beatsPerBar, shown, size, height, room }}
              {...{ tempo: score.tempo, low: range.low, high: range.high }}
            />
            <Marker {...{ view, player, size }} isDragging={() => drag.current !== null || held !== null} />
          </div>
        </div>
      </div>
    </>
  );
}

/** Bars, beats and notes. Only the visible piece is drawn, so a long song is as quick as a short one. */
function Drawing({
  view,
  player,
  parts,
  recordings,
  last,
  beatsPerBar,
  shown,
  size,
  height,
  room,
  tempo,
  low,
  high,
}: {
  view: React.RefObject<HTMLDivElement | null>;
  player: Player;
  parts: Score["parts"];
  recordings: Recordings;
  last: number;
  beatsPerBar: number;
  shown: number;
  size: number;
  height: number;
  room: number;
  tempo: Score["tempo"];
  low: number;
  high: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  const ids = parts.map((part) => part.id).join(" ");
  const notes = useMemo(() => {
    if (!sound) return [];
    const beatAt = beatsOf(sound);
    return ids.split(" ").flatMap((id, track) => {
      const own = sound.notes.filter((note) => note.part === id);
      const low = own.reduce((least, note) => Math.min(least, note.pitch), Infinity);
      const high = own.reduce((most, note) => Math.max(most, note.pitch), -Infinity);
      return own.map((note) => ({
        track,
        from: beatAt(note.time),
        to: beatAt(note.time + note.duration),
        /** 0 is the part's highest note and 1 its lowest. */
        place: high > low ? (high - note.pitch) / (high - low) : 0.5,
        strength: 0.35 + 0.65 * note.velocity,
      }));
    });
  }, [sound, ids]);

  /** US-66: the loudness of a recording at a beat, with where it lies. */
  const waves = useMemo(() => {
    const clock = clockOf(tempo);
    return parts.flatMap((part, track) => {
      const info = part.audio && recordings.get(part.audio.src);
      if (!part.audio || !info || info.problem) return [];
      const { audio } = part;
      const start = clock.timeAt(audio.at) - audio.from;
      const stepAt = (beat: number) => Math.floor((clock.timeAt(beat) - start) * WAVE_RATE);
      return [{ track, ...spanOf(audio, tempo, info.duration, last), stepAt, wave: info.wave }];
    });
  }, [parts, recordings, tempo, last]);

  useEffect(() => {
    const [element, scroller] = [canvas.current!, view.current!];
    const context = element.getContext("2d")!;
    const style = getComputedStyle(element);
    const colour = (name: string) => style.getPropertyValue(name).trim();
    const [line, text, muted] = [colour("--border-strong"), colour("--text"), colour("--muted")];
    const yOf = (bpm: number) => RULER + heightOf(bpm, { low, high });
    let frame = 0;
    const draw = () => {
      const scale = window.devicePixelRatio || 1;
      const [w, h] = [Math.round(room * scale), Math.round(height * scale)];
      if (element.width !== w || element.height !== h) [element.width, element.height] = [w, h];
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, room, height);
      const left = scroller.scrollLeft;
      const [first, end] = [left / size, (left + room) / size];
      const barsApart = barStep(beatsPerBar * size);
      context.font = `11px ${colour("--sans")}`;
      for (let beat = Math.floor(first); beat <= Math.min(end, shown); beat++) {
        const isBar = beat % beatsPerBar === 0;
        const isNumbered = isBar && (beat / beatsPerBar) % barsApart === 0;
        // Lines closer than this would be one grey area.
        if (!isBar && size < 7) continue;
        if (isBar && !isNumbered && beatsPerBar * size < 7) continue;
        const x = Math.round(beat * size - left) + 0.5;
        context.fillStyle = line;
        context.globalAlpha = isBar ? 1 : 0.4;
        context.fillRect(x, isNumbered ? 0 : RULER, 1, height);
        if (!isNumbered) continue;
        context.globalAlpha = 1;
        context.fillStyle = muted;
        context.fillText(String(beat / beatsPerBar + 1), x + 4, 16);
      }
      // US-83: the engine changes a tempo evenly from beat to beat, so a gradual change is a straight line.
      context.globalAlpha = 1;
      context.strokeStyle = colour("--accent-strong");
      context.lineWidth = 2;
      context.beginPath();
      // A line far outside the view is not drawn exactly by every browser.
      const near = (beat: number) => Math.max(first - 1, Math.min(end + 1, beat));
      for (const [i, { beat, bpm }] of tempo.entries()) {
        const next = tempo[i + 1];
        const to = next?.beat ?? shown;
        if (to < first - 1 || beat > end + 1) continue;
        context.moveTo(near(beat) * size - left, yOf(bpmAt(tempo, near(beat))));
        const last = next?.curve === "linear" ? next.bpm : bpm;
        const share = (near(to) - beat) / (to - beat);
        context.lineTo(near(to) * size - left, yOf(bpm + (last - bpm) * share));
        if (next && next.curve === "step") context.lineTo(near(to) * size - left, yOf(next.bpm));
      }
      context.stroke();
      context.fillStyle = muted;
      for (const [i, { beat, bpm }] of tempo.entries()) {
        const space = ((tempo[i + 1]?.beat ?? Infinity) - beat) * size;
        const y = yOf(bpm);
        if (space > 44)
          context.fillText(
            String(bpm),
            Math.max(8, beat * size) - left + 10,
            y < RULER + 28 ? y + 16 : y - 8,
          );
      }
      context.fillStyle = text;
      for (const note of notes) {
        if (note.to < first || note.from > end) continue;
        context.globalAlpha = note.strength;
        const y = TOP + note.track * TRACK + 11 + note.place * (TRACK - 26);
        const wide = Math.max(1.5, (note.to - note.from) * size - 1);
        context.fillRect(note.from * size - left, y, wide, 3);
      }
      context.globalAlpha = 0.7;
      for (const { track, from, to, stepAt, wave } of waves) {
        const middle = TOP + track * TRACK + 25;
        const until = Math.min(room, to * size - left);
        let step = stepAt((Math.max(0, from * size - left) + left) / size);
        for (let x = Math.max(0, from * size - left); x < until; x++) {
          const next = stepAt((x + 1 + left) / size);
          let loud = 0;
          // Every value counts, also when many share a pixel.
          for (let i = Math.max(0, step); i <= Math.max(step, next - 1); i++)
            loud = Math.max(loud, wave[i] ?? 0);
          step = next;
          const tall = Math.max(1, Math.min(1, loud) * (TRACK - 14));
          context.fillRect(x, middle - tall / 2, 1, tall);
        }
      }
      context.globalAlpha = 1;
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };
    draw();
    scroller.addEventListener("scroll", later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", later);
    };
  }, [view, notes, waves, beatsPerBar, shown, size, height, room, tempo, low, high]);

  return (
    <canvas
      ref={canvas}
      className="track-drawing"
      data-notes={notes.length}
      data-waves={waves.length}
      style={{ width: room, height }}
      aria-hidden="true"
    />
  );
}

/** Where the song is now. It moves every frame, so it is on its own. */
function Marker({
  view,
  player,
  size,
  isDragging,
}: {
  view: React.RefObject<HTMLDivElement | null>;
  player: Player;
  size: number;
  isDragging: () => boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    let [sound, beatAt] = [player.sound, player.sound && beatsOf(player.sound)];
    const show = () => {
      cancelAnimationFrame(frame);
      if (sound !== player.sound) [sound, beatAt] = [player.sound, player.sound && beatsOf(player.sound)];
      const x = (beatAt?.(player.position) ?? 0) * size;
      if (marker.current) marker.current.style.transform = `translateX(${x}px)`;
      if (player.state !== "playing") return;
      const scroller = view.current;
      if (scroller && !isDragging()) {
        const { scrollLeft, clientWidth } = scroller;
        if (x < scrollLeft || x > scrollLeft + clientWidth) scroller.scrollLeft = x - clientWidth * 0.1;
      }
      frame = requestAnimationFrame(show);
    };
    const stop = player.subscribe(show);
    show();
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  });
  return <div ref={marker} className="pattern-marker" data-testid="timeline-marker" />;
}
