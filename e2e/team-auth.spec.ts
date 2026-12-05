import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const PORT = 4419;
const deckId = Buffer.from("system-design.slide.md", "utf8").toString("base64url");

let root: string;
let workspace: string;
let configDir: string;
let studio: Awaited<ReturnType<typeof startStudio>>;

test.beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-team-auth-"));
  workspace = path.join(root, "ws");
  configDir = path.join(root, "config");
  await fs.cp("fixtures/ws", workspace, { recursive: true });
  studio = await startStudio(workspace, configDir, PORT, undefined, {}, ["--team"]);
});

test.afterEach(async () => {
  await stopStudio(studio.child);
  await fs.rm(root, { recursive: true, force: true });
});

test("Admin bootstrap, Member RBAC, deck editing with CSRF, password reset, and immediate disable kick", async ({
  browser,
}) => {
  const adminCtx = await browser.newContext();
  const adminPage = await adminCtx.newPage();

  // 1. Every route redirects to /setup before an Admin exists.
  await adminPage.goto(`${studio.url}settings`);
  await expect(adminPage).toHaveURL(/\/setup$/);
  await expect(adminPage.getByTestId("setup-admin-screen")).toBeVisible();

  // 2. Create Admin account.
  await adminPage.getByLabel("Username").fill("admin");
  await adminPage.getByLabel("Display name").fill("Ada Lovelace");
  await adminPage.getByLabel("Git email").fill("ada@team.local");
  await adminPage.getByLabel("Password (at least 8 characters)").fill("admin-pass-123");
  await adminPage.getByRole("button", { name: "Create Admin account" }).click();

  await expect(adminPage).toHaveURL(studio.url);
  await expect(adminPage.getByTestId("team-account-chip")).toContainText("Ada Lovelace");
  await expect(adminPage.getByTestId("team-account-chip")).toContainText("Admin");

  // Setup route is permanently closed.
  await adminPage.goto(`${studio.url}setup`);
  await expect(adminPage).toHaveURL(studio.url);

  // 3. Admin creates a Member in Settings -> Team.
  await adminPage.goto(`${studio.url}settings`);
  await adminPage.getByRole("tab", { name: "Team" }).click();
  await expect(adminPage.getByTestId("team-section")).toBeVisible();

  const createForm = adminPage.locator(".team-create-form");
  await createForm.getByLabel("Username").fill("grace");
  await createForm.getByLabel("Display name").fill("Grace Hopper");
  await createForm.getByLabel("Git email").fill("grace@team.local");
  await createForm.getByLabel("Password (min 8 chars)").fill("grace-pass-123");
  await createForm.getByRole("button", { name: "Create user" }).click();
  await expect(adminPage.getByTestId("team-user-grace")).toContainText("Grace Hopper");
  await expect(adminPage.getByTestId("team-user-grace")).toContainText("Active");

  // 4. Member signs in from a separate browser context.
  const memberCtx = await browser.newContext();
  const memberPage = await memberCtx.newPage();
  await memberPage.goto(studio.url);
  await expect(memberPage).toHaveURL(/\/login$/);
  await memberPage.getByLabel("Username").fill("grace");
  await memberPage.getByLabel("Password").fill("grace-pass-123");
  await memberPage.getByRole("button", { name: "Sign in" }).click();

  await expect(memberPage).toHaveURL(studio.url);
  await expect(memberPage.getByTestId("team-account-chip")).toContainText("Grace Hopper");
  await expect(memberPage.getByTestId("team-account-chip")).toContainText("Member");

  // 5. Member can view & edit a deck (CSRF header attached automatically on mutating calls).
  await memberPage.goto(`${studio.url}decks/${deckId}/slides/%230`);
  const templateSelect = memberPage.getByLabel("Template");
  await expect(templateSelect).toBeVisible();
  await templateSelect.selectOption("summary");
  await memberPage.getByRole("button", { name: "Save", exact: true }).click();
  await expect(memberPage.getByTestId("save-status")).toHaveText("Saved");

  // 6. Member sees read-only AI status in Settings, no provider URLs/keys/Team controls, and gets 403 on Admin APIs.
  await memberPage.goto(`${studio.url}settings`);
  await expect(memberPage.getByTestId("member-ai-status")).toBeVisible();
  await expect(memberPage.getByRole("tab", { name: "Team" })).toHaveCount(0);
  await expect(memberPage.getByLabel("Base URL")).toHaveCount(0);

  const forbiddenStatus = await memberPage.evaluate(async () => {
    const res = await fetch("/api/team/users");
    return res.status;
  });
  expect(forbiddenStatus).toBe(403);

  // 7. Admin disables Member -> Member's very next action immediately redirects to /login.
  const memberRow = adminPage.getByTestId("team-user-grace");
  await memberRow.getByRole("button", { name: "Disable" }).click();
  await expect(memberRow).toContainText("Disabled");

  await memberPage.getByRole("link", { name: "Decks" }).click();
  await expect(memberPage).toHaveURL(/\/login/);

  // Disabled Member cannot sign in.
  await memberPage.getByLabel("Username").fill("grace");
  await memberPage.getByLabel("Password").fill("grace-pass-123");
  await memberPage.getByRole("button", { name: "Sign in" }).click();
  await expect(memberPage.getByRole("alert")).toContainText("AUTH_USER_DISABLED");

  // 8. Admin re-enables Member and resets password -> Member signs in with new password.
  await memberRow.getByRole("button", { name: "Enable" }).click();
  await expect(memberRow).toContainText("Active");
  await memberRow.getByRole("button", { name: "Reset password" }).click();
  await memberRow.getByLabel("New password").fill("new-grace-pass-456");
  await memberRow.getByRole("button", { name: "Save password" }).click();
  await expect(adminPage.getByRole("status")).toContainText('Reset password for "grace"');

  await memberPage.getByLabel("Username").fill("grace");
  await memberPage.getByLabel("Password").fill("new-grace-pass-456");
  await memberPage.getByRole("button", { name: "Sign in" }).click();
  await expect(memberPage).toHaveURL(studio.url);

  await memberCtx.close();
  await adminCtx.close();
});

test("rate-limits repeated failed logins with AUTH_RATE_LIMITED", async ({ page }) => {
  await page.goto(studio.url);
  await expect(page).toHaveURL(/\/setup$/);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Display name").fill("Ada Lovelace");
  await page.getByLabel("Git email").fill("ada@team.local");
  await page.getByLabel("Password (at least 8 characters)").fill("admin-pass-123");
  await page.getByRole("button", { name: "Create Admin account" }).click();
  await expect(page).toHaveURL(studio.url);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);

  for (let i = 0; i < 5; i += 1) {
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toContainText("AUTH_INVALID_CREDENTIALS");
  }

  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("AUTH_RATE_LIMITED");
  await expect(page.getByRole("alert")).toContainText(/Try again in \d+s/);
});
