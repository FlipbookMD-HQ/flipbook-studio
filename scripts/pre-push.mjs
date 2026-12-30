import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Runs every check before a push, and remembers which content passed, so that nothing runs twice.
// Without anything on stdin (`npm run ci`), it checks what is committed now.

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const isPush = !process.argv.includes("--now");
const [HEAD, tree] = [git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")];
const passed = path.resolve(git("rev-parse", "--git-common-dir"), "local-ci-passed");
const known = () => new Set(existsSync(passed) ? readFileSync(passed, "utf8").split("\n") : []);

if (isPush) {
  // One line for each branch or tag: local name, local commit, remote name, remote commit.
  const commits = readFileSync(0, "utf8")
    .split("\n")
    .map((line) => line.split(" ")[1])
    .filter((commit) => commit && !/^0+$/.test(commit));
  const open = commits.filter((commit) => !known().has(git("rev-parse", `${commit}^{tree}`)));
  if (!open.length) {
    console.log("Nothing new to check.");
    process.exit(0);
  }
  if (open.some((commit) => git("rev-parse", `${commit}^{commit}`) !== HEAD))
    stop(
      "Only the branch that is checked out can be checked. Switch to the one that you push, then push again.",
    );
}
if (git("status", "--porcelain"))
  stop(
    "There are changes that are not committed, so the checks would not test what is pushed. Commit or stash them.",
  );

// Git tells its hooks where the repository is. The tests make repositories of their own.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const { status } = spawnSync("npx", ["--no-install", "lefthook", "run", "local-ci", "--force"], {
  env,
  stdio: ["ignore", "inherit", "inherit"],
});
if (status !== 0) stop("The local checks failed, so nothing was pushed.");
if (git("status", "--porcelain") || git("rev-parse", "HEAD") !== HEAD)
  stop("The files changed during the checks. Run them again.");
appendFileSync(passed, `${tree}\n`);
