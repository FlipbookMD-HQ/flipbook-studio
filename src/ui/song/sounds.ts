import type { Score, Sound } from "@flipbook-md/score/browser";
import { removeFromSong, renameInSong, setInSong, type SongPath, type SongValue, valueAt } from "./edit";

// US-63: changes to a song's sounds, as text in and text out (see SongDocument.edit).

type Fields = Record<string, SongValue>;
export type SoundKind = Sound["kind"];

/** The settings that each kind starts with, and that no other kind has. */
export const STARTS: Record<SoundKind, Fields> = {
  additive: { partials: [1, 0.5, 0.25] },
  fm: { ratio: 2, index: 3 },
  resonator: { modes: [1, 2.76, 5.4], decay: 1.5 },
  noise: { filter: "band", cutoff: "freq", q: 5 },
};
const NEW_SOUND = { kind: "additive", ...STARTS.additive, envelope: { decay: 0.6, sustain: 0 } };

const isGroup = (value: SongValue | undefined): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The sounds as the file has them, or null when it has none. */
const written = (text: string): Fields | null => {
  const sounds = valueAt(text, ["sounds"]) as SongValue | undefined;
  return isGroup(sounds) ? sounds : null;
};

function put(text: string, name: string, sound: SongValue): string {
  return written(text)
    ? setInSong(text, ["sounds", name], sound)
    : setInSong(text, ["sounds"], { [name]: sound });
}

/** Parts without a sound use Score's own "basic". It gets into the file when it is changed. */
function own(text: string, score: Score, name: string): string {
  const sounds = written(text);
  if (sounds && Object.hasOwn(sounds, name)) return text;
  const sound = score.sounds[name];
  if (!sound) throw new Error(`There is no sound called "${name}".`);
  return put(text, name, sound as unknown as SongValue);
}

export const partsWith = (score: Score, name: string): string[] =>
  score.parts.filter((part) => !part.audio && part.sound === name).map((part) => part.id);

/** Every sound in the file, and Score's own "basic" while a part uses it. */
export function soundNames(text: string, score: Score): string[] {
  const names = Object.keys(written(text) ?? {});
  return Object.keys(score.sounds).filter((name) => names.includes(name) || partsWith(score, name).length);
}

/** Changes one setting, such as `["envelope", "decay"]`. */
export function setSound(text: string, score: Score, name: string, at: SongPath, value: SongValue): string {
  const next = own(text, score, name);
  const [group, key] = at;
  if (group === "envelope" && !isGroup((valueAt(next, ["sounds", name]) as Fields).envelope)) {
    return setInSong(next, ["sounds", name, "envelope"], { [key!]: value });
  }
  return setInSong(next, ["sounds", name, ...at], value);
}

/** Another kind has other settings. What all kinds have stays. */
export function changeKind(text: string, score: Score, name: string, kind: SoundKind): string {
  const next = own(text, score, name);
  const { pitch, envelope } = valueAt(next, ["sounds", name]) as Fields;
  return setInSong(next, ["sounds", name], {
    kind,
    ...STARTS[kind],
    ...(pitch === undefined ? {} : { pitch }),
    ...(envelope === undefined ? {} : { envelope }),
  });
}

/** "bell", then "bell-2", "bell-3" and so on. */
export const freeName = (score: Score, wanted: string): string =>
  firstFree(wanted, (name) => Object.hasOwn(score.sounds, name));
export function firstFree(wanted: string, isTaken: (name: string) => boolean): string {
  if (!isTaken(wanted)) return wanted;
  const base = wanted.replace(/-\d+$/, "").slice(0, 36);
  for (let i = 2; ; i++) if (!isTaken(`${base}-${i}`)) return `${base}-${i}`;
}

export const addSound = (text: string, name: string): string => put(text, name, NEW_SOUND);

/** Copies a sound. With a part, that part uses the copy from now on, and the others do not change. */
export function copySound(text: string, score: Score, from: string, to: string, part?: number): string {
  const next = own(text, score, from);
  const copied = put(next, to, valueAt(next, ["sounds", from]));
  return part === undefined ? copied : setInSong(copied, ["parts", part, "sound"], to);
}

/** Renames a sound, also in every part that uses it. */
export function renameSound(text: string, score: Score, from: string, to: string): string {
  if (from === to) return text;
  if (Object.hasOwn(score.sounds, to)) throw new Error(`There is already a sound called "${to}".`);
  const next = renameInSong(own(text, score, from), ["sounds", from], to);
  return score.parts.reduce(
    (text, part, i) => (part.sound === from ? setInSong(text, ["parts", i, "sound"], to) : text),
    next,
  );
}

export function removeSound(text: string, score: Score, name: string): string {
  const users = partsWith(score, name);
  if (users.length) throw new Error(`"${name}" is used by ${users.join(", ")}.`);
  return removeFromSong(text, ["sounds", name]);
}
