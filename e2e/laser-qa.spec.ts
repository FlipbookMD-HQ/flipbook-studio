import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const PORT = 4423;
const TALK = Buffer.from("blueprint-talk", "utf8").toString("base64url");

test.describe.configure({ mode: "serial" });

test.describe("US-37 Team mode laser pointer and live Q&A SSE/POST relay", () => {
  let root: string;
  let workspace: string;
  let configDir: string;
  let studio: Awaited<ReturnType<typeof startStudio>>;

  test.beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-laser-qa-"));
    workspace = path.join(root, "ws");
    configDir = path.join(root, "config");
    await fs.cp("fixtures/ws", workspace, { recursive: true });
    studio = await startStudio(workspace, configDir, PORT, undefined, {}, ["--team"]);
  });

  test.afterEach(async () => {
    await stopStudio(studio.child);
    await fs.rm(root, { recursive: true, force: true });
  });

  test("syncs laser pointer and live Q&A across separate browser contexts via SSE/POST", async ({
    page,
    browser,
  }) => {
    // Context 1 (Presenter): create Admin account and open Presenter View.
    await page.goto(`${studio.url}setup`);
    await page.getByLabel("Username").fill("admin");
    await page.getByLabel("Display name").fill("Ada Lovelace");
    await page.getByLabel("Git email").fill("ada@team.local");
    await page.getByLabel("Password (at least 8 characters)").fill("admin-pass-123");
    await page.getByRole("button", { name: "Create Admin account" }).click();
    await expect(page).toHaveURL(studio.url);

    await page.goto(`${studio.url}present/${TALK}/announcer`);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("#counter")).toHaveText("1 / 5");

    // Context 2 (Audience): isolated BroadcastChannel, so only SSE/POST relay can sync.
    const audienceContext = await browser.newContext();
    try {
      const audience = await audienceContext.newPage();
      await audience.goto(`${studio.url}login`);
      await audience.getByLabel("Username").fill("admin");
      await audience.getByLabel("Password").fill("admin-pass-123");
      await audience.getByRole("button", { name: "Sign in" }).click();
      await expect(audience).toHaveURL(studio.url);

      await audience.goto(`${studio.url}present/${TALK}/?slide=1`);
      await audience.waitForLoadState("networkidle");
      await expect(audience.locator("#counter")).toHaveText("1 / 5");

      // 1. Laser pointer sync from Presenter -> Audience over SSE/POST.
      await page.bringToFront();
      await page.locator("#laser-toggle").click();
      await expect(page.locator("#laser-toggle")).toHaveAttribute("aria-pressed", "true");

      const slideBox = await page.locator("#slide").boundingBox();
      expect(slideBox).toBeTruthy();
      const cx = slideBox!.x + slideBox!.width / 2;
      const cy = slideBox!.y + Math.min(120, slideBox!.height / 2);
      await expect(async () => {
        await page.mouse.move(cx - 10, cy - 10);
        await page.mouse.move(cx, cy, { steps: 3 });
        await expect(audience.locator("#laser-dot")).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 5_000 });

      await page.locator("#laser-toggle").click();
      await expect(page.locator("#laser-toggle")).toHaveAttribute("aria-pressed", "false");
      await expect(audience.locator("#laser-dot")).toBeHidden();

      // 2. Live Q&A submit from Audience -> Presenter, then Highlight -> Audience spotlight -> Answer.
      await audience.locator("#qa-toggle").click();
      await expect(audience.locator("#qa-drawer")).toBeVisible();
      await audience.locator("#qa-author").fill("Sam");
      await audience.locator("#qa-input").fill("How does SSE relay work?");
      await audience.locator("#qa-submit").click();
      await expect(audience.locator("#qa-status")).toHaveText("Question sent!");
      await audience.locator("#qa-close").click();

      await page.locator("#tab-qa").click();
      await expect(page.locator("#qa-list")).toContainText("How does SSE relay work?");
      await expect(page.locator("#qa-list")).toContainText("Sam");

      await page.locator('#qa-list [data-action="highlight"]').first().click();
      await expect(audience.locator("#qa-spotlight")).toBeVisible();
      await expect(audience.locator("#qa-spotlight-text")).toHaveText("How does SSE relay work?");
      await expect(audience.locator("#qa-spotlight-author")).toHaveText("— Sam");

      await page.locator('#qa-list [data-action="answer"]').first().click();
      await expect(audience.locator("#qa-spotlight")).toBeHidden();
    } finally {
      await audienceContext.close();
    }
  });
});
