import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const execFileAsync = promisify(execFile);

const PORT = 4420;
const DECK_ID = Buffer.from("talk", "utf8").toString("base64url");
const SLIDE_1 = "slides/01_cover.slide.md";
const SLIDE_2 = "slides/02_point.slide.md";

let root: string;
let workspace: string;
let configDir: string;
let studio: Awaited<ReturnType<typeof startStudio>>;

async function gitCmd(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

test.beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-team-collab-"));
  workspace = path.join(root, "ws");
  configDir = path.join(root, "config");
  await fs.cp(path.resolve("fixtures/ws/blueprint-talk"), path.join(workspace, "talk"), { recursive: true });
  await gitCmd(workspace, ["init"]);
  await gitCmd(workspace, ["config", "user.name", "Host Machine"]);
  await gitCmd(workspace, ["config", "user.email", "host@machine.local"]);
  await gitCmd(workspace, ["add", "-A"]);
  await gitCmd(workspace, ["commit", "-m", "Initial workspace"]);

  studio = await startStudio(workspace, configDir, PORT, undefined, {}, ["--team"]);
});

test.afterEach(async () => {
  await stopStudio(studio.child);
  await fs.rm(root, { recursive: true, force: true });
});

test("two-user collaboration: profile edit, per-user git author, FILE_CONFLICT, and isolated undo", async ({
  browser,
}) => {
  const adminCtx = await browser.newContext();
  const adminPage = await adminCtx.newPage();

  // 1. Admin setup.
  await adminPage.goto(studio.url);
  await expect(adminPage).toHaveURL(/\/setup$/);
  await adminPage.getByLabel("Username").fill("ada");
  await adminPage.getByLabel("Display name").fill("Ada Lovelace");
  await adminPage.getByLabel("Git email").fill("ada@team.local");
  await adminPage.getByLabel("Password (at least 8 characters)").fill("ada-pass-123");
  await adminPage.getByRole("button", { name: "Create Admin account" }).click();
  await expect(adminPage).toHaveURL(studio.url);

  // Create Member account.
  await adminPage.goto(`${studio.url}settings`);
  await adminPage.getByRole("tab", { name: "Team" }).click();
  const createForm = adminPage.locator(".team-create-form");
  await createForm.getByLabel("Username").fill("grace");
  await createForm.getByLabel("Display name").fill("Grace Hopper");
  await createForm.getByLabel("Git email").fill("grace@team.local");
  await createForm.getByLabel("Password (min 8 chars)").fill("grace-pass-123");
  await createForm.getByRole("button", { name: "Create user" }).click();
  await expect(adminPage.getByTestId("team-user-grace")).toBeVisible();

  // 2. Member signs in and updates display name via ProfileDialog.
  const memberCtx = await browser.newContext();
  const memberPage = await memberCtx.newPage();
  await memberPage.goto(studio.url);
  await expect(memberPage).toHaveURL(/\/login$/);
  await memberPage.getByLabel("Username").fill("grace");
  await memberPage.getByLabel("Password").fill("grace-pass-123");
  await memberPage.getByRole("button", { name: "Sign in" }).click();
  await expect(memberPage).toHaveURL(studio.url);

  await memberPage.getByTestId("account-settings-button").click();
  const profileDialog = memberPage.getByTestId("profile-dialog");
  await expect(profileDialog).toBeVisible();
  await profileDialog.getByLabel("Display name").fill("Grace M. Hopper");
  await profileDialog.getByRole("button", { name: "Save changes" }).click();
  await expect(profileDialog).toBeHidden();
  await expect(memberPage.getByTestId("team-account-chip")).toContainText("Grace M. Hopper");

  // 3. Admin edits slide 1 and saves a version; Member edits slide 2 and saves a version.
  await adminPage.goto(`${studio.url}decks/${DECK_ID}/slides/${encodeURIComponent(SLIDE_1)}`);
  await expect(adminPage.getByTestId("save-status")).toHaveText("Saved");
  await adminPage.getByLabel("Markdown").fill("# Title by Ada\n\nAda edit.");
  await adminPage.getByRole("button", { name: "Save", exact: true }).click();
  await expect(adminPage.getByTestId("save-status")).toHaveText("Saved");

  await adminPage.getByTestId("tool-history").click();
  await adminPage.getByLabel("Note (optional)").fill("Ada version 1");
  await adminPage.getByRole("button", { name: "Save version" }).click();
  await expect(adminPage.getByText("Ada version 1").first()).toBeVisible();
  await adminPage.getByTestId("tool-write").click();

  await memberPage.goto(`${studio.url}decks/${DECK_ID}/slides/${encodeURIComponent(SLIDE_2)}`);
  await expect(memberPage.getByTestId("save-status")).toHaveText("Saved");

  // Member does NOT see Admin's undo step on this deck.
  const memberUndo = memberPage.getByTestId("undo-controls").getByRole("button", { name: /^Undo/ });
  await expect(memberUndo).toBeDisabled();

  await memberPage.getByLabel("Markdown").fill("# Context by Grace\n\nGrace edit.");
  await memberPage.getByRole("button", { name: "Save", exact: true }).click();
  await expect(memberPage.getByTestId("save-status")).toHaveText("Saved");
  await expect(memberUndo).toHaveAccessibleName("Undo: Edit slide 2");

  await memberPage.getByTestId("tool-history").click();
  await memberPage.getByLabel("Note (optional)").fill("Grace version 1");
  await memberPage.getByRole("button", { name: "Save version" }).click();
  await expect(memberPage.getByText("Grace version 1").first()).toBeVisible();
  await memberPage.getByTestId("tool-write").click();

  // Verify git log authors match each signed-in user (not host git config).
  const log = await gitCmd(workspace, ["log", "-n", "2", "--format=%an <%ae> | %s"]);
  const logLines = log.split("\n");
  expect(logLines).toContain("Grace M. Hopper <grace@team.local> | Grace version 1");
  expect(logLines).toContain("Ada Lovelace <ada@team.local> | Ada version 1");
  expect(log).not.toContain("Host Machine");

  // 4. Independent different-slide undo: Grace undoes slide 2 without affecting Ada's slide 1.
  await memberUndo.click();
  await expect(memberPage.getByLabel("Markdown")).not.toContainText("Grace edit.");

  // 5. FILE_CONFLICT & ConflictDialog: both open slide 1; Grace saves; Ada saves -> ConflictDialog.
  await memberPage.goto(`${studio.url}decks/${DECK_ID}/slides/${encodeURIComponent(SLIDE_1)}`);
  await expect(memberPage.getByTestId("save-status")).toHaveText("Saved");

  await memberPage.getByLabel("Markdown").fill("# Title by Grace\n\nGrace wins.");
  await memberPage.getByRole("button", { name: "Save", exact: true }).click();
  await expect(memberPage.getByTestId("save-status")).toHaveText("Saved");

  await adminPage.getByLabel("Markdown").fill("# Title by Ada\n\nAda stale edit.");
  await adminPage.getByRole("button", { name: "Save", exact: true }).click();

  await expect(adminPage.getByRole("heading", { name: "Changed on disk" })).toBeVisible();
  await expect(adminPage.getByTestId("disk-version")).toContainText("Grace wins.");
  await expect(adminPage.getByTestId("local-version")).toContainText("Ada stale edit.");
  await adminPage.getByRole("button", { name: "Reload (discard my changes)" }).click();
  await expect(adminPage.getByLabel("Markdown")).toContainText("Grace wins.");

  // 6. UNDO_CONFLICT: Ada still has "Undo: Edit slide 1" from earlier, but Grace modified slide 1.
  const adminUndo = adminPage.getByTestId("undo-controls").getByRole("button", { name: /^Undo/ });
  await adminUndo.click();
  await expect(adminPage.getByTestId("undo-error")).toContainText("UNDO_CONFLICT");

  await adminCtx.close();
  await memberCtx.close();
});
