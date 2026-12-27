import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { noteName } from "./pitch";
import { beatsOf, type Player } from "./player";
import type { SongSound } from "./sound";

/** Pixels. A short song is wider, so that it fills the page. */
const BEAT_WIDTH = 28;
const ROW = 9;
const TOP = 20;

type PartNote = SongSound["notes"][number];

/** "Bar 2, beat 1.5" */
export function placeOf(beat: number, beatsPerBar: number): string {
  // A note on a beat must not land just before it.
  const at = Math.round(beat * 100) / 100;
  const inBar = Math.round((at % beatsPerBar) * 100) / 100;
  return `Bar ${Math.floor(at / beatsPerBar) + 1}, beat ${inBar + 1}`;
}

/** US-81: the notes of one part, exactly as the engine made them. */
export function Pattern({
  player,
  part,
  beatsPerBar,
}: {
  player: Player;
  part: string;
  beatsPerBar: number;
}) {
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  const notes = useMemo(() => sound?.notes.filter((note) => note.part === part) ?? [], [sound, part]);
  if (!sound) return <p className="muted">The notes appear here when the sound is ready.</p>;
  if (!notes.length) return <p data-testid="pattern-empty">This part plays no notes.</p>;
  return <Notes player={player} sound={sound} notes={notes} part={part} beatsPerBar={beatsPerBar} />;
}

function Notes({
  player,
  sound,
  notes,
  part,
  beatsPerBar,
}: {
  player: Player;
  sound: SongSound;
  notes: PartNote[];
  part: string;
  beatsPerBar: number;
}) {
  const [listed, setListed] = useState(false);
  const pitches = notes.map((note) => note.pitch);
  const low = pitches.reduce((a, b) => Math.min(a, b));
  const high = pitches.reduce((a, b) => Math.max(a, b));
  const view = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom(Math.floor(entry!.contentRect.width)));
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);
  const width = Math.max(1, room, sound.endBeat * BEAT_WIDTH);
  const height = TOP + (high - low + 3) * ROW;
  const bars = Math.ceil(sound.endBeat / beatsPerBar - 1e-6);
  const x = (time: number) => (time / sound.duration) * width;
  const box = (note: PartNote) => ({
    x: x(note.time),
    y: TOP + (high - note.pitch + 1) * ROW,
    width: Math.max(2, x(note.duration) - 1),
    height: ROW - 1,
  });
  const count = `${notes.length} ${notes.length === 1 ? "note" : "notes"}`;
  const range = low === high ? `all ${noteName(low)}` : `from ${noteName(low)} to ${noteName(high)}`;

  return (
    <>
      <p className="muted" data-testid="pattern-summary">
        {count}, {range}, in {bars} {bars === 1 ? "bar" : "bars"}
      </p>
      <Scroller view={view} player={player} notes={notes} x={x} box={box} width={width} height={height}>
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`The pattern of ${part}: ${count}, ${range}. The list of notes below has the same information.`}
        >
          <Lines sound={sound} beatsPerBar={beatsPerBar} width={width} height={height} />
          {notes.map((note, i) => (
            <rect
              key={i}
              className="pattern-note"
              data-pitch={note.pitch}
              {...box(note)}
              rx={2}
              opacity={0.35 + 0.65 * note.velocity}
            />
          ))}
        </svg>
      </Scroller>
      <details onToggle={(event) => setListed(event.currentTarget.open)}>
        <summary>List of notes</summary>
        {listed ? <NoteList sound={sound} notes={notes} beatsPerBar={beatsPerBar} /> : null}
      </details>
    </>
  );
}

const Lines = memo(function Lines({
  sound,
  beatsPerBar,
  width,
  height,
}: {
  sound: SongSound;
  beatsPerBar: number;
  width: number;
  height: number;
}) {
  return sound.beatTimes.map((time, beat) => {
    const x = (time / sound.duration) * width;
    const isBar = beat % beatsPerBar === 0;
    return (
      <g key={beat}>
        <line
          className={isBar ? "pattern-bar" : "pattern-beat"}
          x1={x}
          x2={x}
          y1={isBar ? 0 : TOP}
          y2={height}
        />
        {isBar ? (
          <text x={x + 4} y={13}>
            {beat / beatsPerBar + 1}
          </text>
        ) : null}
      </g>
    );
  });
});

function NoteList({
  sound,
  notes,
  beatsPerBar,
}: {
  sound: SongSound;
  notes: PartNote[];
  beatsPerBar: number;
}) {
  const beatAt = beatsOf(sound);
  return (
    <ol className="pattern-list" data-testid="pattern-list">
      {notes.map((note, i) => (
        <li key={i}>
          {placeOf(beatAt(note.time), beatsPerBar)}: {noteName(note.pitch)}
        </li>
      ))}
    </ol>
  );
}

/** The pattern with a marker that moves every frame. Only the marker and one note are drawn again. */
function Scroller({
  view,
  player,
  notes,
  x,
  box,
  width,
  height,
  children,
}: {
  view: React.RefObject<HTMLDivElement | null>;
  player: Player;
  notes: PartNote[];
  x: (time: number) => number;
  box: (note: PartNote) => { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  children: React.ReactNode;
}) {
  const marker = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(-1);
  useEffect(() => {
    let frame = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      const now = player.position;
      const isPlaying = player.state === "playing";
      const at = x(now);
      if (marker.current) marker.current.style.transform = `translateX(${at}px)`;
      const last = isPlaying ? notes.findLastIndex((note) => note.time <= now) : -1;
      setPlaying(last >= 0 && now < notes[last]!.time + notes[last]!.duration ? last : -1);
      const scroller = view.current;
      if (isPlaying && scroller) {
        const { scrollLeft, clientWidth } = scroller;
        if (at < scrollLeft || at > scrollLeft + clientWidth) scroller.scrollLeft = at - clientWidth * 0.1;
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
  const now = notes[playing];
  return (
    // It scrolls, so the keyboard has to reach it.
    <div ref={view} className="pattern" tabIndex={0} role="group" aria-label="Pattern">
      <div style={{ width, height }}>
        {children}
        {now ? <NowPlaying {...box(now)} /> : null}
        <div ref={marker} className="pattern-marker" />
      </div>
    </div>
  );
}
const NowPlaying = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => (
  <div className="pattern-now" data-testid="pattern-now" style={{ left: x, top: y, width, height }} />
);
