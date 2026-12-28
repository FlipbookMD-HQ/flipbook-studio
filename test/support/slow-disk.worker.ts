import fs from "node:fs";

// US-73: the export worker on a slow disk. It says when it starts to write, so a test can cancel then.
const { writeFile } = fs.promises;
fs.promises.writeFile = (async (...args: Parameters<typeof writeFile>) => {
  await writeFile(...args);
  await writeFile(process.env.SLOW_DISK_MARK!, "");
  await new Promise((resolve) => setTimeout(resolve, 300));
}) as typeof writeFile;
await import("../../src/server/song-export.worker.ts" as string);
