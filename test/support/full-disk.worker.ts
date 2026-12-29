import fs from "node:fs";

// US-73: the export worker on a disk that is full after the first file.
const { writeFile } = fs.promises;
let written = 0;
fs.promises.writeFile = (async (...args: Parameters<typeof writeFile>) => {
  if (++written > 1) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  return writeFile(...args);
}) as typeof writeFile;
await import("../../src/server/song-export.worker.ts" as string);
