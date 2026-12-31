import {
  type Document,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  visit,
} from "yaml";
import type { Node, Pair, YAMLMap } from "yaml";

// US-61 (tech-spec D80): changes a song by replacing only the characters of the changed value.
// Writing the file again with the YAML library would reformat lines that the user never touched.

export type SongPath = readonly (string | number)[];
/** What a song file can hold: plain data. */
export type SongValue = string | number | boolean | SongValue[] | { [key: string]: SongValue };

/** Where a new field goes: after the closest earlier one in its list that the file already has. */
const ORDERS: readonly (readonly string[])[] = [
  ["version", "seed", "duration", "beatsPerBar", "scale", "tempo", "sounds", "parts"],
  [
    "id",
    "sound",
    "gain",
    "pan",
    "mute",
    "seed",
    "seedName",
    "from",
    "to",
    "blocks",
    "rhythm",
    "melody",
    "notes",
    "audio",
    "effects",
  ],
  // US-66: a recording.
  ["src", "at", "from", "to"],
  ["kind", "partials", "ratio", "index", "modes", "decay", "filter", "cutoff", "q", "pitch", "envelope"],
  ["attack", "decay", "sustain", "release"],
  // US-87: scenes.
  ["version", "duration", "fps", "timing", "background", "nodes", "animations", "framing"],
  // US-90: an object of a scene.
  [
    ...["id", "type", "space", "parent", "src", "idle", "kind", "shape", "text", "position", "rotation"],
    ...["scale", "size", "textSize", "align", "intensity", "color", "opacity", "visible"],
  ],
  ["camera", "nodes"],
  // US-68: an animation of a scene, and one of its keyframes.
  ["target", "on", "every", "offset", "part", "clip", "from", "to", "length", "ease", "keys"],
  ["time", "value", "ease"],
  // US-84: an effect of a part.
  ["kind", "type", "cutoff", "q", "time", "size", "feedback", "mix", "bypass"],
];

/** Text that YAML would read as something else than text. */
const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** Writes a value on one line, in the style of Score's own examples. */
export function inline(value: SongValue): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (typeof value === "object") {
    const fields = Object.entries(value).map(
      // US-68: scenes use "on" as a name everywhere, and Motion reads it as one.
      ([key, item]) => `${key === "on" ? key : inline(key)}: ${inline(item)}`,
    );
    return fields.length ? `{ ${fields.join(", ")} }` : "{}";
  }
  if (typeof value !== "string") return String(value);
  return /^[A-Za-z_][\w./-]*$/.test(value) && !RESERVED.test(value) ? value : JSON.stringify(value);
}

interface Edit {
  from: number;
  to: number;
  text: string;
}
const apply = (text: string, { from, to, text: next }: Edit) => text.slice(0, from) + next + text.slice(to);

/**
 * US-90: one change looks at the same text many times, and a drag makes a change for every picture of
 * the screen. Nothing here ever changes a document, so the last ones can be used again.
 */
const documents = new Map<string, Document>();
const MOST_DOCUMENTS = 6;
const read = (text: string): Document => {
  const known = documents.get(text);
  if (known) return known;
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error("A file with a mistake cannot be edited.");
  if (documents.size >= MOST_DOCUMENTS) documents.delete(documents.keys().next().value!);
  documents.set(text, doc);
  return doc;
};
const rangeOf = (node: Node): [number, number] => {
  if (!node.range) throw new Error("The file has no text to edit.");
  return [node.range[0], node.range[1]];
};

/** The node at a path, with every node on the way to it. Stops early at an alias or a gap. */
function walk(doc: Document, path: SongPath): Node[] {
  const nodes: Node[] = [];
  let node: unknown = doc.contents;
  for (let depth = 0; ; depth++) {
    if (!isNode(node)) return nodes;
    nodes.push(node);
    if (depth === path.length || !isCollection(node)) return nodes;
    node = node.get(path[depth], true);
  }
}

/**
 * A value can be shared in the file with an anchor and aliases. An edit must change only the
 * chosen place, so an alias on the way to it, or one that repeats it, first gets its own copy.
 * When the value itself goes away, that also counts for everything inside it.
 */
