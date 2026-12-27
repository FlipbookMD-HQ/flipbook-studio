import { type Document, isAlias, isCollection, isMap, isNode, isScalar, parseDocument, visit } from "yaml";
import type { Node, Pair, YAMLMap } from "yaml";

// US-61 (tech-spec D80): changes a song by replacing only the characters of the changed value.
// Writing the file again with the YAML library would reformat lines that the user never touched.

export type SongPath = readonly (string | number)[];
/** What a song file can hold: plain data. */
export type SongValue = string | number | boolean | SongValue[] | { [key: string]: SongValue };

/** Where a new field goes: after the closest earlier one in its list that the file already has. */
const ORDERS: readonly (readonly string[])[] = [
  ["version", "seed", "duration", "beatsPerBar", "scale", "tempo", "sounds", "parts"],
  ["id", "sound", "gain", "pan", "from", "to", "rhythm", "melody"],
];

/** Text that YAML would read as something else than text. */
const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** Writes a value on one line, in the style of Score's own examples. */
export function inline(value: SongValue): string {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (typeof value === "object") {
    const fields = Object.entries(value).map(([key, item]) => `${inline(key)}: ${inline(item)}`);
    return fields.length ? `{ ${fields.join(", ")} }` : "{}";
  }
  if (typeof value !== "string") return String(value);
  return /^[A-Za-z_][\w-]*$/.test(value) && !RESERVED.test(value) ? value : JSON.stringify(value);
}

interface Edit {
  from: number;
  to: number;
  text: string;
}
const apply = (text: string, { from, to, text: next }: Edit) => text.slice(0, from) + next + text.slice(to);

const read = (text: string): Document => {
  const doc = parseDocument(text);
  if (doc.errors.length) throw new Error("A song with a mistake cannot be edited.");
  return doc;
};
const rangeOf = (node: Node): [number, number] => {
  if (!node.range) throw new Error("The song has no text to edit.");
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
 */
function unshare(text: string, path: SongPath): string {
  for (;;) {
    const doc = read(text);
    const nodes = walk(doc, path);
    const anchors = new Set(nodes.flatMap((node) => (!isAlias(node) && node.anchor ? [node.anchor] : [])));
    const last = nodes.at(-1);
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
function insertion(text: string, map: YAMLMap, key: string, value: SongValue): Edit {
  const field = `${inline(key)}: ${inline(value)}`;
  const pairs = map.items as Pair[];
  if (!pairs.length) return { ...span(rangeOf(map)), text: `{ ${field} }` };
  const order = ORDERS.find((keys) => keys.includes(key) && pairs.some((pair) => keys.includes(keyOf(pair))));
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
export function setInSong(text: string, path: SongPath, value: SongValue): string {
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
    edit = { from, to: to - (from === to ? 0 : kept.length), text: gap + inline(value) };
  } else if (isMap(parent) && typeof key === "string") {
    edit = insertion(own, parent, key, value);
  } else {
    throw new Error(`There is no place for ${path.join(".")} in this song.`);
  }
  const next = apply(own, edit);
  // Prove that only the chosen value changed, so a rare style can never damage a song silently.
  // Through JSON, so that values shared with aliases become separate ones.
  const expected = JSON.parse(JSON.stringify(read(text).toJS())) as SongValue;
  const holder = path
    .slice(0, -1)
    .reduce<unknown>((at, step) => (at as Record<string, unknown>)[step], expected);
  (holder as Record<string | number, SongValue>)[key] = value;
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
