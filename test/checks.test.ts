import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { affected, RULES, SMOKE } from "../scripts/affected.mjs";
import { tempDir, write } from "./helpers.js";

// The quick check runs only what a change can break, so its rules must know every file and test.

const SPECS = (await fs.readdir("e2e")).filter((name) => name.endsWith(".spec.ts"));
const files = (dir: string) =>
  execFileSync("git", ["ls-files", dir], { encoding: "utf8" }).split("\n").filter(Boolean);

describe("the tests for a change", () => {
  it("names only tests that exist, and every test has a source that starts it", () => {
    const named = new Set([...SMOKE, ...RULES.flatMap(([, specs]) => (Array.isArray(specs) ? specs : []))]);
    expect([...named].filter((name) => !SPECS.includes(name))).toEqual([]);
    expect(SPECS.filter((name) => !named.has(name))).toEqual([]);
  });

  it("knows every source file, or runs everything", () => {
    const unknown = files("src").filter((file) => affected([file]).specs === null);
    // New files here are fine, but a rule makes the check much quicker.
    expect(unknown).toEqual([
      "src/server/types/turndown-plugin-gfm.d.ts",
      "src/ui/index.html",
      "src/ui/main.tsx",
      "src/ui/vite-env.d.ts",
    ]);
  });

  it("chooses the tests of the feature that changed", () => {
    expect(affected(["src/ui/song/NoteEditor.tsx"])).toEqual({
      ...{ docsOnly: false, units: "changed", specs: ["song-notes.spec.ts"] },
    });
    expect(affected(["src/ui/song/Mixer.tsx", "e2e/songs.spec.ts", "test/songs.test.ts"]).specs).toEqual([
      ...["song-mixer.spec.ts", "songs.spec.ts"],
    ]);
    expect(affected(["test/songs.test.ts"])).toMatchObject({ units: "changed", specs: [] });
    expect(affected(["src/server/app.ts"]).specs).toEqual([...SMOKE].sort());
    // Vitest cannot see who reads a style.
    expect(affected(["src/ui/styles.css"]).units).toBe("all");
  });

  it("runs everything for a file that it does not know", () => {
    for (const file of [
      "package.json",
      "vite.config.ts",
      "fixtures/songs/a.yml",
      "e2e/own-studio.ts",
      "new/x.ts",
    ])
      expect(affected([file]).specs, file).toBeNull();
    expect(affected(["package-lock.json"]).units).toBe("all");
  });

  it("runs nothing for documents", () => {
    expect(affected(["README.md", ".github/workflows/ci.yml"])).toMatchObject({ docsOnly: true, specs: [] });
    expect(affected(["README.md", "src/ui/song/Mixer.tsx"]).docsOnly).toBe(false);
    expect(affected(["fixtures/ws/README.md"]).docsOnly).toBe(false);
  });
});

describe("the check before a push", () => {
  /** A repository with this script, where `main` has one commit and the branch a second one. */
  async function repo() {
    const root = await tempDir();
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: root,
        encoding: "utf8",
      }).trim();
    git("init", "-q", "-b", "main");
    for (const name of ["checks.mjs", "affected.mjs"])
      await write(root, { [`scripts/${name}`]: await fs.readFile(`scripts/${name}`, "utf8") });
    const commit = async (file: string, text: string) => {
      await write(root, { [file]: text });
      git("add", "-A");
      git("commit", "-qm", file);
      return git("rev-parse", "HEAD");
    };
    const first = await commit("README.md", "one\n");
    git("update-ref", "refs/remotes/origin/main", first);
    git("switch", "-qc", "story");
    const passed = (name: string, commit = "HEAD") =>
      fs.appendFile(path.join(root, ".git", name), `${git("rev-parse", `${commit}^{tree}`)}\n`);
    const check = (args: string[], input = "") => {
      const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/checks.mjs", ...args], {
        ...{ cwd: root, input, encoding: "utf8" },
      });
      return { status, said: stdout + stderr };
    };
    const push = (commit: string, remote: string) =>
      check(["--push", "--plan"], `refs/heads/story ${commit} ${remote} ${"0".repeat(40)}\n`);
    return { root, git, commit, passed, check, push };
  }

  it("runs the quick check for a branch, and everything for main and for a tag", async () => {
    const { commit, push } = await repo();
    const head = await commit("src/ui/song/NoteEditor.tsx", "export {};\n");
    const branch = push(head, "refs/heads/story");
    expect(branch.said).toContain("--changed");
    expect(branch.said).not.toContain("--project=firefox");
    for (const remote of ["refs/heads/main", "refs/tags/v1.0.0"]) {
      const { said } = push(head, remote);
      expect(said).toContain("--project=firefox");
      expect(said).not.toContain("--changed");
    }
  });

  it("does not check the same content twice, and the quick check is not enough for main", async () => {
    const { commit, push, passed } = await repo();
    const head = await commit("src/a.ts", "export {};\n");
    await passed("local-check-passed");
    expect(push(head, "refs/heads/story").said).toBe("Nothing new to check.\n");
    expect(push(head, "refs/heads/main").said).toContain("--project=firefox");
    await passed("local-ci-passed");
    expect(push(head, "refs/heads/main").said).toBe("Nothing new to check.\n");
  });

  it("looks only at what changed since the last check, also when it is not committed", async () => {
    const { root, commit, passed, check } = await repo();
    await commit("src/ui/song/Mixer.tsx", "export {};\n");
    expect(check(["--plan"]).said).toMatch(/^1 changed files since \w+ README.md/);
    await passed("local-check-passed");
    await write(root, { "src/ui/song/NoteEditor.tsx": "export {};\n" });
    const { said } = check(["--plan"]);
    expect(said).toMatch(/^1 changed files since \w+ src\/ui\/song\/Mixer.tsx/);
    expect(said).toMatch(/--changed/);
  });

  it("refuses to push another branch, or with changes that are not committed", async () => {
    const { root, git, commit, check } = await repo();
    const other = await commit("src/a.ts", "export {};\n");
    git("switch", "-q", "main");
    const line = `refs/heads/story ${other} refs/heads/story ${"0".repeat(40)}\n`;
    expect(check(["--push"], line)).toMatchObject({ status: 1, said: /checked out/ });
    git("switch", "-q", "story");
    await write(root, { "src/a.ts": "changed\n" });
    expect(check(["--push"], line)).toMatchObject({ status: 1, said: /not committed/ });
  });
});
