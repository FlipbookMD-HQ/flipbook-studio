import type { VideoFile } from "../../shared/api";
import { kindOfFile, tooLargeFile, VIDEO_FILES, type VideoFileKind } from "../../shared/video";
import { addVideoFile } from "../api";
import { asApiError } from "../song/editing";

const accepted = (kind: VideoFileKind) => VIDEO_FILES[kind].endings.join(", ");
export const acceptOf = (kind: VideoFileKind) => VIDEO_FILES[kind].endings.join(",");

/** The width of a picture for a height of 1. Throws when the browser cannot show it. */
export async function ratioOf(source: string): Promise<number> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image.naturalWidth / image.naturalHeight;
}

/** Checks a file and stores it in the project. Nothing in the scene changes. */
export async function storeFile(
  id: string,
  kind: VideoFileKind,
  file: File,
): Promise<{ file: VideoFile; ratio: number } | { problem: string }> {
  if (kindOfFile(file.name) !== kind)
    return {
      problem: `${file.name} is not a ${kind === "image" ? "picture" : "character"} that a scene can use. Use one of these: ${accepted(kind)}.`,
    };
  // The server checks it again. Here, nobody waits for a file that is sent for nothing.
  const large = tooLargeFile(kind, file.size);
  if (large) return { problem: large };
  let ratio = 1;
  if (kind === "image") {
    const address = URL.createObjectURL(file);
    try {
      ratio = await ratioOf(address);
    } catch {
      return { problem: `${file.name} is damaged, or is not a picture. Save it again in another program.` };
    } finally {
      URL.revokeObjectURL(address);
    }
  }
  try {
    return { file: (await addVideoFile(id, file)).file, ratio };
  } catch (error) {
    if (error instanceof TypeError) return { problem: "Studio does not answer, so the file was not added." };
    return { problem: asApiError(error as Error).message };
  }
}
