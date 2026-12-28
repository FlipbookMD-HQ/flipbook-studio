import { parseScore } from "@flipbook-md/score/browser";
import { Player } from "../../src/ui/song/player";
import { SoundClient } from "../../src/ui/song/sound-client";
import type { Part } from "@flipbook-md/score/browser";
import type { SongSound } from "../../src/ui/song/sound";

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
  /** Also gives the worker's newer answer about the level. */
  measured?: boolean;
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
  then,
}: Options): Promise<string[]> {
  let answer: (sound: SongSound) => void;
  let refuse: (error: Error) => void;
  const client = new SoundClient({
    sound: (sound) => answer(sound),
    problem: ([issue]) => refuse(new Error(issue!.message)),
  });
  const make = (song: string, solo: string[] = []) =>
    new Promise<SongSound>((resolve, reject) => {
      [answer, refuse] = [resolve, reject];
      client.load(song, solo);
    });
  const context = new OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
  const player = new Player(() => context);
  player.load(await make(text));
  const changed = then?.text ? await make(then.text) : null;
  if (mix) player.mix(partsOf(mix), solo);
  if (mix && measured) player.load(await make(mix, solo));
  if (repeat) player.repeat(repeat);
  player.seek(from);
  await player.play();
  if (then) {
    void context.suspend(then.at).then(() => {
      if (then.mix) player.mix(partsOf(then.mix), then.solo);
      if (changed) player.load(changed);
      if (then.seek !== undefined) player.seek(then.seek);
      if (then.stop) player.stop();
      return context.resume();
    });
  }
  const audio = await context.startRendering();
  client.close();
  return [toBase64(audio.getChannelData(0)), toBase64(audio.getChannelData(1))];
}

/** US-63: the last of some sounds for a note, each tried 0.1 seconds after the one before it. */
async function tryNotes(text: string, names: string[], pitch: number): Promise<string> {
  const client = new SoundClient({ sound: () => {}, problem: () => {} });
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
