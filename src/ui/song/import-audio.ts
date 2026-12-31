import { readWav } from "@flipbook-md/score/browser";
import { isRecording, RECORDING_SECONDS, tooLargeRecording } from "../../shared/recording";
import { addRecording } from "../api";
import { asApiError } from "./editing";

// US-66: turns any sound file that this browser can read into a WAV file for the song.

const RATE = 48_000;
/** A file dialog shows these; what the browser really reads counts. */
export const AUDIO_KINDS = "audio/*,.wav,.mp3,.m4a,.aac,.ogg,.oga,.opus,.flac,.weba";
const USUAL = "WAV and MP3 work in every browser.";

/** One channel with 16 bits, which is enough for a recording that was compressed or resampled. */
export function wavOf(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const name = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  name(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  name(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  name(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.round(samples[i]! * 32_768);
    view.setInt16(44 + i * 2, Math.max(-32_768, Math.min(32_767, value)), true);
  }
  return bytes;
}

function mixed(audio: AudioBuffer): Float32Array {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  if (channels.length === 1) return channels[0]!;
  return channels[0]!.map((_, i) => channels.reduce((sum, all) => sum + all[i]!, 0) / channels.length);
}

/** Seconds, or null when the browser does not say. A long file would need a lot of memory. */
function secondsOf(file: File): Promise<number | null> {
  const address = URL.createObjectURL(file);
  const audio = new Audio();
  audio.preload = "metadata";
  return new Promise<number | null>((resolve) => {
    audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? audio.duration : null);
    audio.onerror = () => resolve(null);
    setTimeout(() => resolve(null), 5_000);
    audio.src = address;
  }).finally(() => URL.revokeObjectURL(address));
}

const peakOf = (samples: Float32Array) => samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

type Ready = { bytes: ArrayBuffer | Uint8Array<ArrayBuffer>; peak: number };

async function read(file: File): Promise<Ready | { problem: string }> {
  const large = tooLargeRecording(file.size);
  if (large) return { problem: large };
  const bytes = await file.arrayBuffer();
  const wav = isRecording(file.name) ? readWav(bytes) : null;
  // It is stored exactly as it is.
  if (wav?.samples) return { bytes, peak: peakOf(wav.samples) };
  if (wav?.problem.damaged) return { problem: `${file.name}: ${wav.problem.message} ${wav.problem.hint}` };
  const long = `${file.name} is longer than ${RECORDING_SECONDS} seconds. Cut it into shorter files.`;
  if (((await secondsOf(file)) ?? 0) > RECORDING_SECONDS) return { problem: long };
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes);
  } catch {
    return {
      problem: `${file.name} is damaged, or is not a sound file that this browser can read. ${USUAL}`,
    };
  }
  if (audio.duration > RECORDING_SECONDS) return { problem: long };
  if (!audio.length) return { problem: `${file.name} has no sound in it.` };
  const samples = mixed(audio);
  return { bytes: wavOf(samples), peak: peakOf(samples) };
}

/** Stores a file in the project. Nothing in the song changes. */
export async function importAudio(
  id: string,
  file: File,
): Promise<{ src: string; peak: number } | { problem: string }> {
  try {
    const ready = await read(file);
    if ("problem" in ready) return ready;
    const name = `${file.name.replace(/\.[^.]*$/, "") || "recording"}.wav`;
    const { src } = await addRecording(id, new File([ready.bytes], name, { type: "audio/wav" }));
    return { src, peak: ready.peak };
  } catch (error) {
    if (error instanceof TypeError) return { problem: "Studio does not answer, so the file was not added." };
    return { problem: asApiError(error as Error).message };
  }
}
