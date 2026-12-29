import type { Scene } from "@flipbook-md/motion/browser";

/** The moment of the picture that a video shows at a time. Drawing only these is less work. */
export function frameTime({ duration, fps }: Pick<Scene, "duration" | "fps">, time: number): number {
  const last = Math.max(0, Math.ceil(duration * fps - 1e-6) - 1);
  return Math.min(last, Math.max(0, Math.floor(time * fps + 1e-6))) / fps;
}

/** Fewer pictures a second than this look like a slide show. */
const TOO_FEW = 15;
/** How long that must go on, in milliseconds. */
const PATIENCE = 3000;
const WINDOW = 1000;

/** Notices when a computer cannot draw fast enough. */
export class SlowWatch {
  #start: number | null = null;
  #drawn = 0;
  #slowFor = 0;

  /** For a pause, or while the page is not visible. */
  reset() {
    this.#start = null;
    this.#drawn = this.#slowFor = 0;
  }

  /** Call it for every picture of the screen while the scene plays. Returns true when it is too slow. */
  look(now: number, isDrawn: boolean, fps: number): boolean {
    this.#start ??= now;
    if (isDrawn) this.#drawn++;
    const passed = now - this.#start;
    if (passed < WINDOW) return false;
    // A scene can have fewer pictures than that by itself.
    const isSlow = (this.#drawn * 1000) / passed < Math.min(TOO_FEW, fps * 0.8);
    this.#slowFor = isSlow ? this.#slowFor + passed : 0;
    this.#start = now;
    this.#drawn = 0;
    return this.#slowFor >= PATIENCE;
  }
}
