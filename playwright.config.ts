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

const IN_ALL = [
  "sound.spec.ts",
  "video-preview.spec.ts",
  "video-placing.spec.ts",
  "video-framing.spec.ts",
  "video-animating.spec.ts",
];
// US-89, US-90, US-91, US-68: on GitHub, Firefox shows no scene and plays no sound, so it checks videos only on a developer's computer.
const IN_FIREFOX = process.env.CI ? ["sound.spec.ts"] : IN_ALL;

// US-88: these make real videos, which keeps the whole computer busy. Other tests are timed, so they go first.
const EXPORTS = ["video-export.spec.ts", "video-goal.spec.ts", "video-send.spec.ts", "video-walk.spec.ts"];

export default defineConfig({
  testDir: "e2e",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: EXPORTS },
    // US-80, US-89, US-90, US-91, US-68: sound and scenes are made by the browser itself, so they are checked in all three.
    { name: "firefox", use: { ...devices["Desktop Firefox"] }, testMatch: IN_FIREFOX },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, testMatch: IN_ALL },
    // To run only these: `npx playwright test --project=exports --no-deps`.
    {
      name: "exports",
      use: { ...devices["Desktop Chrome"] },
      testMatch: EXPORTS,
      dependencies: ["chromium", "firefox", "webkit"],
    },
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
