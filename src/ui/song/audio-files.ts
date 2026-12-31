import { inspectWav, type Issue, type WavLayout } from "@flipbook-md/score/browser";

// US-66: the sound worker reads recordings. A file stays a blob, which the browser can keep out of
// memory, and only the piece that a section needs is decoded.

const RATE = 48_000;
/** The picture of a recording has this many values a second. */
export const WAVE_RATE = 60;
const STEP = RATE / WAVE_RATE;
/** Samples that are read at a time to draw the picture. */
const CHUNK = 10 * RATE;
/** How much of a file is read to find where its sound begins. */
const HEADER = 64 * 1024;

/** What the page shows of a recording. */
export type RecordingInfo = { src: string } & (
  { duration: number; wave: Float32Array; problem: null } | { problem: Pick<Issue, "message" | "hint"> }
);

export interface AudioFile {
  read(from: number, to: number): Promise<Float32Array<ArrayBuffer>>;
}
export class RecordingProblem extends Error {
  constructor(readonly problem: Pick<Issue, "message" | "hint">) {
    super(problem.message);
  }
}
export type LoadFile = (address: string) => Promise<Blob>;

/** Loads a file of the open project. */
export const loadFile: LoadFile = async (address) => {
  const response = await fetch(address, { signal: AbortSignal.timeout(60_000) });
  if (response.ok) return response.blob();
  throw new RecordingProblem({
    message: response.status === 404 ? "The file is missing." : "The file could not be loaded.",
    hint: "Put it back into the project, or remove the part that plays it.",
  });
};

async function layoutOf(file: Blob): Promise<WavLayout> {
  const start = new Uint8Array(await file.slice(0, HEADER).arrayBuffer());
  // Some programs write long texts before the sound.
  const found = inspectWav(start, file.size) ?? inspectWav(await file.arrayBuffer())!;
  if (found.problem) throw new RecordingProblem(found.problem);
  return found.layout;
}

/** The recordings of one project. */
export class AudioFiles {
  #files = new Map<string, Promise<AudioFile>>();

  constructor(
    private readonly load: LoadFile,
    private readonly tell: (info: RecordingInfo) => void,
  ) {}

  /** Rejects with a RecordingProblem. Asking again after that tries again. */
  open(address: string, src: string): Promise<AudioFile> {
    const known = this.#files.get(address);
    if (known) return known;
    const file = this.#open(address, src).catch((error: unknown) => {
      this.#files.delete(address);
      const problem =
        error instanceof RecordingProblem
          ? error.problem
          : { message: "The file could not be loaded.", hint: "Check that Studio is still running." };
      this.tell({ src, problem });
      throw new RecordingProblem(problem);
    });
    // Nobody may be waiting for it yet.
    file.catch(() => {});
    this.#files.set(address, file);
    return file;
  }

  async #open(address: string, src: string): Promise<AudioFile> {
    const blob = await this.load(address);
    const { start, frameSize, frames, decode } = await layoutOf(blob);
    const read = async (from: number, to: number) => {
      const [first, last] = [Math.min(from, frames), Math.min(to, frames)];
      const piece = blob.slice(start + first * frameSize, start + last * frameSize);
      return decode(new Uint8Array(await piece.arrayBuffer()));
    };
    // Every sample is looked at once, so a damaged one is found before anything plays.
    const wave = new Float32Array(Math.ceil(frames / STEP));
    for (let at = 0; at < frames; at += CHUNK) {
      const samples = await read(at, at + CHUNK);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) {
        const [value, step] = [Math.abs(samples[i]!), Math.floor((at + i) / STEP)];
        sum += value;
        if (value > wave[step]!) wave[step] = value;
      }
      if (!Number.isFinite(sum))
        throw new RecordingProblem({
          message: "The file is damaged.",
          hint: "Export or copy the file again.",
        });
    }
    this.tell({ src, duration: frames / RATE, wave, problem: null });
    return { read };
  }
}
