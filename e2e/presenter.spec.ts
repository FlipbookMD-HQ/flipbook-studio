import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const PORT = 4416;
const TALK = Buffer.from("blueprint-talk", "utf8").toString("base64url");

test.describe.configure({ mode: "serial" });

test.describe("US-33 Present menu, Audience HUD/Grid, and Presenter View", () => {
  let root: string;
  let workspace: string;
  let configDir: string;
  let studio: Awaited<ReturnType<typeof startStudio>>;

  test.beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-presenter-"));
    workspace = path.join(root, "ws");
    configDir = path.join(root, "config");
    await fs.cp("fixtures/ws", workspace, { recursive: true });
    studio = await startStudio(workspace, configDir, PORT);
  });

  test.afterEach(async () => {
    await stopStudio(studio.child);
    await fs.rm(root, { recursive: true, force: true });
  });

  test("Present dropdown launches current slide, start, and Presenter View with BroadcastChannel sync", async ({
    page,
    context,
  }) => {
    await page.goto(`${studio.url}decks/${TALK}/slides/${encodeURIComponent("slides/03_point.slide.md")}`);

    const optionsBtn = page.getByRole("button", { name: "Launch options" });
    await optionsBtn.click();
    const menu = page.getByRole("menu", { name: "Launch options" });
    await expect(menu.getByRole("menuitem", { name: "Present from current slide" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Present from start" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Presenter view" })).toBeVisible();

    const [fromCurrent] = await Promise.all([
      context.waitForEvent("page"),
      menu.getByRole("menuitem", { name: "Present from current slide" }).click(),
    ]);
    await fromCurrent.waitForLoadState("networkidle");
    expect(fromCurrent.url()).toMatch(/\?slide=3$/);
    await expect(fromCurrent.locator("#counter")).toHaveText("3 / 5");
    await fromCurrent.close();

    await optionsBtn.click();
    const [audience] = await Promise.all([
      context.waitForEvent("page"),
      menu.getByRole("menuitem", { name: "Present from start" }).click(),
    ]);
    await audience.waitForLoadState("networkidle");
    expect(audience.url()).toMatch(/\?slide=1$/);
    await expect(audience.locator("#counter")).toHaveText("1 / 5");

    // HUD auto-hides after pointer inactivity and reappears on pointer movement.
    const hud = audience.locator("nav.hud");
    await expect(hud).toHaveClass(/is-hidden/, { timeout: 5_000 });
    await audience.mouse.move(200, 200);
    await expect(hud).not.toHaveClass(/is-hidden/);

    // G opens the slide overview grid; Esc closes it; clicking a card jumps to that slide.
    await audience.keyboard.press("g");
    const grid = audience.locator("#overview-grid");
    await expect(grid).toBeVisible();
    await expect(grid.locator(".overview-card")).toHaveCount(5);
    await audience.keyboard.press("Escape");
    await expect(grid).toBeHidden();

    await audience.keyboard.press("g");
    await expect(grid).toBeVisible();
    await grid.locator(".overview-card").nth(1).click();
    await expect(grid).toBeHidden();
    await expect(audience.locator("#counter")).toHaveText("2 / 5");

    // Open Presenter View from the Present dropdown and verify Up next, timer, notes zoom, and sync.
    await optionsBtn.click();
    const [presenter] = await Promise.all([
      context.waitForEvent("page"),
      menu.getByRole("menuitem", { name: "Presenter view" }).click(),
    ]);
    await presenter.waitForLoadState("networkidle");
    expect(presenter.url()).toMatch(/\/announcer$/);

    // Syncs to current slide (2 / 5) via BroadcastChannel or navigate from Presenter -> Audience.
    await presenter.locator("#next").click();
    await expect(presenter.locator("#counter")).toHaveText("3 / 5");
    await expect(audience.locator("#counter")).toHaveText("3 / 5");
    await expect(presenter.locator("#up-next-slide")).toContainText("Give two options");

    // Speaker timer Start / Pause / Reset.
    await presenter.locator("#timer-toggle").click();
    await expect(presenter.locator("#timer-toggle")).toHaveText("Pause");
    await expect(presenter.locator("#speaker-timer")).not.toHaveText("00:00", { timeout: 3_000 });
    await presenter.locator("#timer-toggle").click();
    await expect(presenter.locator("#timer-toggle")).toHaveText("Start");
    await presenter.locator("#timer-reset").click();
    await expect(presenter.locator("#speaker-timer")).toHaveText("00:00");

    // Notes A+ font scale persists in localStorage.
    await presenter.locator("#notes-scale-up").click();
    const scale = await presenter.evaluate(() => Number(localStorage.getItem("flipbook-notes-scale")));
    expect(scale).toBeGreaterThan(1);

    // Last slide shows "End of presentation" in Up next and syncs back to Audience.
    await presenter.locator("#slide-strip button").last().click();
    await expect(presenter.locator("#counter")).toHaveText("5 / 5");
    await expect(presenter.locator("#up-next-slide")).toContainText("End of presentation");
    await expect(audience.locator("#counter")).toHaveText("5 / 5");
  });
});

test.describe("US-33 Team mode same-origin /present/:deckId/", () => {
  let root: string;
  let workspace: string;
  let configDir: string;
  let studio: Awaited<ReturnType<typeof startStudio>>;

  test.beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-presenter-team-"));
    workspace = path.join(root, "ws");
    configDir = path.join(root, "config");
    await fs.cp("fixtures/ws", workspace, { recursive: true });
    studio = await startStudio(workspace, configDir, PORT, undefined, {}, ["--team"]);
  });

  test.afterEach(async () => {
    await stopStudio(studio.child);
    await fs.rm(root, { recursive: true, force: true });
  });

  test("serves Audience and Presenter View on Studio's authenticated origin", async ({ page, context }) => {
    await page.goto(`${studio.url}setup`);
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Display name").fill("Ada Lovelace");
    await page.getByLabel("Git email").fill("ada@team.local");
    await page.getByLabel("Password (at least 8 characters)").fill("admin-pass-123");
    await page.getByRole("button", { name: "Create Admin account" }).click();
    await expect(page).toHaveURL(studio.url);

    await page.goto(`${studio.url}decks/${TALK}/slides/${encodeURIComponent("slides/02_point.slide.md")}`);
    const opened: string[] = [];
    context.on("page", (tab) => {
      void tab.waitForLoadState("networkidle").then(() => opened.push(tab.url()));
    });
    await page.getByRole("button", { name: "Present", exact: true }).click();
    await expect.poll(() => opened.length).toBe(2);

    const audienceUrl = opened.find((u) => u.includes(`/present/${TALK}/?slide=2`));
    const announcerUrl = opened.find((u) => u.endsWith(`/present/${TALK}/announcer`));
    expect(audienceUrl).toBeTruthy();
    expect(announcerUrl).toBeTruthy();
    expect(new URL(audienceUrl!).origin).toBe(new URL(studio.url).origin);

    const audienceTab = context.pages().find((p) => p.url() === audienceUrl)!;
    const announcerTab = context.pages().find((p) => p.url() === announcerUrl)!;
    await expect(audienceTab.locator("#counter")).toHaveText("2 / 5");
    await announcerTab.locator("#next").click();
    await expect(audienceTab.locator("#counter")).toHaveText("3 / 5");
  });
});
