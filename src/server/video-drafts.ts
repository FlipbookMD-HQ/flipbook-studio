import { z } from "zod";
import { VideoTextsSchema } from "../shared/api.js";
import { DraftStore } from "./drafts.js";

/** US-87: the latest unsaved scene and song of a video. */
export class VideoDraftStore extends DraftStore<{ texts: z.infer<typeof VideoTextsSchema> }> {
  constructor(dir: string, now?: () => number) {
    super(dir, z.object({ texts: VideoTextsSchema }), now);
  }
}
