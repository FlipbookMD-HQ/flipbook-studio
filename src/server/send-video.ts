import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  AssetError,
  checkAsset,
  hashBytes,
  listDeckAssets,
  MAX_VIDEO_BYTES,
  readSlide,
} from "@flipbook-md/core";
import type { FinishedVideos, SendVideoRequest, SendVideoResponse } from "../shared/api.js";
import { isSentVideo } from "../shared/video.js";
import { addSlide, findDeck, saveSlide, structureKey } from "./decks.js";
import { StudioError } from "./errors.js";
import { type DeckJournal, journalRoot } from "./journal.js";
import { WRITE_ERRORS } from "./songs.js";
import { ignoreGenerationTemp } from "./temp-decks.js";
import { finishedVideos } from "./videos.js";
import { type DeckEntry, TMP_DIR } from "./workspace.js";

// US-74: puts a finished video in a deck and on a slide, as one step that can be undone.

/** Videos on their way into a deck, and the ones that undo can bring back. On the disk of the decks. */
export const keepFolder = (root: string) => path.join(root, TMP_DIR, "videos");
export async function clearKept(root: string): Promise<void> {
  await fs.rm(keepFolder(root), { recursive: true, force: true }).catch(() => {});
  await tidy(root);
}
/** Videos on their way now. */
let sending = 0;
/** Removes the folders when nothing is in them, and nothing is about to be. */
async function tidy(root: string): Promise<void> {
  if (sending) return;
  await fs.rmdir(keepFolder(root)).catch(() => {});
  await fs.rmdir(path.join(root, TMP_DIR)).catch(() => {});
}

/** The name of a project's video in a deck. The same video always gets the same one. */
export function nameInDeck(project: string, file: string): string {
  const words = (text: string) =>
    text
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  const whole = `${project}/${file.replace(/\.mp4$/, "")}`;
  const name = words(whole);
  // Names in other alphabets lose their letters, so a fingerprint tells them apart.
  const isLost = /[^\p{ASCII}\p{M}]/u.test(whole.normalize("NFKD"));
  if (!isLost && name.length <= 80) return `${name}.mp4`;
  const mark = hashBytes(Buffer.from(whole)).slice(0, 8);
  const end = words(file.replace(/\.mp4$/, ""))
    .slice(-40)
    .replace(/^-+/, "");
  const start = words(project).slice(0, 30).replace(/-+$/, "");
  return `${[start, mark, end].filter(Boolean).join("-")}.mp4`;
}

/** GET /api/videos/:id/send */
export async function videosToSend(root: string, id: string): Promise<FinishedVideos> {
  const { path: project, videos } = await finishedVideos(root, id);
  return {
    videos: videos.map(({ format, file, bytes, isOld }) => ({
      ...{ format, file, bytes, isOld },
      name: nameInDeck(project, file),
    })),
    limit: MAX_VIDEO_BYTES,
  };
}

const conflict = (where: string) =>
  new StudioError(409, "FILE_CONFLICT", "The deck changed since you opened it. Nothing was sent.", {
    path: where,
  });

/** The file in the deck that the video becomes. */
async function placeFor(deck: DeckEntry, name: string, { existing, path: chosen }: SendVideoRequest) {
  const there = (await listDeckAssets(deck.absolute)).filter((asset) => isSentVideo(asset.path, name));
  const paths = there.map((asset) => asset.path);
  if (paths.length && !existing) {
    const message = "This deck already has this video. Replace it, or keep both.";
    throw new StudioError(409, "VIDEO_EXISTS", message, { path: paths[0]!, details: { paths } });
  }
  if (existing === "replace") {
    const old = chosen === undefined ? paths[0] : paths.find((other) => other === chosen);
    // It was removed meanwhile, so the choice was made for another deck than this one.
    if (!old) throw conflict(chosen ?? `assets/${name}`);
    if (paths.length > 1 && chosen === undefined)
      throw new StudioError(422, "VALIDATION_FAILED", "Choose which video to replace.", {
        details: { field: "path", paths },
      });
    return old;
  }
  const folder = path.join(journalRoot(deck), "assets");
  const taken = new Set((await fs.readdir(folder).catch(() => [])).map((entry) => entry.toLowerCase()));
  for (let i = 1; ; i++) {
    const free = i === 1 ? name : name.replace(/\.mp4$/, `-${i}.mp4`);
    if (!taken.has(free)) return `assets/${free}`;
  }
}

