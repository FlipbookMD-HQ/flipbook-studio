import { expect, type Page } from "@playwright/test";

/**
 * Drags the focused handle with the keyboard: picks it up, presses each arrow and drops it. Each
 * step waits until the page announces it to screen readers. A fixed pause is too short on a busy
 * computer, and then a key is lost.
 */
export async function dragWithKeys(page: Page, arrows: ("ArrowUp" | "ArrowDown")[]) {
  const status = page.locator('[id^="DndLiveRegion"]').filter({ hasText: /\S/ });
  const over = / is over | was moved over /;
  // dnd-kit takes the next key only once it has drawn the step, just after it announces it.
  const drawn = () =>
    page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    );

  await page.keyboard.press("Space");
  await expect(status).toHaveText(over);
  await drawn();
  for (const arrow of arrows) {
    const before = (await status.textContent())!;
    await page.keyboard.press(arrow);
    await expect(status).not.toHaveText(before);
    await expect(status).toHaveText(over);
    await drawn();
  }
  await page.keyboard.press("Space");
  await expect(status).toHaveText(/^Dropped | was dropped over /);
}
