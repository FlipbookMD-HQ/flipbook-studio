import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { affected } from "./affected.mjs";

// Runs the checks of this repository. See CONTRIBUTING.md.
//   npm run check          what the changes since the last check can break, also when not committed
//   npm run ci             everything, before a merge into main or a release
//   ... -- --fast          uses the whole computer
//   ... -- --plan          only says what it would run
// The git hook runs the first before a push, and the second for main and for tags.

const has = (flag) => process.argv.includes(flag);
const isPush = has("--push");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1e8 }).trim();
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

const common = path.resolve(git("rev-parse", "--git-common-dir"));
/** Lists that every worktree shares: what passed, by the content of the files. */
const list = (name) => {
  const file = path.join(common, name);
  return {
    has: (line) => existsSync(file) && readFileSync(file, "utf8").split("\n").includes(line),
    add: (line) => appendFileSync(file, `${line}\n`),
  };
};
const full = list("local-ci-passed");
const quick = list("local-check-passed");
const steps = list("local-ci-steps");
const treeOf = (commit) => git("rev-parse", `${commit}^{tree}`);

let isFull = has("--full");
const HEAD = git("rev-parse", "HEAD");
if (isPush) {
  // One line for each branch or tag: local name, local commit, remote name, remote commit.
  const pushed = readFileSync(0, "utf8")
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([, commit]) => commit && !/^0+$/.test(commit));
  isFull = pushed.some(([, , remote]) => /^refs\/(heads\/main$|tags\/)/.test(remote));
  const isDone = (tree) => full.has(tree) || (!isFull && quick.has(tree));
  const open = pushed.map(([, commit]) => commit).filter((commit) => !isDone(treeOf(commit)));
  if (!open.length) {
    console.log("Nothing new to check.");
    process.exit(0);
  }
  if (open.some((commit) => git("rev-parse", `${commit}^{commit}`) !== HEAD))
    stop(
      "Only the branch that is checked out can be checked. Switch to the one that you push, then push again.",
    );
}
const isDirty = () => git("status", "--porcelain") !== "";
if (isDirty() && (isPush || isFull) && !has("--plan"))
  stop(
    "There are changes that are not committed, so the checks would not test what is pushed. Commit or stash them.",
  );
const tree = treeOf(HEAD);

/** The newest commit that passed, or where this branch left main. */
function lastChecked() {
  for (const line of git("log", "--first-parent", "-n", "300", "--format=%H %T").split("\n")) {
    const [commit, tree] = line.split(" ");
    if (full.has(tree) || quick.has(tree)) return commit;
  }
  return git("merge-base", "HEAD", "origin/main");
}
const lines = (text) => text.split("\n").filter(Boolean);

// Git tells its hooks where the repository is. The tests make repositories of their own.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const isFast = has("--fast");
const cores = os.availableParallelism();
/** Enough to be quick, and the computer can still be used. */
const share = isFast ? cores : Math.max(1, Math.floor(cores / 2));
const windows = Math.max(1, isFast ? cores : Math.floor(cores / 4));

const running = new Set();
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    for (const child of running) child.kill(signal);
    process.exit(130);
  });
/** Resolves with whether it passed. Its output appears when it fails, or at once with `live`. */
function run({ name, command, timed = false, live = false, extra = {} }) {
  const start = Date.now();
  // Tests that measure time need their turn. Everything else waits for the person at the computer.
  const isPolite = !timed && !isFast && process.platform !== "win32";
  const [program, ...args] = isPolite ? ["nice", "-n", "10", ...command] : command;
  const child = spawn(program, args, {
    env: { ...env, ...extra },
    stdio: ["ignore", live ? "inherit" : "pipe", live ? "inherit" : "pipe"],
    shell: process.platform === "win32",
  });
  running.add(child);
  let output = "";
  child.stdout?.on("data", (data) => (output += data));
  child.stderr?.on("data", (data) => (output += data));
  return new Promise((resolve) => {
    const done = (ok) => {
      running.delete(child);
      if (!ok && !live) console.log(output);
      console.log(`${ok ? "✓" : "✗"} ${name} · ${((Date.now() - start) / 1000).toFixed(1)}s`);
      resolve(ok);
    };
    child.on("error", (error) => {
      output += error.message;
      done(false);
    });
    child.on("close", (code) => done(code === 0));
  });
}
const npx = (...args) => ["npx", "--no-install", ...args];

const build = { name: "build", command: ["npm", "run", "build"] };
const lint = { name: "lint", command: ["npm", "run", "lint"] };
const types = { name: "types", command: ["npm", "run", "typecheck"] };
const audit = { name: "audit", command: ["npm", "audit", "--audit-level=high"] };
const pack = { name: "package", command: ["npm", "pack", "--dry-run", "--ignore-scripts"] };
const units = (...args) => ({
  name: "unit tests",
  command: npx("vitest", "run", "--reporter=dot", `--maxWorkers=${share}`, ...args),
});

