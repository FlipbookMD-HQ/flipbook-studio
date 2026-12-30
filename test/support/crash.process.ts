import fs from "node:fs";
import path from "node:path";

// US-88: a program that finishes one video and then stops, or that never stops by itself.
// It writes what it was given to the file in the name of the scene's folder.
interface Work {
  do: string;
  outputDir: string;
  formats: string[];
}
process.on("message", (work: Work | "cancel") => {
  if (work === "cancel") return;
  if (work.do === "check") return void process.send!({ missing: [] }, () => process.exit(0));
  fs.mkdirSync(work.outputDir, { recursive: true });
  fs.writeFileSync(path.join(work.outputDir, `main-${work.formats[0]}.mp4`), JSON.stringify(process.env));
  fs.mkdirSync(path.join(work.outputDir, ".motion-1"));
  process.send!({ step: work.formats[1], done: 5, total: 10 });
  setTimeout(() => process.exit(3), 300);
});
