import { spawn, type ChildProcess } from "node:child_process";
import { cp, rm } from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";

/** A Studio with its own songs, for one spec file that changes them or stops the server. */
export function ownStudio(port: number, env: NodeJS.ProcessEnv = {}) {
  const url = `http://127.0.0.1:${port}/`;
  const workspace = path.resolve(`.e2e-songs-${port}`);
  const config = path.resolve(".e2e-config", String(port));
  let server: ChildProcess;

  async function start() {
    server = spawn(
      process.execPath,
      ["bin/flipbook-studio.js", workspace, "--no-open", "--port", String(port)],
      {
        env: {
          ...process.env,
          FLIPBOOK_HOME: "fixtures/library",
          FLIPBOOK_STUDIO_CONFIG_DIR: config,
          ...env,
        },
      },
    );
    const answers = () =>
      fetch(url)
        .then((r) => r.ok)
        .catch(() => false);
    await expect.poll(answers, { timeout: 10_000 }).toBe(true);
  }
  /** Like a crash: Studio gets no chance to tidy up. */
  async function crash() {
    const gone = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGKILL");
    await gone;
  }
  async function fresh() {
    await rm(config, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
    await cp("fixtures/songs", workspace, { recursive: true });
    await start();
  }
  return { url, workspace, start, crash, fresh };
}
