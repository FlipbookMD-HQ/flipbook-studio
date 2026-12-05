import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  KitInvalidError,
  KitNotFoundError,
  ReservedNameError,
  ValidationError,
  hashBytes,
  parseKit,
  resolveKitPath,
  writeKit,
} from "@flipbook-md/core";
import type {
  GitAuthor,
  KitComparison,
  KitComparisonSide,
  KitDiffStatus,
  KitFieldDiff,
  KitHistoryState,
  KitKind,
  KitTokenDiff,
  KitVersion,
  VersionRef,
} from "../../shared/api.js";
import { asBlueprint, type Rules, type Step } from "../../shared/blueprintModel.js";
import { parseTokens } from "../../shared/cssTokens.js";
import { asGroup, type GroupTemplate } from "../../shared/groupModel.js";
import { StudioError } from "../errors.js";
import type { KitJournal } from "../journal.js";
import { getKit, previewKit } from "../kits.js";
import { GitError, resolveAuthorConfig, type GitRunner } from "./git.js";
import { checkSha } from "./restore.js";
import { gitFailure, parseStatus } from "./versions.js";

// US-29 (tech-spec D48): single-file git version history for library kits in `--library`.

export interface KitHistoryDeps {
  git: GitRunner;
  workspace: string;
  library: string;
  journal: KitJournal;
  author: () => Promise<GitAuthor | undefined>;
}

type KitLocated =
  | { kind: "no-git"; reason: string }
  | { kind: "no-repo" }
  | { kind: "unsupported"; reason: string; repoRoot: string | null }
  | { kind: "repo"; repoRoot: string; gitDir: string; relPath: string; kitPath: string };

const toPosix = (file: string) => file.split(path.sep).join("/");
const nul = (buffer: Buffer) => buffer.toString("utf8").split("\0");
const literal = (rel: string) => `:(top,literal)${rel}`;
const SAFE_DIRECTORY = /dubious ownership|safe\.directory/i;
const LOG_FORMAT = "--format=%H%x00%P%x00%an%x00%at%x00%s";
const LOG_FIELDS = 5;

const emptyKitState = (
  state: KitHistoryState["state"],
  extra: Partial<KitHistoryState> = {},
): KitHistoryState => ({
  state,
  reason: null,
  repoRoot: null,
  canInit: { library: false },
  head: null,
  dirty: false,
  ...extra,
});

function parseKitLog(stdout: Buffer): KitVersion[] {
  const fields = nul(stdout);
  const versions: KitVersion[] = [];
  for (let index = 0; index + LOG_FIELDS <= fields.length; index += LOG_FIELDS) {
    const sha = fields[index]!.trim();
    if (!sha) break;
    versions.push({
      sha,
      note: fields[index + 4]!,
      author: fields[index + 2]!,
      time: new Date(Number(fields[index + 3]) * 1000).toISOString(),
    });
  }
  return versions;
}

function mapKitPathError(error: unknown, kind: KitKind, name: string): never {
  if (error instanceof StudioError) throw error;
  if (error instanceof KitNotFoundError) throw new StudioError(404, "KIT_NOT_FOUND", `No ${kind} "${name}".`);
  if (error instanceof ReservedNameError)
    throw new StudioError(422, "RESERVED_NAME", error.message, { details: { field: "name" } });
  if (error instanceof ValidationError)
    throw new StudioError(422, "VALIDATION_FAILED", error.message, {
      details: { field: error.field ?? null },
    });
  if (error instanceof KitInvalidError) throw new StudioError(422, "KIT_INVALID", error.message);
  throw error;
}

/**
 * Verifies `template` vs `group` in `templates/<name>.yml` (D48): if `source` fails `parseKit` for
 * `kind` but parses as the opposite kind, returns false (kind mismatch -> 404).
 */
