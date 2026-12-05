import { loadPresentation, readSlide, type Presentation, type SlideDraft } from "@flipbook-md/core";
import type {
  CompareChangedField,
  ComparedSlide,
  ComparedSlideSide,
  DeckComparison,
  Version,
  VersionRef,
} from "../../shared/api.js";
import { loadDeck, slideIdAt } from "../decks.js";
import { StudioError } from "../errors.js";
import type { DeckEntry } from "../workspace.js";
import type { VersionCopies, VersionCopy } from "./copies.js";
import type { DeckHistoryService } from "./versions.js";

// US-28 (tech-spec D47): compare any two deck versions (`sha` via versionCopy or `"now"` on disk)
// side by side. Strictly read-only: never modifies workspace files, git index, or undo journals.

interface EndpointData {
  ref: VersionRef;
  version: Version | null;
  title: string;
  dirty: boolean;
  sides: ComparedSlideSide[];
}

function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

export function diffDrafts(a: SlideDraft, b: SlideDraft): CompareChangedField[] {
  const changed: CompareChangedField[] = [];
  if (a.markdown !== b.markdown) changed.push("markdown");
  if ((a.title ?? null) !== (b.title ?? null)) changed.push("title");
  if ((a.template ?? null) !== (b.template ?? null)) changed.push("template");
  if ((a.type ?? null) !== (b.type ?? null)) changed.push("type");
  if (a.notes !== b.notes) changed.push("notes");
  if (!sameRecord(a.directives, b.directives)) changed.push("directives");
  return changed;
}

async function loadCopy(copy: VersionCopy): Promise<Presentation> {
  try {
    return (await loadPresentation(copy.deckPath, { blueprint: "evaluate" })).presentation;
  } catch (error) {
    throw new StudioError(
      422,
      "DECK_LOAD_FAILED",
      `That version of the deck doesn't load: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function loadEndpoint(
  deck: DeckEntry,
  deckId: string,
  target: string,
  deps: { versions: DeckHistoryService; copies: VersionCopies },
): Promise<EndpointData> {
  if (target === "now") {
    const { presentation } = await loadDeck(deck);
    const state = await deps.versions.state(deck);
    const dirty = state.state === "ready" ? state.dirty : false;
    const sides = await Promise.all(
      presentation.slides.map(async (slide, index): Promise<ComparedSlideSide> => {
        const slideId = slideIdAt(deck, presentation, index);
        const read = await readSlide(deck.absolute, slideId);
        return {
          slideId,
          index,
          title: slide.title,
          draft: read.draft,
          previewUrl: `/api/decks/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(slideId)}/preview`,
        };
      }),
    );
    return {
      ref: { kind: "now" },
      version: null,
      title: presentation.title || deck.relative,
      dirty,
      sides,
    };
  }

  const copy = await deps.copies.copy(deck, target);
  const version = await deps.versions.version(deck, target);
  const presentation = await loadCopy(copy);
  const sides = await Promise.all(
    presentation.slides.map(async (slide, index): Promise<ComparedSlideSide> => {
      const slideId = slideIdAt(deck, presentation, index);
      const read = await readSlide(copy.deckPath, slideId);
      return {
        slideId,
        index,
        title: slide.title,
        draft: read.draft,
        previewUrl: `/api/decks/${encodeURIComponent(deckId)}/versions/${encodeURIComponent(target)}/slides/${encodeURIComponent(slideId)}/preview`,
      };
    }),
  );
  return {
    ref: { kind: "version", sha: target },
    version,
    title: presentation.title || deck.relative,
    dirty: false,
    sides,
  };
}

function pairFolderSlides(left: ComparedSlideSide[], right: ComparedSlideSide[]): ComparedSlide[] {
  const leftByKey = new Map(left.map((side) => [side.slideId, side]));
  const rightKeys = new Set(right.map((side) => side.slideId));

  const slides: ComparedSlide[] = right.map((r) => {
    const l = leftByKey.get(r.slideId) ?? null;
    if (!l) {
      return { key: r.slideId, status: "added", left: null, right: r, changedFields: [] };
    }
    const changedFields = diffDrafts(l.draft, r.draft);
    return {
      key: r.slideId,
      status: changedFields.length ? "changed" : "same",
      left: l,
      right: r,
      changedFields,
    };
  });

  for (const l of left) {
    if (rightKeys.has(l.slideId)) continue;
    const removed: ComparedSlide = {
      key: l.slideId,
      status: "removed",
      left: l,
      right: null,
      changedFields: [],
    };
    slides.splice(Math.min(l.index, slides.length), 0, removed);
  }

  return slides;
}

function pairSingleFileSlides(left: ComparedSlideSide[], right: ComparedSlideSide[]): ComparedSlide[] {
  const max = Math.max(left.length, right.length);
  const slides: ComparedSlide[] = [];
  for (let i = 0; i < max; i += 1) {
    const l = left[i] ?? null;
    const r = right[i] ?? null;
    const key = `#${i}`;
    if (!l && r) {
      slides.push({ key, status: "added", left: null, right: r, changedFields: [] });
    } else if (l && !r) {
      slides.push({ key, status: "removed", left: l, right: null, changedFields: [] });
    } else if (l && r) {
      const changedFields = diffDrafts(l.draft, r.draft);
      slides.push({
        key,
        status: changedFields.length ? "changed" : "same",
        left: l,
        right: r,
        changedFields,
      });
    }
  }
  return slides;
}

export async function compareDeckVersions(
  deck: DeckEntry,
  deckId: string,
  from: string,
  to: string,
  deps: { versions: DeckHistoryService; copies: VersionCopies },
): Promise<DeckComparison> {
  if (from === to) {
    throw new StudioError(422, "VALIDATION_FAILED", "Choose two different versions to compare.", {
      details: { field: "to" },
    });
  }

  const [left, right] = await Promise.all([
    loadEndpoint(deck, deckId, from, deps),
    loadEndpoint(deck, deckId, to, deps),
  ]);

  const slides =
    deck.kind === "folder"
      ? pairFolderSlides(left.sides, right.sides)
      : pairSingleFileSlides(left.sides, right.sides);

  const summary = { same: 0, changed: 0, added: 0, removed: 0 };
  for (const slide of slides) summary[slide.status] += 1;

  return {
    deckId,
    left: { ref: left.ref, version: left.version, title: left.title },
    right: { ref: right.ref, version: right.version, title: right.title, dirty: right.dirty },
    summary,
    slides,
  };
}
