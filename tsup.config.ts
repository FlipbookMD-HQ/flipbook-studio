import { defineConfig } from "tsup";

// Builds the server. Runtime dependencies stay external and load from node_modules.
export default defineConfig({
  entry: { main: "src/server/main.ts", "song-export.worker": "src/server/song-export.worker.ts" },
  outDir: "dist/server",
  format: ["esm"],
  platform: "node",
  target: "node20",
  sourcemap: true,
  clean: true,
  // It reads its example from its own folder. Not needed any more once it is in "dependencies" (US-89).
  external: ["@flipbook-md/motion"],
});
