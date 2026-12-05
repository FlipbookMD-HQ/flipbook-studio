import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

// US-35: Library kit compare E2E (port 4421) with isolated temp --library and HOME.

const THEME_V1 = `:root {
  --slide-bg: #111111;
  --slide-text: #eeeeee;
  --slide-accent: #ff0055;
}
`;

const THEME_V2 = `:root {
  --slide-bg: #111111;
  --slide-text: #ffffff;
  --slide-accent: #0055ff;
}
`;

const TEMPLATE_V1 = "column: 1\nrow: 1\nwidth: 2\nheight: 1\nalign: start\n";
const TEMPLATE_V2 = "column: 2\nrow: 1\nwidth: 2\nheight: 2\nalign: center\nrole: quote\n";

const BLUEPRINT_V1 = ["types:", "  intro:", "    template: flow", "pages:", "  - type: intro", ""].join("\n");

const BLUEPRINT_V2 = [
  "types:",
  "  intro:",
  "    template: cover",
  "  outro:",
  "    template: flow",
  "pages:",
  "  - type: intro",
  "  - type: outro",
  "",
].join("\n");

const GROUP_V1 = [
  "name: social",
  "style: dusk",
  "themes:",
  "  - dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 1",
  "    align: start",
  "blueprint:",
  "  types:",
  "    hero:",
  "      template: social_hero",
  "  pages:",
  "    - type: hero",
  "",
].join("\n");

const GROUP_V2 = [
  "name: social",
  "style: midnight",
  "themes:",
  "  - midnight",
  "  - dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 2",
  "    align: center",
  "blueprint:",
  "  types:",
  "    hero:",
  "      template: social_hero",
  "  pages:",
  "    - type: hero",
  "",
].join("\n");

let root: string;
let workspace: string;
let library: string;
let gitEnv: NodeJS.ProcessEnv;
let studio: Awaited<ReturnType<typeof startStudio>> | null = null;

function runGit(args: string[]) {
  return execFileSync("git", args, {
    cwd: library,
    env: { ...process.env, ...gitEnv },
    encoding: "utf8",
  }).trim();
}

async function start() {
  const configDir = path.join(root, "config");
  await fs.mkdir(configDir, { mode: 0o700, recursive: true });
  studio = await startStudio(workspace, configDir, 4421, library, gitEnv);
  return studio;
}

test.beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-kit-compare-e2e-")));
  workspace = path.join(root, "ws");
  library = path.join(root, "library");
  await fs.cp(path.resolve("fixtures/ws/blueprint-talk"), path.join(workspace, "talk"), { recursive: true });
  await fs.mkdir(path.join(library, "themes"), { recursive: true });
  await fs.mkdir(path.join(library, "templates"), { recursive: true });
  await fs.mkdir(path.join(library, "blueprints"), { recursive: true });

  await fs.writeFile(path.join(library, "themes/dusk.css"), THEME_V1);
  await fs.writeFile(path.join(library, "templates/hero.yml"), TEMPLATE_V1);
  await fs.writeFile(path.join(library, "blueprints/pitch.yml"), BLUEPRINT_V1);
  await fs.writeFile(path.join(library, "templates/social.yml"), GROUP_V1);

  const home = path.join(root, "home");
  await fs.mkdir(home);
  gitEnv = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };

  runGit(["init", "--quiet"]);
  runGit(["add", "themes/dusk.css", "templates/hero.yml", "blueprints/pitch.yml", "templates/social.yml"]);
  runGit(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "v1"]);
});

test.afterEach(async () => {
  if (studio) await stopStudio(studio.child);
  studio = null;
});

async function openKitHistory(page: Page) {
  await page.getByTestId("kit-history-toggle").click();
  await expect(page.getByTestId("kit-history-panel")).toBeVisible();
}