function unshare(text: string, path: SongPath, goes = true): string {
  for (;;) {
    const doc = read(text);
    const nodes = walk(doc, path);
    const anchors = new Set(nodes.flatMap((node) => (!isAlias(node) && node.anchor ? [node.anchor] : [])));
    const last = nodes.at(-1);
    if (goes && nodes.length > path.length) {
      visit(last!, {
        Node(_, node) {
          if (!isAlias(node) && node.anchor) anchors.add(node.anchor);
        },
      });
    }
    let found: Node | undefined = isAlias(last) ? last : undefined;
    visit(doc, {
      Alias(_, alias) {
        if (found || !anchors.has(alias.source)) return undefined;
        found = alias;
        return visit.BREAK;
      },
    });
    if (!found) return text;
    const [from, to] = rangeOf(found);
    text = apply(text, { from, to, text: inline(found.toJS(doc) as SongValue) });
  }
}

const keyOf = (pair: Pair) => (isScalar(pair.key) ? String(pair.key.value) : "");
const endOf = (pair: Pair): number => {
  const node = isNode(pair.value) && pair.value.range ? pair.value : (pair.key as Node);
  return rangeOf(node)[1];
};

/** Adds a field to a group, in the group's own style. */
function insertion(text: string, map: YAMLMap, key: string, written: string): Edit {
  const field = `${inline(key)}:${/^\s/.test(written) ? "" : " "}${written}`;
  const pairs = map.items as Pair[];
  if (!pairs.length) return { ...span(rangeOf(map)), text: `{ ${field} }` };
  // Lists share some names, so the one that has the most of these fields counts.
  const shared = (keys: readonly string[]) => pairs.filter((pair) => keys.includes(keyOf(pair))).length;
  const order = ORDERS.filter((keys) => keys.includes(key) && shared(keys)).reduce<
    readonly string[] | undefined
  >((best, keys) => (best && shared(best) >= shared(keys) ? best : keys), undefined);
  const before = order ? order.slice(0, order.indexOf(key)) : [];
  const after = order ? pairs.findLast((pair) => before.includes(keyOf(pair))) : pairs.at(-1);
  if (map.flow) {
    if (after) return { ...span([endOf(after), endOf(after)]), text: `, ${field}` };
    const start = rangeOf(pairs[0]!.key as Node)[0];
    return { from: start, to: start, text: `${field}, ` };
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const start = rangeOf(pairs[0]!.key as Node)[0];
  const indent = " ".repeat(start - (text.lastIndexOf("\n", start - 1) + 1));
  if (!after) return { from: start, to: start, text: `${field}${newline}${indent}` };
  // Go back over the space that ends a block, then on to the end of that line and its comment.
  const end = text.slice(0, endOf(after)).trimEnd().length;
  const line = /[^\r\n]*/y;
  line.lastIndex = end;
  const at = end + line.exec(text)![0].length;
  return { from: at, to: at, text: `${newline}${indent}${field}` };
}
const span = ([from, to]: [number, number]) => ({ from, to });

/** Sets one value in a song's text. All other text, comments included, stays as it is. */
export function setInSong(text: string, path: SongPath, value: SongValue, written = inline(value)): string {
  const own = unshare(text, path);
  const doc = read(own);
  const parent = doc.getIn(path.slice(0, -1), true) ?? (path.length === 1 ? doc.contents : undefined);
  const key = path.at(-1)!;
  let edit: Edit;
  const node = isCollection(parent) ? parent.get(key, true) : undefined;
  if (isNode(node)) {
    const [from, to] = rangeOf(node);
    // `key:` with nothing after it has an empty place for its value.
    const gap = from === to && !/\s/.test(own[from - 1] ?? "") ? " " : "";
    // A block ends after its last line, so keep the line break that belongs to the next field.
    const kept = own.slice(from, to).match(/\s*$/)![0];
    edit = { from, to: to - (from === to ? 0 : kept.length), text: gap + written };
  } else if (isMap(parent) && typeof key === "string") {
    edit = insertion(own, parent, key, written);
  } else {
    throw new Error(`There is no place for ${path.join(".")} in this file.`);
  }
  return proven(text, apply(own, edit), path, (holder) => (holder[key] = value));
}

/** What the file says at a path, before Score fills in defaults and turns notes into numbers. */
export const valueAt = (text: string, path: SongPath): SongValue =>
  path.reduce<unknown>((at, step) => (at as Fields)[step], read(text).toJS()) as SongValue;

/** Removes a field from a group, with its line and the comment on it. */
export function removeFromSong(text: string, path: SongPath): string {
  const own = unshare(text, path);
  const map = read(own).getIn(path.slice(0, -1), true);
  const key = path.at(-1)!;
  const pairs = isMap(map) ? (map.items as Pair[]) : [];
  const index = pairs.findIndex((pair) => keyOf(pair) === key);
  if (!isMap(map) || index < 0) throw new Error(`There is no ${path.join(".")} in this file.`);
  const startOf = (pair: Pair) => rangeOf(pair.key as Node)[0];
  const [before, pair, after] = [pairs[index - 1], pairs[index]!, pairs[index + 1]];
  let [from, to] = [startOf(pair), endOf(pair)];
  let rest = "";
  if (!before && !after) {
    [from, to] = rangeOf(map);
    rest = "{}" + own.slice(from, to).match(/\s*$/)![0];
  } else if (!before && map.flow) {
    to = startOf(after!);
  } else if (!before) {
    // Up to the next line that is not empty: a comment there belongs to the next field.
    to = own.slice(0, to).trimEnd().length;
    const rest = /[^\r\n]*\s*/y;
    rest.lastIndex = to;
    to += rest.exec(own)![0].length;
  } else if (map.flow) {
    from = endOf(before);
  } else {
    // Whole lines, with the line break before them.
    from = own.lastIndexOf("\n", from - 1);
    if (own[from - 1] === "\r") from--;
    to = own.slice(0, to).trimEnd().length;
    const line = /[^\r\n]*/y;
    line.lastIndex = to;
    to += line.exec(own)![0].length;
  }
  return proven(text, apply(own, { from, to, text: rest }), path, (holder) => delete holder[key]);
}

/** Gives a field another name. Its value, place and comments stay. */
export function renameInSong(text: string, path: SongPath, name: string): string {
  const own = unshare(text, path.slice(0, -1), false);
  const map = read(own).getIn(path.slice(0, -1), true);
  const key = String(path.at(-1));
  const pair = isMap(map) ? (map.items as Pair[]).find((pair) => keyOf(pair) === key) : undefined;
  if (!pair) throw new Error(`There is no ${path.join(".")} in this file.`);
  const [from, to] = rangeOf(pair.key as Node);
  return proven(text, apply(own, { from, to, text: inline(name) }), path, (holder) => {
    holder[name] = holder[key]!;
    delete holder[key];
  });
}

/** US-65: a list of a song, with where the dash of each item is. A one-line list has none. */
function listAt(text: string, path: SongPath): { items: Node[]; dashes: number[] | null } {
  const doc = parseDocument(text, { keepSourceTokens: true });
  const list = doc.getIn(path, true);
  if (doc.errors.length || !isSeq(list)) throw new Error(`There is no list ${path.join(".")} in this file.`);
  const items = list.items as Node[];
  if (list.flow || list.srcToken?.type !== "block-seq") return { items, dashes: null };
  const dashes = list.srcToken.items.flatMap(({ start }) =>
    start.flatMap((token) => (token.type === "seq-item-ind" ? [token.offset] : [])),
  );
  return { items, dashes };
}
/** Where the text of a value stops, without the empty lines and comments after it. */
function contentEnd(node: Node): number {
  if (isCollection(node) && !node.flow) {
    const last = node.items.at(-1);
    if (isNode(last)) return contentEnd(last);
    if (last)
      return isNode((last as Pair).value) ? contentEnd((last as Pair).value as Node) : endOf(last as Pair);
  }
  return rangeOf(node)[1];
}
const lineStart = (text: string, at: number) => text.lastIndexOf("\n", at - 1) + 1;
/** The end of the line, before its line break. */
const lineEnd = (text: string, at: number) => {
  const rest = /[^\r\n]*/y;
  rest.lastIndex = at;
  return at + rest.exec(text)![0].length;
};

/** Puts a copy of an item right after it, with the same style and comments. */
export function copyInSong(text: string, path: SongPath): string {
  const [list, index] = [path.slice(0, -1), path.at(-1) as number];
  const own = unshare(text, list, false);
  const { items } = listAt(own, list);
  const item = items[index];
  if (!item) throw new Error(`There is no ${path.join(".")} in this file.`);
  const value = valueAt(own, path);
  // A name for a shared value can be given only once, so such a part is written anew.
  const written = shares(item) ? inline(value) : own.slice(rangeOf(item)[0], contentEnd(item));
  return insertInSong(own, [...list, index + 1], value, written);
}

/** Whether something in it has a name that other places use, or uses such a name. */
function shares(item: Node): boolean {
  let found = false;
  visit(item, {
    Node(_, node) {
      if (isAlias(node) || node.anchor) found = true;
    },
  });
  return found;
}

/** US-90: puts an item at another place in its list. Comments between items stay where they are. */
export function moveInSong(text: string, list: SongPath, from: number, to: number): string {
  if (from === to) return text;
  const own = unshare(text, [...list, from]);
  const { items, dashes } = listAt(own, list);
  const item = items[from];
  if (!item) throw new Error(`There is no ${[...list, from].join(".")} in this file.`);
  const value = valueAt(own, [...list, from]);
  const end = contentEnd(item);
  // The comment on its last line belongs to it.
  const written = shares(item)
    ? inline(value)
    : own.slice(rangeOf(item)[0], dashes ? lineEnd(own, own.slice(0, end).trimEnd().length) : end);
  return insertInSong(removeItemFromSong(own, [...list, from]), [...list, to], value, written);
}

/** Puts a new item into a list, which may be empty or missing. `written` is its text, if it has a style. */
export function insertInSong(
  text: string,
  path: SongPath,
  value: SongValue,
  written = inline(value),
): string {
  const [list, index] = [path.slice(0, -1), path.at(-1) as number];
  let own = unshare(text, list, false);
  if (read(own).getIn(list) == null) own = text = setInSong(own, list, []);
  const { items, dashes } = listAt(own, list);
  const add = (from: number, to: number, added: string) =>
    proven(text, apply(own, { from, to, text: added }), path, (holder) =>
      (holder as unknown as SongValue[]).splice(index, 0, value),
    );
  const newline = own.includes("\r\n") ? "\r\n" : "\n";
  if (index === 0 && !items.length) {
    const [from, to] = rangeOf(read(own).getIn(list, true) as Node);
    // A list of the whole file gets a line for each item.
    if (list.length > 1) return add(from, to, `[${written}]`);
    return add(own.slice(0, from).trimEnd().length, to, `${newline}  - ${written}`);
  }
  if (index === 0) {
    const [first, dash] = [rangeOf(items[0]!)[0], dashes?.[0]];
    if (dash === undefined) return add(first, first, `${written}, `);
    return add(
      dash,
      dash,
      `${own.slice(dash, first)}${written.trimEnd()}${newline}${own.slice(lineStart(own, dash), dash)}`,
    );
  }
  const before = items[index - 1];
  if (!before) throw new Error(`There is no place for ${path.join(".")} in this file.`);
  let at = contentEnd(before);
  let added = `, ${written}`;
  if (dashes) {
    const dash = dashes[index - 1]!;
    const start = rangeOf(before)[0];
    const column = dash - lineStart(own, dash);
    // Lines after the first one only fit when the item starts in the same column.
    const space = start - lineStart(own, start) - column - 1;
    at = lineEnd(own, own.slice(0, at).trimEnd().length);
    added = `${newline}${own.slice(lineStart(own, dash), dash)}-${" ".repeat(Math.max(1, space))}${written.trimEnd()}`;
  }
  return add(at, at, added);
}

/** Removes an item of a list. Comments between items stay. */
export function removeItemFromSong(text: string, path: SongPath): string {
  const [list, index] = [path.slice(0, -1), path.at(-1) as number];
  const own = unshare(text, path);
  const { items, dashes } = listAt(own, list);
  const item = items[index];
  if (!item) throw new Error(`${path.join(".")} cannot be removed from this file.`);
  let [from, to] = [rangeOf(item)[0], contentEnd(item)];
  if (dashes) {
    from = lineStart(own, dashes[index]!);
    to = lineEnd(own, own.slice(0, to).trimEnd().length);
    const newline = /\r?\n/y;
    newline.lastIndex = to;
    const found = newline.exec(own);
    if (found) to += found[0].length;
    else from = own.slice(0, from).replace(/\r?\n$/, "").length;
  } else if (index > 0) {
    from = contentEnd(items[index - 1]!);
  } else if (items[1]) {
    to = rangeOf(items[1])[0];
  }
  let next = apply(own, { from, to, text: "" });
  if (dashes && items.length === 1) {
    // Without items, the dashes that made it a list are gone.
    const map = read(own).getIn(list.slice(0, -1), true) as YAMLMap;
    const key = (map.items as Pair[]).find((pair) => keyOf(pair) === String(list.at(-1)))!.key as Node;
    const at = own.indexOf(":", rangeOf(key)[1]) + 1;
    next = apply(next, { from: at, to: at, text: " []" });
  }
  return proven(text, next, path, (holder) => (holder as unknown as SongValue[]).splice(index, 1));
}

/** US-64: what to do with the items of a list. Places count before any item goes away. */
export interface ListChange {
  change?: ReadonlyMap<number, SongValue>;
  remove?: ReadonlySet<number>;
  /** They come after the last one. */
  add?: readonly SongValue[];
}

/** The items after a change. Items that stay are the same ones as before. */
export const changedList = <T>(
  items: readonly T[],
  change: { change?: ReadonlyMap<number, T>; remove?: ReadonlySet<number>; add?: readonly T[] },
): T[] => [
  ...items.map((item, i) => change.change?.get(i) ?? item).filter((_, i) => !change.remove?.has(i)),
  ...(change.add ?? []),
];

/** A list with a line for each item, or on one line where the file has no lines of its own. */
export function setListInSong(text: string, path: SongPath, value: SongValue[]): string {
  const holder = read(text).getIn(path.slice(0, -1), true);
  if (!value.length || !isMap(holder) || holder.flow || !holder.items.length)
    return setInSong(text, path, value);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const start = rangeOf((holder.items[0] as Pair).key as Node)[0];
  const indent = " ".repeat(start - lineStart(text, start) + 2);
  return setInSong(text, path, value, value.map((item) => `${newline}${indent}- ${inline(item)}`).join(""));
}

/**
 * Changes many items of a list at once, because a file with thousands of them takes a while to read.
 * Lines of items that stay are not touched.
 */
export function editListInSong(text: string, path: SongPath, wanted: ListChange): string {
  const { change = new Map<number, SongValue>(), remove = new Set<number>(), add = [] } = wanted;
  let own = unshare(text, path);
  const next = changedList(valueAt(own, path) as SongValue[], wanted);
  if ([...change.keys(), ...remove].some((i) => !isNode(read(own).getIn([...path, i], true))))
    throw new Error(`${path.join(".")} has fewer items in this file.`);
  const isEnded = own.endsWith("\n");
  const newline = own.includes("\r\n") ? "\r\n" : "\n";
  if (!isEnded) own += newline;
  const { items, dashes } = listAt(own, path);
  const gone = items.filter((_, i) => remove.has(i)).length;
  if (gone === items.length || (gone && !dashes)) return setListInSong(text, path, next);
  /** The start of the line after an item. */
  const after = (item: Node) => {
    const end = lineEnd(
      own,
      own.slice(rangeOf(item)[0], contentEnd(item)).trimEnd().length + rangeOf(item)[0],
    );
    return own.indexOf("\n", end) + 1;
  };
  const edits: Edit[] = [];
  for (const [i, value] of change) {
    if (remove.has(i)) continue;
    edits.push({ from: rangeOf(items[i]!)[0], to: contentEnd(items[i]!), text: inline(value) });
  }
  for (const i of dashes ? remove : [])
    edits.push({ from: lineStart(own, dashes![i]!), to: after(items[i]!), text: "" });
  if (add.length) {
    const last = items.at(-1)!;
    const at = dashes ? after(last) : contentEnd(last);
    const dash = dashes?.at(-1);
    const indent = dash === undefined ? "" : own.slice(lineStart(own, dash), dash);
    const written = add.map((item) =>
      dashes ? `${indent}- ${inline(item)}${newline}` : `, ${inline(item)}`,
    );
    edits.push({ from: at, to: at, text: written.join("") });
  }
  // From the end, so that the places before it stay right.
  edits.sort((a, b) => b.from - a.from || b.to - a.to);
  const pieces: string[] = [];
  let rest = own.length;
  for (const { from, to, text } of edits) {
    pieces.push(own.slice(to, rest), text);
    rest = from;
  }
  let result = own.slice(0, rest) + pieces.reverse().join("");
  if (!isEnded) result = result.slice(0, -newline.length);
  return proven(text, result, path, (holder) => (holder[path.at(-1)!] = next));
}

type Fields = Record<string | number, SongValue>;

/**
 * Proves that only the chosen value changed, so a rare style can never damage a song silently.
 * Goes through JSON, so that values shared with aliases become separate ones.
 */
function proven(text: string, next: string, path: SongPath, change: (holder: Fields) => void): string {
  const expected = JSON.parse(JSON.stringify(read(text).toJS())) as SongValue;
  change(path.slice(0, -1).reduce<unknown>((at, step) => (at as Fields)[step], expected) as Fields);
  if (canonical(read(next).toJS() as SongValue) !== canonical(expected)) {
    throw new Error(`${path.join(".")} could not be changed safely in this file.`);
  }
  return next;
}

/** The same text for the same data, whatever the order of its fields. */
function canonical(value: SongValue): string {
  return JSON.stringify(value, (_, item: SongValue) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}
