import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Player } from "../src/ui/song/player.js";
import { type Level, SECTION, type SongSound, type Wanted } from "../src/ui/song/sound.js";

// US-82: which sections the player asks for. How it sounds is checked in real browsers (e2e/sound.spec.ts).

/** Just enough of Web Audio to count time. It makes no sound. */
class Param {
  value = 1;
  setValueAtTime() {}
  linearRampToValueAtTime() {}
  cancelScheduledValues() {}
  setTargetAtTime() {}
}
class Node {
  gain = new Param();
  pan = new Param();
  connect(to: unknown) {
    return to;
  }
  disconnect() {}
  start() {}
  stop() {}
}
class Context {
  currentTime = 0;
  destination = {};
}
beforeEach(() => {
  for (const name of ["GainNode", "StereoPannerNode", "AudioBufferSourceNode"]) vi.stubGlobal(name, Node);
  vi.stubGlobal("OfflineAudioContext", Context);
  vi.stubGlobal(
    "AudioBuffer",
    class {
      copyToChannel() {}
    },
  );
});
afterEach(() => void vi.unstubAllGlobals());

const LEVEL: Level = { peak: 0.5, soloPeak: 0.5, alone: [0.5, 0.5], exact: false };
const song = (version: number, ...pieces: string[]): SongSound => ({
  ...{ version, duration: 300, beatTimes: [0], endBeat: 600, notes: [], solo: [] },
  parts: pieces.map((piece, i) => ({ id: `part-${i}`, gain: 1, pan: 0, piece })),
});

function setup() {
  const context = new Context();
  const asked: Wanted[][] = [];
  const player = new Player(
    () => context as unknown as BaseAudioContext,
    (sections) => void asked.push(sections),
  );
  /** The worker sends some of what was asked for last. */
  const send = (version: number, wanted: Wanted[]) => {
    for (const { index, pieces } of wanted)
      player.add(
        { index, pieces: pieces.map((piece) => ({ piece, samples: new Float32Array(1) })) },
        version,
        LEVEL,
      );
  };
  const indexes = () => asked.at(-1)!.map(({ index, pieces }) => `${index}: ${pieces.join(" ")}`);
  return { context, player, asked, send, indexes };
}

it("asks only for what is missing, and again after it was let go", async () => {
  const { player, asked, send, indexes } = setup();
  player.load(song(1, "a", "b"), LEVEL);
  expect(indexes()).toEqual(["0: a b", "1: a b", "2: a b", "3: a b", "4: a b", "5: a b"]);
  send(1, asked[0]!);
  expect(asked).toHaveLength(1);
  // Only one part has another sound now.
  player.load(song(2, "a", "c"), LEVEL);
  expect(indexes()[0]).toBe("0: c");
  player.seek((40 * SECTION) / 48_000);
  expect(indexes().slice(0, 3)).toEqual(["40: a c", "39: a c", "41: a c"]);
  send(2, asked.at(-1)!);
  player.seek(0);
  expect(indexes()[0]).toBe("0: a c");
});

it("waits for every part, and goes on by itself", async () => {
  const { player, asked, send } = setup();
  player.load(song(1, "a", "b"), LEVEL);
  await player.play();
  expect(player.state).toBe("waiting");
  send(1, [{ index: 0, pieces: ["a"] }]);
  expect(player.state).toBe("waiting");
  send(1, [{ index: 0, pieces: ["b"] }]);
  expect(player.state).toBe("playing");
  send(1, asked[0]!);
  // A jump to a place without sound waits there.
  player.seek(100);
  expect([player.state, player.position]).toEqual(["waiting", 100]);
  send(1, asked.at(-1)!);
  expect(player.state).toBe("playing");
});

it("asks again for the song that plays when a newer version cannot be played", async () => {
  const { player, asked, send, indexes } = setup();
  player.load(song(1, "a"), LEVEL);
  await player.play();
  send(1, asked[0]!.slice(0, 1));
  expect(player.state).toBe("playing");
  player.load(song(2, "bad"), LEVEL);
  // What plays now comes first, then the newer version.
  expect(indexes().slice(0, 3)).toEqual(["1: a", "2: a", "0: bad"]);
  const before = asked.length;
  // The worker has forgotten its list.
  player.giveUp(2);
  expect(asked.length).toBe(before + 1);
  expect(indexes()).toEqual(["1: a", "2: a", "3: a", "4: a", "5: a"]);
  expect(player.sound!.version).toBe(1);
});

it("goes back to the version that worked, and keeps its place", () => {
  const { player, asked, send } = setup();
  player.load(song(1, "a"), LEVEL);
  send(1, asked[0]!);
  player.seek(50);
  send(1, asked.at(-1)!);
  player.load(song(2, "bad"), LEVEL);
  expect(player.sound!.version).toBe(2);
  player.giveUp(2);
  expect([player.sound!.version, player.position]).toEqual([1, 50]);
  // The very first version has nothing to go back to.
  const other = setup();
  other.player.load(song(1, "bad"), LEVEL);
  other.player.giveUp(1);
  expect(other.player.sound).toBeNull();
});

// US-89: a scene can be longer or shorter than its song.
it("goes on in silence after the song, and stops where the scene ends", async () => {
  vi.useFakeTimers();
  const { context, player, asked, send } = setup();
  const short = { ...song(1, "a"), duration: 10, endBeat: 20 };
  player.load(short, LEVEL);
  player.setLength(14);
  expect(player.end).toBe(14);
  send(1, asked[0]!);
  player.seek(9);
  await player.play();
  expect(player.state).toBe("playing");
  context.currentTime = 3;
  expect(player.position).toBeCloseTo(12, 1);
  // A jump inside the silence needs no sound.
  player.seek(11);
  expect(player.state).toBe("playing");
  // The marker stays where it is when the song changes, because there are no beats here.
  player.load({ ...song(2, "a"), duration: 10, endBeat: 10, beatTimes: [0, 1] }, LEVEL);
  expect(player.position).toBeCloseTo(11, 1);
  player.stop();
  player.seek(99);
  expect(player.position).toBe(14);
  player.setLength(6);
  expect(player.position).toBe(6);
  player.setLength(null);
  expect(player.end).toBe(10);
  vi.useRealTimers();
});

it("plays a scene without any song", async () => {
  const { context, player, asked } = setup();
  player.load({ ...song(0), duration: 5, endBeat: 5, beatTimes: [0, 1, 2, 3, 4] }, LEVEL);
  expect(player.isReady).toBe(true);
  await player.play();
  context.currentTime = 2;
  expect(player.position).toBeCloseTo(2, 1);
  expect(asked).toEqual([]);
});

it("keeps what was measured before a new version takes over", async () => {
  const { player, asked, send } = setup();
  player.load(song(1, "a"), LEVEL);
  await player.play();
  send(1, asked[0]!);
  player.load(song(2, "b"), LEVEL);
  const energy = { mix: new Float64Array([1]), parts: {} };
  player.measure(2, LEVEL, energy, true);
  expect(player.sound!.version).toBe(1);
  expect(player.energy).toBeNull();
  send(2, asked.at(-1)!);
  expect(player.sound!.version).toBe(2);
  expect(player.energy).toBe(energy);
});
