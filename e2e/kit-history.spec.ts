import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

// US-29: Library kit git history (port 4418) with isolated temp --library and HOME.

const THEME_V1 = ":root {\n  --slide-accent: #ff0055;\n}\n";
const GROUP_V1 = [
  "name: social",
  "style: dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 1",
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

async function start() {
  const configDir = path.join(root, "config");
  await fs.mkdir(configDir, { mode: 0o700, recursive: true });
  studio = await startStudio(workspace, configDir, 4418, library, gitEnv);
  return studio;
}

test.beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-kit-history-e2e-")));
  workspace = path.join(root, "ws");
  library = path.join(root, "library");
  await fs.cp(path.resolve("fixtures/ws/blueprint-talk"), path.join(workspace, "talk"), { recursive: true });
  await fs.mkdir(path.join(library, "themes"), { recursive: true });
  await fs.mkdir(path.join(library, "templates"), { recursive: true });
  await fs.writeFile(path.join(library, "themes/dusk.css"), THEME_V1);
  await fs.writeFile(path.join(library, "themes/other.css"), ":root {\n  --slide-accent: #aaaaaa;\n}\n");
  await fs.writeFile(path.join(library, "templates/social.yml"), GROUP_V1);

  const home = path.join(root, "home");
  await fs.mkdir(home);
  gitEnv = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
});

test.afterEach(async () => {
  if (studio) await stopStudio(studio.child);
  studio = null;
});

async function openKitHistory(page: Page) {
  await page.getByTestId("kit-history-toggle").click();
  await expect(page.getByTestId("kit-history-panel")).toBeVisible();
}

test("initializes git in --library, saves 2 versions of theme & media kit, previews & restores v1 with KIT_DIRTY, and undoes", async ({
  page,
}) => {
  const { url } = await start();

  // 1. Open library theme `dusk`: starts in no-repo, offers opt-in git init.
  await page.goto(`${url}kits/themes/library/dusk`);
  await openKitHistory(page);
  await expect(page.getByTestId("kit-history-state")).toContainText("isn't in a git repository");

  await page.getByTestId("kit-save-version").click();
  await expect(page.getByTestId("kit-init-offer")).toBeVisible();
  await expect(fs.access(path.join(library, ".git"))).rejects.toThrow();

  await page.getByTestId("kit-init-confirm").click();
  await expect(page.getByTestId("kit-history-repo-root")).toHaveText(library);

  // 2. Save v1 of `dusk` (prompts for author once).
  await page.getByTestId("kit-version-note").fill("dusk v1");
  await page.getByTestId("kit-save-version").click();
  const author = page.getByTestId("history-author");
  await author.getByLabel("Name").fill("Kit Designer");
  await author.getByLabel("Email").fill("kit@example.com");
  await author.getByRole("button", { name: "Save author and version" }).click();

  await expect(page.getByTestId("kit-version-item")).toHaveCount(1);
  await expect(page.getByTestId("kit-version-item").first()).toContainText("dusk v1");

  // Sibling `other.css` remains untracked in git.
  const statusAfterTheme = execFileSync("git", ["status", "--porcelain"], {
    cwd: library,
    env: { ...process.env, ...gitEnv },
    encoding: "utf8",
  });
  expect(statusAfterTheme).toContain("?? themes/other.css");

  // 3. Edit `dusk` accent token, save to disk, then save v2.
  await page.getByLabel("--slide-accent", { exact: true }).fill("#0055ff");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes")).toHaveCount(0);

  await page.getByTestId("kit-version-note").fill("dusk v2");
  await page.getByTestId("kit-save-version").click();
  await expect(page.getByTestId("kit-version-item")).toHaveCount(2);

  // 4. Preview v1 on the sample stage, close drawer to inspect, then exit preview.
  await page.getByTestId("kit-version-item").nth(1).getByTestId("kit-version-preview").click();
  await page.getByTestId("kit-history-panel").getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("kit-preview-banner")).toContainText("dusk v1");
  await expect
    .poll(async () => (await page.getByTestId("theme-preview").getAttribute("srcdoc")) ?? "")
    .toContain("#ff0055");
  await page.getByTestId("kit-exit-preview").click();
  await expect(page.getByTestId("kit-preview-banner")).toHaveCount(0);

  // 5. Make disk dirty outside Studio, re-open History, then Restore v1 -> KIT_DIRTY dialog -> Discard & restore.
  await openKitHistory(page);
  const dirtyCss = ":root {\n  --slide-accent: #123456;\n}\n";
  await fs.writeFile(path.join(library, "themes/dusk.css"), dirtyCss);
  await page.getByTestId("kit-version-item").nth(1).getByTestId("kit-version-restore").click();
  await expect(page.getByTestId("kit-dirty-dialog")).toBeVisible();
  await page.getByTestId("kit-dirty-discard").click();
  await expect(page.getByTestId("kit-dirty-dialog")).toHaveCount(0);
  expect(await fs.readFile(path.join(library, "themes/dusk.css"), "utf8")).toBe(THEME_V1);

  // 6. Undo restore -> puts dirtyCss back on disk.
  await page.getByTestId("kit-history-undo").click();
  await expect.poll(async () => fs.readFile(path.join(library, "themes/dusk.css"), "utf8")).toBe(dirtyCss);

  // 7. Save version of media kit `social` (while `other.css` stays uncommitted).
  await page.goto(`${url}kits/media/library/social`);
  await openKitHistory(page);
  await page.getByTestId("kit-version-note").fill("social v1");
  await page.getByTestId("kit-save-version").click();
  await expect(page.getByTestId("kit-version-item")).toHaveCount(1);
  await expect(page.getByTestId("kit-version-item").first()).toContainText("social v1");
});

test("shows clear disabled/redirect states for built-in, /new, and deck-local kits", async ({ page }) => {
  const { url } = await start();

  // Built-in theme
  await page.goto(`${url}kits/themes/builtin/marvel-jarvis`);
  await openKitHistory(page);
  await expect(page.getByTestId("kit-history-state")).toContainText("Built-in kits are read-only");

  // Unsaved /new template
  await page.goto(`${url}kits/templates/new`);
  await openKitHistory(page);
  await expect(page.getByTestId("kit-history-state")).toContainText("Save this kit first");

  // Deck-local blueprint
  const deckId = Buffer.from("talk", "utf8").toString("base64url");
  await page.goto(`${url}kits/blueprints/deck/${deckId}`);
  await openKitHistory(page);
  await expect(page.getByTestId("kit-history-state")).toContainText("versioned with their deck");
  await expect(
    page.getByTestId("kit-history-panel").getByRole("link", { name: "Open deck History" }),
  ).toHaveAttribute("href", `/decks/${deckId}`);
});
