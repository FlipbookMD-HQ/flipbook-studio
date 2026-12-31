import { createEngine } from "@flipbook-md/score/browser";
import wasm from "@flipbook-md/score/engine.wasm?url";
import { loadFile } from "./audio-files";
import { createSoundMaker, type SoundRequest } from "./sound";

// The only file of Studio's page that may run WebAssembly: the server gives it its own rules
// (tech-spec D83). Its name matters there.

const scope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<SoundRequest>) => void) | null;
};

const maker = fetch(wasm)
  .then((response) => {
    if (!response.ok) throw new Error(`The sound engine was not found (${response.status}).`);
    return response.arrayBuffer();
  })
  .then(createEngine)
  .then((engine) =>
    createSoundMaker(engine, (answer, transfer) => scope.postMessage(answer, transfer), loadFile),
  );

/** An error inside a promise would not reach the page. Outside of it, it does, as a worker error. */
const fail = (error: unknown) =>
  setTimeout(() => {
    throw error;
  });
scope.onmessage = ({ data }) => void maker.then((make) => make(data)).catch(fail);
