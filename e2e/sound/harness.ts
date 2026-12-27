import { Player } from "../../src/ui/song/player";
import { SoundClient } from "../../src/ui/song/sound-client";
import type { SongSound } from "../../src/ui/song/sound";

// Runs Studio's own worker and player, but works the sound out instead of playing it.

const RATE = 48_000;

interface Options {
  text: string;
  seconds: number;
  from?: number;
  /** In beats. */
  repeat?: { from: number; to: number };
  /** At this time, the song changes, or playback jumps or stops. */
  then?: { at: number; text?: string; seek?: number; stop?: boolean };
}

function toBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let text = "";
  for (let i = 0; i < bytes.length; i += 32_768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(text);
}

async function record({ text, seconds, from = 0, repeat, then }: Options): Promise<string[]> {
  let answer: (sound: SongSound) => void;
  let refuse: (error: Error) => void;
  const client = new SoundClient({
    sound: (sound) => answer(sound),
    problem: ([issue]) => refuse(new Error(issue!.message)),
  });
  const make = (song: string) =>
    new Promise<SongSound>((resolve, reject) => {
      [answer, refuse] = [resolve, reject];
      client.load(song);
    });
  const context = new OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
  const player = new Player(() => context);
  player.load(await make(text));
  const changed = then?.text ? await make(then.text) : null;
  if (repeat) player.repeat(repeat);
  player.seek(from);
  await player.play();
  if (then) {
    void context.suspend(then.at).then(() => {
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

declare global {
  interface Window {
    record: typeof record;
  }
}
window.record = record;
