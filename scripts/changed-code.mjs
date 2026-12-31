import { execFileSync } from "node:child_process";
import { isDoc } from "./affected.mjs";

// For GitHub: prints whether anything but documents changed since a commit. When that is not known,
// the tests run.
let code = true;
try {
  const range = [`${process.argv[2]}...HEAD`];
  const files = execFileSync("git", ["diff", "--name-only", "--no-renames", ...range], { encoding: "utf8" });
  const all = files.split("\n").filter(Boolean);
  // A workflow is no document here: this is where it runs.
  code = !all.length || all.some((file) => !isDoc(file) || file.startsWith(".github/workflows/"));
} catch {
  // A new branch has no commit before it.
}
console.log(`code=${code}`);
