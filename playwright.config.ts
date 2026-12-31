import { defineConfig, devices } from "@playwright/test";

const studio = (workspace: string, port: number) => ({
  command: `node bin/flipbook-studio.js ${workspace} --no-open --port ${port}`,
  url: `http://127.0.0.1:${port}/`,
  reuseExistingServer: false,
  // Each server has its own settings folder, never the real one.
  env: { FLIPBOOK_HOME: "fixtures/library", FLIPBOOK_STUDIO_CONFIG_DIR: `.e2e-config/${port}` },
});

const fresh = (workspace: string, port: number, source = "") => {
  const server = studio(workspace, port);
  return { ...server, command: `node e2e/fresh-workspace.mjs ${workspace} ${source} && ${server.command}` };
};

// US-80, US-89: sound and pictures are made by the browser itself, and measured while they play. They run
// alone (scripts/checks.mjs), in all three browsers.
const TIMED = ["sound.spec.ts", "video-preview.spec.ts"];
// US-90, US-91, US-68: work on a scene. Only the tests of the pointer and the drawing, with the tag
// @browsers, depend on the browser. The rest runs in Chromium.
const SCENES = ["video-placing.spec.ts", "video-framing.spec.ts", "video-animating.spec.ts"];
// US-88: these make real videos, which keeps the whole computer busy.
const EXPORTS = ["video-export.spec.ts", "video-goal.spec.ts", "video-send.spec.ts", "video-walk.spec.ts"];

/** A project tests whole files, or only the tagged tests of the scenes. */
const other = (name: string, device: keyof typeof devices) => ({
  name,
  use: { ...devices[device] },
  testMatch: [...TIMED, ...SCENES],
  // The title of a test starts with its file.
  grep: new RegExp(`${TIMED.map((file) => file.replaceAll(".", "\\.")).join("|")}|@browsers`),
  // These say nothing about the browser.
  grepInvert: /@chromium/,
});

export default defineConfig({
  testDir: "e2e",
  // To run one group: `npx playwright test --project=pages`.
  projects: [
    { name: "pages", use: { ...devices["Desktop Chrome"] }, testIgnore: [...TIMED, ...EXPORTS] },
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testMatch: TIMED },
    other("firefox", "Desktop Firefox"),
    other("webkit", "Desktop Safari"),
    { name: "exports", use: { ...devices["Desktop Chrome"] }, testMatch: EXPORTS },
  ],
  webServer: [
    studio("fixtures/ws", 4391),
    studio("fixtures/empty", 4392),
    // Fresh, writable workspaces: an empty one for creating decks, a copy of fixtures/edit for editing.
    fresh(".e2e-workspace", 4393),
    fresh(".e2e-edit", 4394, "fixtures/edit"),
    // Present and export, on a PATH without ffmpeg: PNG export works, video reports ffmpeg missing.
    {
      ...fresh(".e2e-export", 4395, "fixtures/edit"),
      command: `"${process.execPath}" e2e/fresh-workspace.mjs .e2e-export fixtures/edit && "${process.execPath}" bin/flipbook-studio.js .e2e-export --no-open --port 4395`,
      env: {
        FLIPBOOK_HOME: "fixtures/library",
        FLIPBOOK_STUDIO_CONFIG_DIR: ".e2e-config/4395",
        PATH: "/usr/bin:/bin",
      },
    },
    // Theme editor: a fresh workspace and a fresh, empty library.
    {
      ...studio(".e2e-kits", 4396),
      command: `"${process.execPath}" e2e/fresh-workspace.mjs .e2e-kits fixtures/kits && "${process.execPath}" e2e/fresh-workspace.mjs .e2e-library && "${process.execPath}" bin/flipbook-studio.js .e2e-kits --no-open --port 4396 --library .e2e-library`,
    },
    // Blueprint editor: a copy of fixtures/ws (blueprint-talk) and its own empty library.
    {
      ...studio(".e2e-blueprints", 4397),
      command: `"${process.execPath}" e2e/fresh-workspace.mjs .e2e-blueprints fixtures/ws && "${process.execPath}" e2e/fresh-workspace.mjs .e2e-bp-library && "${process.execPath}" bin/flipbook-studio.js .e2e-blueprints --no-open --port 4397 --library .e2e-bp-library`,
    },
    // US-61: songs, on a copy that the tests change.
    // Its settings are fresh too, because they hold the recovery copies.
    {
      ...studio(".e2e-songs", 4425),
      command: `"${process.execPath}" e2e/fresh-workspace.mjs .e2e-config/4425 && ${fresh(".e2e-songs", 4425, "fixtures/songs").command}`,
    },
    // Media kit editor: an empty workspace and a library with two templates and a blueprint.
    {
      ...studio(".e2e-media", 4398),
      command: `"${process.execPath}" e2e/fresh-workspace.mjs .e2e-media && "${process.execPath}" e2e/fresh-workspace.mjs .e2e-media-library fixtures/kit-library && "${process.execPath}" bin/flipbook-studio.js .e2e-media --no-open --port 4398 --library .e2e-media-library`,
    },
  ],
});