async function matchesTemplateOrGroupKind(
  kind: KitKind,
  name: string,
  source: string,
): Promise<{ valid: boolean; kindMismatch: boolean; errorMessage?: string }> {
  if (kind === "template" || kind === "group") {
    try {
      const yaml = parseYaml(source);
      if (yaml && typeof yaml === "object") {
        const isGroupShape = "templates" in yaml && "blueprint" in yaml;
        if (kind === "template" && isGroupShape) {
          return {
            valid: false,
            kindMismatch: true,
            errorMessage: `"${name}" is a media kit, not a template.`,
          };
        }
        if (kind === "group" && !isGroupShape) {
          try {
            await parseKit({ kind: "template", name, scope: "library" }, source);
            return {
              valid: false,
              kindMismatch: true,
              errorMessage: `"${name}" is a template, not a media kit.`,
            };
          } catch {
            // Corrupt group YAML (not a template either) -> fall through to parseKit for KIT_INVALID.
          }
        }
      }
    } catch {
      // Invalid YAML -> fall through to parseKit for KIT_INVALID.
    }
  }
  try {
    await parseKit({ kind, name, scope: "library" }, source);
    return { valid: true, kindMismatch: false };
  } catch (error) {
    return { valid: false, kindMismatch: false, errorMessage: (error as Error).message };
  }
}

function diffStatus(before: string | null, after: string | null): KitDiffStatus {
  if (before === null && after !== null) return "added";
  if (before !== null && after === null) return "removed";
  return before === after ? "same" : "changed";
}

function pushFieldDiff(
  diffs: KitFieldDiff[],
  section: string,
  label: string,
  before: string | null,
  after: string | null,
) {
  if (before === null && after === null) return;
  diffs.push({ section, label, status: diffStatus(before, after), before, after });
}

