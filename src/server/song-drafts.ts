import { type SongDraft, SongDraftSchema } from "../shared/api.js";
import { DraftStore } from "./drafts.js";

export type { DraftKey } from "./drafts.js";

/** US-62: the latest unsaved text of a song. */
export class SongDraftStore extends DraftStore<Omit<SongDraft, "savedAt">> {
  constructor(dir: string, now?: () => number) {
    super(dir, SongDraftSchema.omit({ savedAt: true }), now);
  }
}
