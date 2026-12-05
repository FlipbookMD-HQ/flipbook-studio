import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const PORT = 4422;
const deckId = Buffer.from("system-design.slide.md", "utf8").toString("base64url");

let root: string;
let workspace: string;
let configDir: string;
let studio: Awaited<ReturnType<typeof startStudio>>;

test.afterEach(async () => {
  if (studio) await stopStudio(studio.child);
  if (root) await fs.rm(root, { recursive: true, force: true });
});

test("Admin creates Viewer, restricts deck ACL, and Viewer gets read-only Studio + Present/Export", async ({
  browser,
}) => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-viewer-acls-"));
  workspace = path.join(root, "ws");
  configDir = path.join(root, "config");
  await fs.cp("fixtures/ws", workspace, { recursive: true });
  studio = await startStudio(workspace, configDir, PORT, undefined, {}, ["--team"]);

  const adminCtx = await browser.newContext();
  const adminPage = await adminCtx.newPage();

  // 1. Bootstrap Admin.
  await adminPage.goto(studio.url);
  await expect(adminPage).toHaveURL(/\/setup$/);
  await adminPage.getByLabel("Username").fill("admin");
  await adminPage.getByLabel("Display name").fill("Ada Lovelace");
  await adminPage.getByLabel("Git email").fill("ada@team.local");
  await adminPage.getByLabel("Password (at least 8 characters)").fill("admin-pass-123");
  await adminPage.getByRole("button", { name: "Create Admin account" }).click();
  await expect(adminPage).toHaveURL(studio.url);

  // 2. Create a Member (grace) and a Viewer (sam) in Settings -> Team.
  await adminPage.goto(`${studio.url}settings`);
  await adminPage.getByRole("tab", { name: "Team" }).click();
  const createForm = adminPage.locator(".team-create-form");

  await createForm.getByLabel("Username").fill("grace");
  await createForm.getByLabel("Display name").fill("Grace Hopper");
  await createForm.getByLabel("Git email").fill("grace@team.local");
  await createForm.getByLabel("Role").selectOption("member");
  await createForm.getByLabel("Password (min 8 chars)").fill("grace-pass-123");
  await createForm.getByRole("button", { name: "Create user" }).click();
  await expect(adminPage.getByTestId("team-user-grace")).toContainText("Member");

  await createForm.getByLabel("Username").fill("sam");
  await createForm.getByLabel("Display name").fill("Sam Stakeholder");
  await createForm.getByLabel("Git email").fill("sam@team.local");
  await createForm.getByLabel("Role").selectOption("viewer");
  await createForm.getByLabel("Password (min 8 chars)").fill("sam-pass-123");
  await createForm.getByRole("button", { name: "Create user" }).click();
  await expect(adminPage.getByTestId("team-user-sam")).toContainText("Viewer");

  // 3. Restrict system-design.slide.md to Sam (Viewer) only.
  const aclRow = adminPage.getByTestId(`deck-access-${deckId}`);
  await expect(aclRow).toBeVisible();
  await aclRow.locator("select").selectOption("allowlist");
  await aclRow.getByLabel(/Sam Stakeholder/).check();
  await aclRow.getByRole("button", { name: "Save access" }).click();
  await expect(adminPage.getByRole("status")).toContainText("Saved allowlist");

  // 4. Non-listed Member (grace) does not see restricted deck and receives 403 on direct access.
  const memberCtx = await browser.newContext();
  const memberPage = await memberCtx.newPage();
  await memberPage.goto(studio.url);
  await expect(memberPage).toHaveURL(/\/login$/);
  await memberPage.getByLabel("Username").fill("grace");
  await memberPage.getByLabel("Password").fill("grace-pass-123");
  await memberPage.getByRole("button", { name: "Sign in" }).click();
  await expect(memberPage).toHaveURL(studio.url);

  await expect(memberPage.locator(".deck-grid")).not.toContainText("System Design");
  const memberApiStatus = await memberPage.evaluate(
    async (id) => (await fetch(`/api/decks/${id}`)).status,
    deckId,
  );
  expect(memberApiStatus).toBe(403);
  const memberPresentStatus = await memberPage.evaluate(
    async (id) => (await fetch(`/present/${id}/`)).status,
    deckId,
  );
  expect(memberPresentStatus).toBe(403);

  // 5. Listed Viewer (sam) sees read-only Workspace and DeckStudioScreen, and can Present & Export.
  const viewerCtx = await browser.newContext();
  const viewerPage = await viewerCtx.newPage();
  await viewerPage.goto(studio.url);
  await expect(viewerPage).toHaveURL(/\/login$/);
  await viewerPage.getByLabel("Username").fill("sam");
  await viewerPage.getByLabel("Password").fill("sam-pass-123");
  await viewerPage.getByRole("button", { name: "Sign in" }).click();
  await expect(viewerPage).toHaveURL(studio.url);

  await expect(viewerPage.getByTestId("team-account-chip")).toContainText("Viewer");
  await expect(viewerPage.getByTestId("viewer-readonly-badge")).toBeVisible();
  await expect(viewerPage.getByRole("button", { name: "+ New deck" })).toHaveCount(0);

  // Open permitted deck.
  await viewerPage.goto(`${studio.url}decks/${deckId}/slides/%230`);
  await expect(viewerPage.getByTestId("deck-studio")).toBeVisible();
  await expect(viewerPage.getByTestId("viewer-readonly-badge")).toBeVisible();
  await expect(viewerPage.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(viewerPage.getByTestId("tool-write")).toHaveCount(0);
  await expect(viewerPage.getByTestId("tool-layout")).toHaveCount(0);
  await expect(viewerPage.getByTestId("tool-media")).toHaveCount(0);
  await expect(viewerPage.getByTestId("tool-ai")).toHaveCount(0);
  await expect(viewerPage.getByRole("button", { name: "Add slide after" })).toHaveCount(0);
  await expect(viewerPage.getByRole("button", { name: "Delete slide" })).toHaveCount(0);

  // Stage preview is visible.
  await expect(viewerPage.getByTestId("preview")).toBeVisible();

  // Present works for Viewer.
  const [presentTab] = await Promise.all([
    viewerCtx.waitForEvent("page"),
    viewerPage.getByRole("button", { name: "Present", exact: true }).click(),
  ]);
  await presentTab.waitForLoadState("domcontentloaded");
  await expect(presentTab).toHaveURL(new RegExp(`/present/${deckId}/`));
  await presentTab.close();

  // Export dialog opens and works for Viewer.
  await viewerPage.getByRole("button", { name: "Export…" }).click();
  await expect(viewerPage.getByRole("dialog")).toBeVisible();
  await expect(viewerPage.getByRole("button", { name: "Start export" })).toBeEnabled();
  await viewerPage.getByRole("button", { name: "Close" }).click();

  // Settings shows read-only notice for Viewer.
  await viewerPage.goto(`${studio.url}settings`);
  await expect(viewerPage.getByTestId("viewer-settings-notice")).toBeVisible();

  await viewerCtx.close();
  await memberCtx.close();
  await adminCtx.close();
});

test("solo mode shows zero ACL UI and allows full editing", async ({ page }) => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-solo-acls-"));
  workspace = path.join(root, "ws");
  configDir = path.join(root, "config");
  await fs.cp("fixtures/ws", workspace, { recursive: true });
  studio = await startStudio(workspace, configDir, PORT);

  await page.goto(studio.url);
  await expect(page.getByRole("button", { name: "+ New deck" })).toBeVisible();
  await expect(page.getByTestId("viewer-readonly-badge")).toHaveCount(0);

  await page.goto(`${studio.url}settings`);
  await expect(page.getByRole("tab", { name: "Team" })).toHaveCount(0);
  await expect(page.getByTestId("deck-access-section")).toHaveCount(0);
});