test("compares theme v1 vs Now and v1 vs v2, swaps sides, and restores v1 as one undoable step", async ({
  page,
}) => {
  const v1Sha = runGit(["rev-parse", "HEAD"]);
  await fs.writeFile(path.join(library, "themes/dusk.css"), THEME_V2);
  runGit(["add", "themes/dusk.css"]);
  runGit(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "dusk v2"]);
  const v2Sha = runGit(["rev-parse", "HEAD"]);

  // Make working tree ("Now") differ from v2
  const THEME_NOW = THEME_V2.replace("#0055ff", "#ffaa00");
  await fs.writeFile(path.join(library, "themes/dusk.css"), THEME_NOW);

  const { url } = await start();
  await page.goto(`${url}kits/themes/library/dusk`);

  await openKitHistory(page);
  await expect(page.getByTestId("kit-version-item")).toHaveCount(2);

  // Open Compare on v1 (v1 vs Now by default)
  await page.getByTestId("kit-version-item").nth(1).getByTestId("kit-version-compare").click();
  await expect(page.getByTestId("kit-compare-stage")).toBeVisible();
  await expect(page.getByTestId("kit-compare-from")).toHaveValue(v1Sha);
  await expect(page.getByTestId("kit-compare-to")).toHaveValue("now");

  // Dual sandboxed iframes and --slide-* token diff table
  await expect(page.getByTestId("kit-compare-iframe-left")).toHaveAttribute("srcdoc", /#ff0055/);
  await expect(page.getByTestId("kit-compare-iframe-right")).toHaveAttribute("srcdoc", /#ffaa00/);
  await expect(page.getByTestId("kit-compare-token-diffs")).toBeVisible();
  await expect(
    page.getByTestId("kit-compare-token-row").filter({ hasText: "--slide-accent" }),
  ).toHaveAttribute("data-status", "changed");
  await expect(page.getByTestId("kit-compare-source-diff")).toBeVisible();

  // Switch Right to v2 -> v1 vs v2
  await page.getByTestId("kit-compare-to").selectOption(v2Sha);
  await expect(page.getByTestId("kit-compare-iframe-right")).toHaveAttribute("srcdoc", /#0055ff/);

  // Swap sides
  await page.getByTestId("kit-compare-swap").click();
  await expect(page.getByTestId("kit-compare-from")).toHaveValue(v2Sha);
  await expect(page.getByTestId("kit-compare-to")).toHaveValue(v1Sha);

  // Restore v1 from the right pane (working file is dirty -> KIT_DIRTY prompt -> Discard & restore)
  await page.getByTestId("kit-compare-restore-right").click();
  await expect(page.getByTestId("kit-compare-dirty-dialog")).toBeVisible();
  await page.getByTestId("kit-compare-dirty-discard").click();

  await expect(page.getByTestId("kit-compare-stage")).toHaveCount(0);
  await expect(page.getByLabel("--slide-accent", { exact: true })).toHaveValue("#ff0055");

  // Undo restore works in KitHistoryDrawer
  await openKitHistory(page);
  await expect(page.getByTestId("kit-history-undo")).toBeEnabled();
  await page.getByTestId("kit-history-undo").click();
  await expect(page.getByLabel("--slide-accent", { exact: true })).toHaveValue("#ffaa00");
});

test("compares template 3x3 grid, blueprint flow, and media kit sections with CodeMirror YAML diff", async ({
  page,
}) => {
  const v1Sha = runGit(["rev-parse", "HEAD"]);
  await fs.writeFile(path.join(library, "templates/hero.yml"), TEMPLATE_V2);
  await fs.writeFile(path.join(library, "blueprints/pitch.yml"), BLUEPRINT_V2);
  await fs.writeFile(path.join(library, "templates/social.yml"), GROUP_V2);

  const { url } = await start();

  // Template compare
  await page.goto(`${url}kits/templates/library/hero`);
  await openKitHistory(page);
  await page.getByTestId("kit-version-item").first().getByTestId("kit-version-compare").click();
  await expect(page.getByTestId("kit-compare-stage")).toBeVisible();
  await expect(page.getByTestId("kit-compare-from")).toHaveValue(v1Sha);
  await expect(page.getByTestId("kit-compare-grid-left")).toBeVisible();
  await expect(page.getByTestId("kit-compare-grid-right")).toBeVisible();
  await expect(page.getByTestId("kit-compare-iframe-left")).toBeVisible();
  await expect(page.getByTestId("kit-compare-iframe-right")).toBeVisible();
  await expect(page.getByTestId("kit-compare-structural-diffs")).toContainText("column");
  await expect(page.getByTestId("kit-compare-source-diff")).toBeVisible();

  // Blueprint compare
  await page.goto(`${url}kits/blueprints/library/pitch`);
  await openKitHistory(page);
  await page.getByTestId("kit-version-item").first().getByTestId("kit-version-compare").click();
  await expect(page.getByTestId("kit-compare-flow-left")).toBeVisible();
  await expect(page.getByTestId("kit-compare-flow-right")).toBeVisible();
  await expect(page.getByTestId("kit-compare-structural-diffs")).toContainText("outro");
  await expect(page.getByTestId("kit-compare-source-diff")).toBeVisible();

  // Media kit compare
  await page.goto(`${url}kits/media/library/social`);
  await openKitHistory(page);
  await page.getByTestId("kit-version-item").first().getByTestId("kit-version-compare").click();
  await expect(page.getByTestId("kit-compare-iframe-left")).toBeVisible();
  await expect(page.getByTestId("kit-compare-iframe-right")).toBeVisible();
  await expect(page.getByTestId("kit-compare-structural-diffs")).toContainText("midnight");
  await expect(page.getByTestId("kit-compare-source-diff")).toBeVisible();
});
