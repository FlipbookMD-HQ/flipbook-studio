import { readSlide, renderSlideDocument } from "@flipbook-md/core";
import { findDeck, loadDeck, slideIdAt } from "./decks.js";
import { StudioError } from "./errors.js";

export interface CoverPreviewEntry {
  slide0Hash: string;
  html: string;
}

/**
 * In-memory LRU cache for rendered slide-1 cover previews, keyed by deckId and
 * invalidated whenever slide 1's file hash changes (US-30 · 1.1.1).
 */
export class CoverPreviewCache {
  private readonly entries = new Map<string, CoverPreviewEntry>();

  constructor(readonly maxEntries = 100) {}

  get size(): number {
    return this.entries.size;
  }

  get(deckId: string, slide0Hash: string): string | null {
    const existing = this.entries.get(deckId);
    if (!existing || existing.slide0Hash !== slide0Hash) return null;
    // Refresh recency in insertion-ordered Map.
    this.entries.delete(deckId);
    this.entries.set(deckId, existing);
    return existing.html;
  }

  set(deckId: string, slide0Hash: string, html: string): void {
    if (this.entries.has(deckId)) {
      this.entries.delete(deckId);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(deckId, { slide0Hash, html });
  }

  has(deckId: string): boolean {
    return this.entries.has(deckId);
  }
}

export async function renderCoverPreview(
  root: string,
  id: string,
  cache: CoverPreviewCache,
): Promise<{ html: string; hit: boolean }> {
  const deck = await findDeck(root, id);
  const loaded = await loadDeck(deck);
  if (loaded.presentation.slides.length === 0) {
    throw new StudioError(422, "DECK_LOAD_FAILED", "Deck has no slides.", { path: deck.relative });
  }
  const slideId = slideIdAt(deck, loaded.presentation, 0);
  const { hash: slide0Hash } = await readSlide(deck.absolute, slideId);
  const cached = cache.get(id, slide0Hash);
  if (cached !== null) return { html: cached, hit: true };

  const html = await renderSlideDocument(loaded.presentation, 0, {
    assetBase: `/api/decks/${id}/files/`,
  });
  cache.set(id, slide0Hash, html);
  return { html, hit: false };
}