/** POST /api/videos/:id/send */
export async function sendVideo(
  root: string,
  id: string,
  request: SendVideoRequest,
  journal: DeckJournal,
  actorKey: string,
  log: (line: string) => void,
): Promise<SendVideoResponse> {
  const { path: project, title, videos } = await finishedVideos(root, id);
  const video = videos.find(({ file }) => file === request.file);
  if (!video)
    throw new StudioError(404, "ASSET_NOT_FOUND", "This video is not there any more. Export it again.", {
      path: request.file,
    });
  const tooLarge = () =>
    new StudioError(413, "VIDEO_TOO_LARGE_FOR_DECK", "A deck takes videos of up to 64 MB.", {
      path: video.file,
    });
  if (video.bytes > MAX_VIDEO_BYTES) throw tooLarge();
  const deck = await findDeck(root, request.deckId);
  const { slide } = request;

  await ignoreGenerationTemp(root).catch((error: Error) => log(`GITIGNORE_FAILED ${error.message}`));
  const source = path.join(keepFolder(root), crypto.randomUUID());
  sending++;
  try {
    await fs.mkdir(keepFolder(root), { recursive: true });
    // An export can replace the video at any time. This copy stays as it is.
    await fs.copyFile(video.absolute, source, fs.constants.COPYFILE_FICLONE);
    try {
      checkAsset(video.file, await fs.readFile(source));
    } catch (error) {
      if (!(error instanceof AssetError)) throw error;
      if (error.code === "ASSET_TOO_LARGE") throw tooLarge();
      throw new StudioError(422, "ASSET_DAMAGED", `${error.message} Export it again.`, { path: video.file });
    }
    return await journal.withFile(
      deck,
      `Send video ${title}`,
      async () => {
        const file = await placeFor(deck, nameInDeck(project, video.file), request);
        if (slide) {
          const key = "in" in slide ? null : structureKey(deck);
          const now =
            key === null
              ? (await readSlide(deck.absolute, (slide as { in: string }).in).catch(() => null))?.hash
              : hashBytes(await fs.readFile(path.join(journalRoot(deck), key)));
          if (now !== slide.baseHash) throw conflict(key ?? (slide as { in: string }).in);
        }
        const run = async (): Promise<SendVideoResponse> => {
          if (!slide) return { deckId: request.deckId, slideId: null, path: file };
          const line = `![${title
            .replace(/[[\]\\]/g, "")
            .replace(/\s+/g, " ")
            .trim()}](${file})`;
          if ("in" in slide) {
            const { draft } = await readSlide(deck.absolute, slide.in);
            const markdown = [draft.markdown.trimEnd(), line].filter(Boolean).join("\n\n");
            const saved = await saveSlide(root, request.deckId, slide.in, slide.baseHash, {
              ...draft,
              markdown,
            });
            return { deckId: request.deckId, slideId: saved.slide.id, path: file };
          }
          const added = await addSlide(root, request.deckId, slide.after, slide.baseHash, {
            ...{ markdown: line, template: null, type: null, notes: "", title: null },
            directives: {},
          });
          return { deckId: request.deckId, slideId: added.slide.id, path: file };
        };
        return { file, source, run };
      },
      actorKey,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!(error instanceof StudioError) && code && WRITE_ERRORS.has(code))
      throw new StudioError(500, "WRITE_FAILED", `The video could not be written (${code}).`, {
        path: deck.relative,
      });
    throw error;
  } finally {
    sending--;
    await fs.rm(source, { force: true });
    await tidy(root);
  }
}