/** Each group has its own list of failures, so a second run can start there. */
const failures = (group) => path.join(common, "browser-failures", tree, `${group}.json`);
function browser(group, projects, { timed = false, specs = [], again = false, passWithNone = false } = {}) {
  const count = timed ? 1 : windows;
  const args = [...specs.map((spec) => `e2e/${spec}`), ...projects.map((name) => `--project=${name}`)];
  const flags = ["--reporter=line", `--workers=${count}`, ...(again ? ["--last-failed"] : [])];
  return {
    name: `browser tests: ${group}`,
    command: npx("playwright", "test", ...args, ...flags, ...(passWithNone ? ["--pass-with-no-tests"] : [])),
    timed,
    live: true,
    extra: { PLAYWRIGHT_LAST_RUN_OUTPUT_FILE: failures(group) },
  };
}
/** Whether an earlier run went through this group to its end, and some tests failed. */
function hasFailures(group) {
  try {
    const { status, failedTests } = JSON.parse(readFileSync(failures(group), "utf8"));
    return status === "failed" && failedTests.length > 0;
  } catch {
    return false;
  }
}

/** One stage after the other; what is in one stage runs together. */
async function go(stages, remember = false) {
  for (const stage of stages) {
    const open = stage.filter(({ name }) => !remember || !steps.has(`${tree} ${name}`));
    for (const step of stage) if (!open.includes(step)) console.log(`✓ ${step.name} · passed before`);
    const results = await Promise.all(open.map(async (step) => [step, await run(step)]));
    for (const [step, ok] of results) {
      // The build is a file on the disk, not only a result.
      if (ok && remember && step !== build) steps.add(`${tree} ${step.name}`);
    }
    if (results.some(([, ok]) => !ok)) {
      const next = isFull ? " Run it again to repeat only what failed or did not run." : "";
      stop(`${isPush ? "A check failed, so nothing was pushed." : "A check failed."}${next}`);
    }
  }
}
function show(stages) {
  for (const stage of stages) console.log(stage.map(({ command }) => command.join(" ")).join("\n"));
  process.exit(0);
}
const unchanged = () => {
  if (isDirty() || git("rev-parse", "HEAD") !== HEAD)
    stop("The files changed during the checks. Run them again.");
};

if (isFull) {
  mkdirSync(path.dirname(failures("x")), { recursive: true });
  const group = (name, projects, timed) => [browser(name, projects, { timed, again: hasFailures(name) })];
  const stages = [
    [build],
    [lint, types, pack, audit],
    [units()],
    group("pages", ["pages"], false),
    // Alone, because load would change what they measure.
    group("timed", ["chromium", "firefox", "webkit"], true),
    group("exports", ["exports"], true),
  ];
  if (has("--plan")) show(stages);
  // Asked for once more after everything passed: then nothing is skipped.
  await go(stages, !full.has(tree));
  unchanged();
  full.add(tree);
  rmSync(path.dirname(failures("x")), { recursive: true, force: true });
  console.log("Everything passed.");
} else {
  const base = lastChecked();
  const files = [
    ...new Set([
      ...lines(git("diff", "--name-only", "--no-renames", base)),
      ...lines(git("ls-files", "--others", "--exclude-standard")),
    ]),
  ];
  const { docsOnly, units: which, specs } = affected(files);
  console.log(`${files.length} changed files since ${git("log", "-1", "--format=%h %s", base)}`);
  const stages = [];
  const present = files.filter((file) => existsSync(file));
  if (docsOnly) {
    if (present.length)
      stages.push([{ name: "format", command: npx("prettier", "--check", "--ignore-unknown", ...present) }]);
  } else {
    const isLocked = files.some((file) => /^package(-lock)?\.json$/.test(file));
    const found = specs?.filter((spec) => existsSync(`e2e/${spec}`));
    stages.push([lint, types, ...(isLocked ? [audit] : [])]);
    stages.push([which === "all" ? units() : units("--changed", base, "--passWithNoTests")]);
    if (!found || found.length) {
      const options = { specs: found ?? [], passWithNone: true };
      stages.push([build]);
      stages.push([browser("pages", ["pages"], options)]);
      stages.push([browser("timed", ["chromium", "exports"], { ...options, timed: true })]);
    }
    if (found) console.log(`Browser tests: ${found.length ? found.join(", ") : "none"}`);
    else console.log("Browser tests: all, in Chromium");
  }
  if (has("--plan")) show(stages);
  mkdirSync(path.dirname(failures("x")), { recursive: true });
  await go(stages);
  if (isPush) unchanged();
  if (!isDirty() && git("rev-parse", "HEAD") === HEAD) quick.add(tree);
  console.log("The quick check passed. Run `npm run ci` before a merge or a release.");
}
