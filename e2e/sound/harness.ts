import { parseScore } from "@flipbook-md/score/browser";
import { Player } from "../../src/ui/song/player";
import { SoundClient } from "../../src/ui/song/sound-client";
import type { Part } from "@flipbook-md/score/browser";

// Runs Studio's own worker and player, but works the sound out instead of playing it.

const RATE = 48_000;

interface Options {
  text: string;
  seconds: number;
  from?: number;
  /** In beats. */
  repeat?: { from: number; to: number };
  /** US-67: volumes, positions and mutes come from this song, as while a slider is dragged. */
  mix?: string;
  solo?: string[];
  /** Also waits for the worker's answer about the level of `mix`. */
  measured?: boolean;
  /** US-82: this section arrives only when `then` has happened. */
  late?: number;
  /** At this time, the song changes, or playback jumps or stops. */
  then?: { at: number; text?: string; mix?: string; solo?: string[]; seek?: number; stop?: boolean };
}

function toBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let text = "";
  for (let i = 0; i < bytes.length; i += 32_768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(text);
}

const partsOf = (text: string): Part[] => parseScore(text).score!.parts;

async function record({
  text,
  seconds,
  from = 0,
  repeat,
  mix,
  solo = [],
  measured,
  late,
  then,
}: Options): Promise<string[]> {
  const context = new OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
  let isComplete = false;
  const held: (() => void)[] = [];
  let failed: Error | null = null;
  const player: Player = new Player(
    () => context,
    (sections) => client.want(sections),
  );
  const client: SoundClient = new SoundClient({
    plan: (sound, level) => player.load(sound, level),
    section(...found) {
      if (found[0].index === late) held.push(() => player.add(...found));
      else player.add(...found);
    },
    measured(...found) {
      player.measure(...found);
      isComplete = found[3];
    },
    problem: ([issue]) => (failed = new Error(issue!.message)),
  });
  /** Everything near the marker is there, and the whole song was measured. */
  const make = async (song: string, solo: string[] = []) => {
    isComplete = false;
    client.load(song, solo);
    while (!isComplete || !player.isReady) {
      if (failed) throw failed;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await make(text);
  if (mix) player.mix(partsOf(mix), solo);
  if (mix && measured) await make(mix, solo);
  if (repeat) player.repeat(repeat);
  player.seek(from);
  while (late === undefined && player.isMissing) await new Promise((resolve) => setTimeout(resolve, 5));
  await player.play();
  if (then) {
    void context.suspend(then.at).then(async () => {
      if (then.mix) player.mix(partsOf(then.mix), then.solo);
      if (then.text) await make(then.text);
      if (then.seek !== undefined) player.seek(then.seek);
      if (then.stop) player.stop();
      for (const add of held.splice(0)) add();
      // A jump may need sound that was not made yet.
      while (!then.stop && player.state !== "playing") await new Promise((r) => setTimeout(r, 5));
      return context.resume();
    });
  }
  const audio = await context.startRendering();
  client.close();
  return [toBase64(audio.getChannelData(0)), toBase64(audio.getChannelData(1))];
}

/** US-63: the last of some sounds for a note, each tried 0.1 seconds after the one before it. */
async function tryNotes(text: string, names: string[], pitch: number): Promise<string> {
  const client = new SoundClient({ plan() {}, section() {}, measured() {}, problem() {} });
  const score = parseScore(text).score!;
  const context = new OfflineAudioContext(1, RATE, RATE);
  const player = new Player(() => context);
  const notes = [];
  for (const name of names) {
    const { samples } = await client.note({ name, sound: score.sounds[name]!, pitch, hold: 0.5, score });
    notes.push(samples!);
  }
  await player.audition(notes[0]!);
  for (const [i, note] of notes.entries()) {
    if (!i) continue;
    void context.suspend(i * 0.1).then(async () => {
      await player.audition(note);
      return context.resume();
    });
  }
  const audio = await context.startRendering();
  client.close();
  return toBase64(audio.getChannelData(0));
}

declare global {
  interface Window {
    tryNotes: typeof tryNotes;
    record: typeof record;
  }
}
window.record = record;
window.tryNotes = tryNotes;