export function diffCssTokens(leftSource: string, rightSource: string): KitTokenDiff[] {
  const leftTokens = parseTokens(leftSource);
  const rightTokens = parseTokens(rightSource);
  const leftById = new Map(leftTokens.map((t) => [t.id, t]));
  const rightIds = new Set(rightTokens.map((t) => t.id));
  const diffs: KitTokenDiff[] = [];

  for (const r of rightTokens) {
    const l = leftById.get(r.id);
    diffs.push({
      id: r.id,
      name: r.name,
      selector: r.selector,
      status: diffStatus(l?.value ?? null, r.value),
      before: l?.value ?? null,
      after: r.value,
    });
  }
  for (const l of leftTokens) {
    if (rightIds.has(l.id)) continue;
    diffs.push({
      id: l.id,
      name: l.name,
      selector: l.selector,
      status: "removed",
      before: l.value,
      after: null,
    });
  }
  return diffs;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const fmtScalar = (value: unknown): string | null =>
  value === undefined || value === null ? null : String(value);

function formatRules(rules: Rules | undefined): string | null {
  if (!rules) return null;
  const parts: string[] = [];
  if (rules.template) parts.push(`template=${rules.template}`);
  if (rules.max_chars !== undefined) parts.push(`max_chars=${rules.max_chars}`);
  if (rules.max_items !== undefined) parts.push(`max_items=${rules.max_items}`);
  if (rules.require?.length) parts.push(`require=[${rules.require.join(",")}]`);
  if (rules.allow?.length) parts.push(`allow=[${rules.allow.join(",")}]`);
  if (rules.forbid?.length) parts.push(`forbid=[${rules.forbid.join(",")}]`);
  return parts.length ? parts.join(" · ") : "(no rules)";
}

function formatStep(step: Step | undefined): string | null {
  if (!step) return null;
  const target = step.any?.length ? step.any.join(" | ") : (step.type ?? "—");
  const repeat =
    step.repeat === undefined
      ? "×1"
      : typeof step.repeat === "number"
        ? `×${step.repeat}`
        : `${step.repeat.min ?? 0}–${step.repeat.max}`;
  const extras = formatRules(step);
  return extras && extras !== "(no rules)" ? `${target} (${repeat}) · ${extras}` : `${target} (${repeat})`;
}

function formatTemplate(tpl: GroupTemplate | undefined): string | null {
  if (!tpl) return null;
  const base = `col ${tpl.column}, row ${tpl.row}, ${tpl.width}×${tpl.height}`;
  const attrs = [
    tpl.align ? `align=${tpl.align}` : null,
    tpl.role ? `role=${tpl.role}` : null,
    tpl.layout ? `layout=${tpl.layout}` : null,
  ]
    .filter(Boolean)
    .join(", ");
  return attrs ? `${base} (${attrs})` : base;
}

export function diffKitStructure(kind: KitKind, leftParsed: unknown, rightParsed: unknown): KitFieldDiff[] {
  const diffs: KitFieldDiff[] = [];
  if (kind === "template") {
    const l = asRecord(leftParsed);
    const r = asRecord(rightParsed);
    for (const key of ["column", "row", "width", "height"] as const) {
      pushFieldDiff(diffs, "grid", key, fmtScalar(l[key]), fmtScalar(r[key]));
    }
    for (const key of ["align", "role", "layout"] as const) {
      pushFieldDiff(diffs, "placement", key, fmtScalar(l[key]), fmtScalar(r[key]));
    }
    return diffs;
  }

  if (kind === "blueprint") {
    const l = asBlueprint(leftParsed) ?? { pages: [], types: {} };
    const r = asBlueprint(rightParsed) ?? { pages: [], types: {} };
    const typeNames = Array.from(new Set([...Object.keys(l.types), ...Object.keys(r.types)]));
    for (const typeName of typeNames) {
      pushFieldDiff(diffs, "types", typeName, formatRules(l.types[typeName]), formatRules(r.types[typeName]));
    }
    const maxPages = Math.max(l.pages.length, r.pages.length);
    for (let i = 0; i < maxPages; i += 1) {
      pushFieldDiff(diffs, "flow", `Step ${i + 1}`, formatStep(l.pages[i]), formatStep(r.pages[i]));
    }
    return diffs;
  }

  if (kind === "group") {
    const l = asGroup(leftParsed);
    const r = asGroup(rightParsed);
    for (const key of ["name", "description", "style", "canvas"] as const) {
      pushFieldDiff(diffs, "overview", key, fmtScalar(l?.[key]), fmtScalar(r?.[key]));
    }
    pushFieldDiff(diffs, "themes", "themes", l ? l.themes.join(", ") : null, r ? r.themes.join(", ") : null);
    for (const key of ["counter", "header", "footer"] as const) {
      const lv = l?.chrome?.[key] ? JSON.stringify(l.chrome[key]) : null;
      const rv = r?.chrome?.[key] ? JSON.stringify(r.chrome[key]) : null;
      pushFieldDiff(diffs, "chrome", key, lv, rv);
    }
    const tplNames = Array.from(
      new Set([...Object.keys(l?.templates ?? {}), ...Object.keys(r?.templates ?? {})]),
    );
    for (const tplName of tplNames) {
      pushFieldDiff(
        diffs,
        "templates",
        tplName,
        formatTemplate(l?.templates[tplName]),
        formatTemplate(r?.templates[tplName]),
      );
    }
    const lBp = l?.blueprint ?? { pages: [], types: {} };
    const rBp = r?.blueprint ?? { pages: [], types: {} };
    const typeNames = Array.from(new Set([...Object.keys(lBp.types), ...Object.keys(rBp.types)]));
    for (const typeName of typeNames) {
      pushFieldDiff(
        diffs,
        "blueprint",
        `type:${typeName}`,
        formatRules(lBp.types[typeName]),
        formatRules(rBp.types[typeName]),
      );
    }
    const maxPages = Math.max(lBp.pages.length, rBp.pages.length);
    for (let i = 0; i < maxPages; i += 1) {
      pushFieldDiff(diffs, "blueprint", `step:${i + 1}`, formatStep(lBp.pages[i]), formatStep(rBp.pages[i]));
    }
  }
  return diffs;
}

export class LibraryKitHistoryService {
  constructor(private readonly deps: KitHistoryDeps) {}

  private get git() {
    return this.deps.git;
  }

  /** Resolves and verifies that the library kit file exists and matches `kind`. */
  async resolveLibraryKit(kind: KitKind, name: string): Promise<{ kitPath: string; isSymlink: boolean }> {
    let kitPath: string;
    try {
      kitPath = resolveKitPath({ kind, name, scope: "library" });
    } catch (error) {
      mapKitPathError(error, kind, name);
    }
    const stat = await fs.lstat(kitPath).catch(() => null);
    if (!stat) throw new StudioError(404, "KIT_NOT_FOUND", `No ${kind} "${name}".`);
    const isSymlink = stat.isSymbolicLink();
    if (!isSymlink && (kind === "template" || kind === "group")) {
      const source = await fs.readFile(kitPath, "utf8");
      const check = await matchesTemplateOrGroupKind(kind, name, source);
      if (check.kindMismatch) throw new StudioError(404, "KIT_NOT_FOUND", `No ${kind} "${name}".`);
    }
    return { kitPath, isSymlink };
  }

  /** Finds the git repository for a library kit, or why history isn't available. */
  async locate(kind: KitKind, name: string): Promise<KitLocated> {
    const { kitPath, isSymlink } = await this.resolveLibraryKit(kind, name);
    const available = await this.git.check();
    if (!available.ok) return { kind: "no-git", reason: available.reason };
    const cwd = await fs.realpath(path.dirname(kitPath)).catch(() => path.dirname(kitPath));
    let lines: string[];
    try {
      const { stdout } = await this.git.run(["rev-parse", "--is-bare-repository", "--is-inside-work-tree"], {
        cwd,
        read: true,
      });
      lines = stdout.toString("utf8").split("\n");
    } catch (error) {
      if (error instanceof GitError && error.kind === "not_repo") return { kind: "no-repo" };
      if (error instanceof GitError && SAFE_DIRECTORY.test(error.output)) {
        return {
          kind: "unsupported",
          reason:
            "Git won't open this repository because another user owns it (safe.directory). Studio doesn't change git config; add it to safe.directory yourself if you trust it.",
          repoRoot: null,
        };
      }
      throw error;
    }
    if (lines[0] === "true" || lines[1] !== "true") {
      return {
        kind: "unsupported",
        reason: "The library is inside a bare repository (no working tree), so versions can't be saved.",
        repoRoot: null,
      };
    }
    const { stdout } = await this.git.run(
      ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--show-superproject-working-tree"],
      { cwd, read: true },
    );
    const [top = "", gitDir = "", superproject = ""] = stdout.toString("utf8").split("\n");
    const repoRoot = await fs.realpath(top).catch(() => top);
    if (superproject.trim()) {
      return {
        kind: "unsupported",
        reason: `The library is inside a git submodule (${repoRoot}). Save versions from the main repository with git instead.`,
        repoRoot,
      };
    }
    const kitRealPath = path.join(cwd, path.basename(kitPath));
    const relPath = toPosix(path.relative(repoRoot, kitRealPath));
    if (relPath.startsWith("..") || path.isAbsolute(relPath)) {
      return {
        kind: "unsupported",
        reason: "The kit file is outside its repository's working tree.",
        repoRoot,
      };
    }
    if (isSymlink) {
      return {
        kind: "unsupported",
        reason: "Symlinked kit files are not supported by version history.",
        repoRoot,
      };
    }
    const ignored = await this.git.run(["check-ignore", "-q", "--", relPath], {
      cwd: repoRoot,
      repo: repoRoot,
      read: true,
      okCodes: [0, 1],
    });
    if (ignored.code === 0) {
      return {
        kind: "unsupported",
        reason: `This kit file is ignored by git (.gitignore) in ${repoRoot}, so versions can't be saved.`,
        repoRoot,
      };
    }
    const attrs = nul(
      (
        await this.git.run(["check-attr", "-z", "--stdin", "filter"], {
          cwd: repoRoot,
          repo: repoRoot,
          read: true,
          input: `${relPath}\0`,
        })
      ).stdout,
    );
    for (let index = 0; index + 2 < attrs.length; index += 3) {
      if (attrs[index + 2] === "lfs") {
        return {
          kind: "unsupported",
          reason: `${attrs[index]} is stored with Git LFS, which Studio's history doesn't support.`,
          repoRoot,
        };
      }
    }
    return { kind: "repo", repoRoot, gitDir, relPath, kitPath };
  }

  private async hasHead(repoRoot: string): Promise<boolean> {
    const result = await this.git.run(["rev-parse", "-q", "--verify", "HEAD^{commit}"], {
      cwd: repoRoot,
      repo: repoRoot,
      read: true,
      okCodes: [0, 1],
    });
    return result.code === 0;
  }

  private async log(
    repoRoot: string,
    relPath: string,
    from: string | null,
    count: number,
  ): Promise<KitVersion[]> {
    if (!(await this.hasHead(repoRoot))) return [];
    let stdout: Buffer;
    try {
      ({ stdout } = await this.git.run(
        [
          "log",
          "-z",
          "--no-ext-diff",
          LOG_FORMAT,
          `-n${count}`,
          "--end-of-options",
          from ?? "HEAD",
          "--",
          literal(relPath),
        ],
        { cwd: repoRoot, repo: repoRoot, read: true },
      ));
    } catch (error) {
      if (from && error instanceof GitError && error.kind === "failed")
        throw new StudioError(404, "VERSION_NOT_FOUND", "That version isn't in this kit's history.");
      throw error;
    }
    return parseKitLog(stdout);
  }

  private async stateWith(
    kind: KitKind,
    name: string,
  ): Promise<{ history: KitHistoryState; located: KitLocated | null }> {
    const wrap = (history: KitHistoryState, located: KitLocated | null = null) => ({ history, located });
    let located: KitLocated;
    try {
      located = await this.locate(kind, name);
    } catch (error) {
      if (error instanceof GitError && error.kind === "failed")
        return wrap(emptyKitState("unsupported", { reason: error.message }));
      throw error;
    }
    if (located.kind === "no-git") return wrap(emptyKitState("no-git", { reason: located.reason }));
    if (located.kind === "no-repo") {
      return wrap(
        emptyKitState("no-repo", {
          reason: "The library folder isn't in a git repository yet.",
          canInit: { library: true },
        }),
      );
    }
    if (located.kind === "unsupported") {
      return wrap(emptyKitState("unsupported", { reason: located.reason, repoRoot: located.repoRoot }));
    }
    const opts = { cwd: located.repoRoot, repo: located.repoRoot, read: true };
    const [head = null] = await this.log(located.repoRoot, located.relPath, null, 1);
    const status = await this.git.run(
      [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--no-renames",
        "--",
        literal(located.relPath),
      ],
      opts,
    );
    const dirty = parseStatus(status.stdout, "").length > 0;
    return wrap(emptyKitState("ready", { repoRoot: located.repoRoot, head, dirty }), located);
  }

  async state(kind: KitKind, name: string): Promise<KitHistoryState> {
    return (await this.stateWith(kind, name)).history;
  }

  /** POST /api/git/init { at: "library" } */
  async initLibrary(): Promise<KitHistoryState> {
    const available = await this.git.check();
    if (!available.ok) throw new StudioError(503, "GIT_NOT_INSTALLED", available.reason);
    await fs.mkdir(this.deps.library, { recursive: true });
    const realLib = await fs.realpath(this.deps.library).catch(() => this.deps.library);
    try {
      const { stdout } = await this.git.run(["rev-parse", "--show-toplevel"], { cwd: realLib, read: true });
      const top = stdout.toString("utf8").trim();
      if (top) {
        throw new StudioError(
          409,
          "GIT_ALREADY_A_REPO",
          `The library is already in a git repository (${top}).`,
        );
      }
    } catch (error) {
      if (error instanceof StudioError) throw error;
      if (!(error instanceof GitError && error.kind === "not_repo")) {
        throw gitFailure(error, "GIT_COMMIT_FAILED");
      }
    }
    try {
      await this.git.run(["init", "--quiet"], { cwd: realLib });
    } catch (error) {
      throw gitFailure(error, "GIT_COMMIT_FAILED");
    }
    return emptyKitState("ready", { repoRoot: realLib });
  }

  /** GET /api/kits/library/:kind/:name/versions */
  async list(
    kind: KitKind,
    name: string,
    before: string | undefined,
    limit: number,
  ): Promise<{ history: KitHistoryState; versions: KitVersion[]; next: string | null }> {
    const { history, located } = await this.stateWith(kind, name);
    if (!located || located.kind !== "repo") return { history, versions: [], next: null };
    let versions: KitVersion[];
    if (before) {
      const page = await this.log(located.repoRoot, located.relPath, before, limit + 2);
      if (page[0]?.sha !== before)
        throw new StudioError(404, "VERSION_NOT_FOUND", "That version isn't in this kit's history.");
      versions = page.slice(1);
    } else {
      versions = await this.log(located.repoRoot, located.relPath, null, limit + 1);
    }
    const more = versions.length > limit;
    versions = versions.slice(0, limit);
    return { history, versions, next: more ? versions.at(-1)!.sha : null };
  }

  private async requireRepo(kind: KitKind, name: string) {
    const located = await this.locate(kind, name);
    if (located.kind === "no-git") throw new StudioError(503, "GIT_NOT_INSTALLED", located.reason);
    if (located.kind === "no-repo")
      throw new StudioError(
        409,
        "GIT_NOT_A_REPO",
        "The library isn't in a git repository. Set up git first.",
      );
    if (located.kind === "unsupported")
      throw new StudioError(409, "GIT_NOT_A_REPO", located.reason, {
        details: { state: "unsupported", repoRoot: located.repoRoot },
      });
    return located;
  }

  /** POST /api/kits/library/:kind/:name/versions */
  async save(
    kind: KitKind,
    name: string,
    note: string | undefined,
    authorOverride?: GitAuthor,
  ): Promise<{ version: KitVersion; history: KitHistoryState }> {
    const located = await this.requireRepo(kind, name);
    const { repoRoot, gitDir, relPath } = located;
    const spec = [literal(relPath)];
    const message = note?.trim() || `Save version of ${kind} "${name}"`;
    const opts = { cwd: repoRoot, repo: repoRoot };
    await this.git
      .serial(repoRoot, async () => {
        await this.git.checkNotBusy(gitDir, repoRoot);
        const status = await this.git.runNow(
          ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", ...spec],
          { ...opts, read: true },
        );
        if (!parseStatus(status.stdout, "").length)
          throw new StudioError(409, "NO_CHANGES", "No changes since the last version.");
        const config = await resolveAuthorConfig(this.git, repoRoot, this.deps.author, authorOverride);
        await this.git.runNow(["add", "-A", "--", ...spec], { ...opts, config });
        await this.git.runNow(["commit", "--cleanup=whitespace", "-F", "-", "--", ...spec], {
          ...opts,
          config,
          input: `${message}\n`,
        });
      })
      .catch((error: unknown) => {
        throw gitFailure(error, "GIT_COMMIT_FAILED");
      });
    const history = await this.state(kind, name);
    return { version: history.head!, history };
  }

  private async checkInLog(repoRoot: string, relPath: string, sha: string): Promise<KitVersion> {
    const opts = { cwd: repoRoot, repo: repoRoot, read: true, okCodes: [0, 1] };
    const missing = () =>
      new StudioError(404, "VERSION_NOT_FOUND", "That version isn't in this kit's history.");
    const known = await this.git.run(["rev-parse", "-q", "--verify", `${sha}^{commit}`], opts);
    if (known.code !== 0 || known.stdout.toString("utf8").trim() !== sha) throw missing();
    const head = await this.git.run(["rev-parse", "-q", "--verify", "HEAD^{commit}"], opts);
    if (head.code !== 0) throw missing();
    const reachable = await this.git.run(["merge-base", "--is-ancestor", sha, "HEAD"], opts);
    if (reachable.code !== 0) throw missing();
    const [found] = await this.log(repoRoot, relPath, sha, 1);
    if (found?.sha !== sha) throw missing();
    return found;
  }

  private async readBlobAt(
    kind: KitKind,
    name: string,
    repoRoot: string,
    relPath: string,
    sha: string,
  ): Promise<string> {
    const { stdout: treeOut } = await this.git.run(["ls-tree", "-z", "--full-tree", sha, "--", relPath], {
      cwd: repoRoot,
      repo: repoRoot,
      read: true,
    });
    const record = nul(treeOut).find(Boolean);
    if (!record) throw new StudioError(404, "VERSION_NOT_FOUND", "That kit file wasn't in that version.");
    const tab = record.indexOf("\t");
    const [mode = "", type = "", oid = ""] = record.slice(0, tab).split(" ");
    if (mode === "120000")
      throw new StudioError(422, "KIT_INVALID", "That version is a symlink and cannot be restored.");
    if (mode === "160000" || type !== "blob")
      throw new StudioError(422, "KIT_INVALID", "That version is not a regular kit file.");
    const { stdout: blobOut } = await this.git.run(["cat-file", "--filters", `--path=${relPath}`, oid], {
      cwd: repoRoot,
      repo: repoRoot,
      read: true,
    });
    const source = blobOut.toString("utf8");
    const check = await matchesTemplateOrGroupKind(kind, name, source);
    if (check.kindMismatch)
      throw new StudioError(404, "VERSION_NOT_FOUND", "That version belongs to a different kit kind.");
    if (!check.valid) throw new StudioError(422, "KIT_INVALID", check.errorMessage ?? "Invalid kit content.");
    return source;
  }

  /** GET /api/kits/library/:kind/:name/versions/:sha */
  async view(
    kind: KitKind,
    name: string,
    sha: string,
  ): Promise<{ version: KitVersion; source: string; html: string }> {
    checkSha(sha);
    const located = await this.requireRepo(kind, name);
    const version = await this.checkInLog(located.repoRoot, located.relPath, sha);
    const source = await this.readBlobAt(kind, name, located.repoRoot, located.relPath, sha);
    const preview = await previewKit(this.deps.workspace, kind, { source, scope: "library", name });
    return { version, source, html: preview.html };
  }

  /** POST /api/kits/library/:kind/:name/versions/:sha/restore */
  async restore(
    kind: KitKind,
    name: string,
    sha: string,
    expectHead: string,
    forceDiscard = false,
    actorKey = "solo",
  ) {
    checkSha(sha);
    checkSha(expectHead);
    await this.deps.journal.serial(
      kind,
      name,
      async () => {
        const located = await this.requireRepo(kind, name);
        const state = await this.state(kind, name);
        if (state.state !== "ready")
          throw new StudioError(409, "GIT_NOT_A_REPO", state.reason ?? "Version history isn't available.");
        if (state.head?.sha !== expectHead) {
          throw new StudioError(
            409,
            "VERSION_STALE",
            "The kit's latest version changed since History loaded. Reload and try again.",
            { details: { head: state.head?.sha ?? null } },
          );
        }
        const version = await this.checkInLog(located.repoRoot, located.relPath, sha);
        if (state.dirty && !forceDiscard) {
          throw new StudioError(
            409,
            "KIT_DIRTY",
            "This kit has uncommitted changes since its last version. Save a version first or discard them.",
          );
        }
        const targetSource = await this.readBlobAt(kind, name, located.repoRoot, located.relPath, sha);
        const before = await fs.readFile(located.kitPath);
        const currentHash = hashBytes(before);
        await writeKit({ kind, name, scope: "library" }, { source: targetSource }, currentHash);
        const after = await fs.readFile(located.kitPath);
        this.deps.journal.record(
          kind,
          name,
          { label: `Restore "${version.note}"`, path: located.kitPath, before, after },
          actorKey,
        );
      },
      actorKey,
    );
    return {
      kit: await getKit(this.deps.workspace, kind, name, "library"),
      history: await this.state(kind, name),
      undo: this.deps.journal.history(kind, name, actorKey),
    };
  }

  /** GET /api/kits/library/:kind/:name/history */
  async undoHistory(kind: KitKind, name: string, actorKey = "solo") {
    await this.resolveLibraryKit(kind, name);
    return this.deps.journal.history(kind, name, actorKey);
  }

  /** POST /api/kits/library/:kind/:name/undo or redo */
  async undoOrRedo(kind: KitKind, name: string, direction: "undo" | "redo", actorKey = "solo") {
    await this.resolveLibraryKit(kind, name);
    const undo =
      direction === "undo"
        ? await this.deps.journal.undo(kind, name, actorKey)
        : await this.deps.journal.redo(kind, name, actorKey);
    return {
      kit: await getKit(this.deps.workspace, kind, name, "library"),
      undo,
    };
  }

  private async loadCompareEndpoint(
    kind: KitKind,
    name: string,
    located: Extract<KitLocated, { kind: "repo" }>,
    target: string,
  ): Promise<KitComparisonSide & { dirty: boolean }> {
    if (target === "now") {
      const source = await fs.readFile(located.kitPath, "utf8");
      const check = await matchesTemplateOrGroupKind(kind, name, source);
      if (check.kindMismatch) throw new StudioError(404, "KIT_NOT_FOUND", `No ${kind} "${name}".`);
      if (!check.valid)
        throw new StudioError(422, "KIT_INVALID", check.errorMessage ?? "Invalid kit content.");
      const preview = await previewKit(this.deps.workspace, kind, { source, scope: "library", name });
      const parsed = kind === "theme" ? null : (parseYaml(source) ?? null);
      const state = await this.state(kind, name);
      const dirty = state.state === "ready" ? state.dirty : false;
      const ref: VersionRef = { kind: "now" };
      return { ref, version: null, source, html: preview.html, parsed, dirty };
    }

    checkSha(target);
    const version = await this.checkInLog(located.repoRoot, located.relPath, target);
    const source = await this.readBlobAt(kind, name, located.repoRoot, located.relPath, target);
    const preview = await previewKit(this.deps.workspace, kind, { source, scope: "library", name });
    const parsed = kind === "theme" ? null : (parseYaml(source) ?? null);
    const ref: VersionRef = { kind: "version", sha: target };
    return { ref, version, source, html: preview.html, parsed, dirty: false };
  }

  /** GET /api/kits/library/:kind/:name/compare (US-35, tech-spec D53). Strictly read-only. */
  async compare(kind: KitKind, name: string, from: string, to: string): Promise<KitComparison> {
    if (from === to) {
      throw new StudioError(422, "VALIDATION_FAILED", "Choose two different versions to compare.", {
        details: { field: "to" },
      });
    }
    if (from !== "now") checkSha(from);
    if (to !== "now") checkSha(to);
    const located = await this.requireRepo(kind, name);
    const [left, right] = await Promise.all([
      this.loadCompareEndpoint(kind, name, located, from),
      this.loadCompareEndpoint(kind, name, located, to),
    ]);
    const tokenDiffs = kind === "theme" ? diffCssTokens(left.source, right.source) : [];
    const structuralDiffs = kind === "theme" ? [] : diffKitStructure(kind, left.parsed, right.parsed);
    return {
      kind,
      name,
      left: {
        ref: left.ref,
        version: left.version,
        source: left.source,
        html: left.html,
        parsed: left.parsed,
      },
      right,
      identical: left.source === right.source,
      tokenDiffs,
      structuralDiffs,
    };
  }
}

export function compareLibraryKitVersions(
  history: LibraryKitHistoryService,
  kind: KitKind,
  name: string,
  from: string,
  to: string,
): Promise<KitComparison> {
  return history.compare(kind, name, from, to);
}
