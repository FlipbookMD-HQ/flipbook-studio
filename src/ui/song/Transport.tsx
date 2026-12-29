import { useCallback, useEffect, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { SongIssue } from "../../shared/api";
import type { Part } from "@flipbook-md/score/browser";
import { beatAt, Player, timeAt } from "./player";
import { SoundClient } from "./sound-client";

/** Things that use the Space key themselves. A slider does not. */
const USES_SPACE =
  'input:not([type="range"]), textarea, select, button, summary, [contenteditable="true"], [role="textbox"]';

/** "0:03.2" */
function precise(seconds: number): string {
  const tenths = Math.floor(seconds * 10 + 1e-6);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}

/** A player that follows the song's text, and what keeps its newest version from being heard. */
export function useSongPlayer(text: string, parts: readonly Part[], solo: readonly string[]) {
  const [problem, setProblem] = useState<SongIssue | null>(null);
  const [{ player, client }] = useState(() => {
    const player: Player = new Player(undefined, (sections) => client.want(sections));
    const client: SoundClient = new SoundClient({
      plan: (sound, level) => player.load(sound, level),
      section: (section, version, level) => player.add(section, version, level),
      measured: (...found) => player.measure(...found),
      problem([issue], version) {
        setProblem(issue ?? null);
        player.giveUp(version);
      },
      fine: () => setProblem(null),
    });
    return { player, client };
  });
  useEffect(
    () => () => {
      client.close();
      player.close();
    },
    [client, player],
  );
  // Volumes do not wait for the worker. It measures afterwards how loud the new mix is.
  useEffect(() => player.mix(parts, solo), [player, parts, solo]);
  useEffect(() => client.load(text, solo), [client, text, solo]);
  return { player, client, problem };
}

/** US-80: plays the song, also while it is being changed. */
export function Transport({
  player,
  problem,
  beatsPerBar,
}: {
  player: Player;
  problem: SongIssue | null;
  beatsPerBar: number;
}) {
  const [silent, setSilent] = useState(false);
  const state = useSyncExternalStore(player.subscribe, () => player.state);
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);

  // The range is kept in bars, so it stays on the same music when the tempo changes.
  const [repeat, setRepeat] = useState(false);
  const [range, setRange] = useState({ from: 1, to: 1 });
  const bars = sound ? Math.max(1, Math.ceil(sound.endBeat / beatsPerBar - 1e-6)) : 1;
  const from = Math.min(range.from, bars);
  const to = Math.min(Math.max(range.to, from), bars);
  useEffect(() => {
    player.repeat(repeat ? { from: (from - 1) * beatsPerBar, to: to * beatsPerBar } : null);
  }, [player, repeat, from, to, beatsPerBar]);

  const toggle = useCallback(() => {
    if (player.state !== "stopped") return player.stop();
    setSilent(false);
    player.play().catch(() => setSilent(true));
  }, [player]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== " " || event.ctrlKey || event.metaKey || event.altKey) return;
      if ((event.target as Element).closest?.(USES_SPACE)) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const barOptions = Array.from({ length: bars }, (_, i) => i + 1);
  return (
    <section className="transport" aria-label="Playback">
      <div className="transport-row">
        <button
          type="button"
          className="primary"
          aria-keyshortcuts="Space"
          disabled={!sound && problem !== null}
          onClick={toggle}
        >
          {state === "stopped" ? "Play" : "Stop"}
        </button>
        <button
          type="button"
          disabled={!sound}
          onClick={() => player.seek(repeat ? timeAt(sound!, (from - 1) * beatsPerBar) : 0)}
        >
          Back to start
        </button>
        <Position player={player} beatsPerBar={beatsPerBar} />
      </div>
      <div className="transport-row">
        <label className="choice">
          <input
            type="checkbox"
            checked={repeat}
            disabled={!sound}
            onChange={(event) => setRepeat(event.target.checked)}
          />
          Repeat
        </label>
        <label>
          from bar{" "}
          <select
            value={from}
            disabled={!sound}
            onChange={(event) => {
              const next = Number(event.target.value);
              setRange({ from: next, to: Math.max(next, to) });
            }}
          >
            {barOptions.map((bar) => (
              <option key={bar}>{bar}</option>
            ))}
          </select>
        </label>
        <label>
          to bar{" "}
          <select
            value={to}
            disabled={!sound}
            onChange={(event) => setRange({ from, to: Number(event.target.value) })}
          >
            {barOptions.slice(from - 1).map((bar) => (
              <option key={bar}>{bar}</option>
            ))}
          </select>
        </label>
        {(sound && state !== "waiting") || problem ? null : (
          <span className="muted" role="status">
            Preparing the sound…
          </span>
        )}
      </div>
      {problem ? (
        <p className="field-error" role="alert">
          {problem.message} {problem.hint}
          {sound ? " Until then, you hear the song as it was before the change." : null}
        </p>
      ) : null}
      {silent ? (
        <p className="field-error" role="alert">
          The browser could not start the sound. Check your sound output, then press Play again. You can still
          edit and save the song.
        </p>
      ) : null}
    </section>
  );
}

/** The marker. It moves with every frame, so it is on its own. */
function Position({ player, beatsPerBar }: { player: Player; beatsPerBar: number }) {
  const [now, setNow] = useState(0);
  useEffect(() => {
    let frame = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      setNow(player.position);
      if (player.state === "playing") frame = requestAnimationFrame(show);
    };
    const stop = player.subscribe(show);
    show();
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [player]);

  const { sound } = player;
  const beat = sound ? beatAt(sound, now) : 0;
  // A marker on a beat must not show the beat before it.
  const count = Math.floor(beat + 1e-6);
  const place = `Bar ${Math.floor(count / beatsPerBar) + 1}, beat ${(count % beatsPerBar) + 1}`;

  function onKeyDown(event: KeyboardEvent) {
    const step = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageDown: -beatsPerBar,
      PageUp: beatsPerBar,
    };
    const move = step[event.key as keyof typeof step];
    if (!move || !sound) return;
    event.preventDefault();
    const next = move < 0 ? Math.ceil(beat - 1e-6) + move : count + move;
    player.seek(timeAt(sound, Math.max(0, next)));
  }

  return (
    <>
      <input
        type="range"
        aria-label="Position"
        aria-valuetext={place}
        min={0}
        max={sound?.duration ?? 1}
        step="any"
        value={now}
        disabled={!sound}
        onChange={(event) => player.seek(Number(event.target.value))}
        onKeyDown={onKeyDown}
      />
      <span className="transport-time" data-testid="song-position">
        {place} · {precise(now)}
      </span>
    </>
  );
}
