import { defineConfig } from "vitest/config";

// GitHub runs each module as a job of its own: `npm test -- --project songs`.
// Every other test belongs to "decks", so a new file is never left out.
const MODULES: Record<string, string[]> = {
  songs: ["test/song*.test.ts"],
  videos: ["test/video*.test.ts"],
  kits: ["test/*kit*.test.ts", "test/blueprint*.test.ts", "test/group*.test.ts", "test/template*.test.ts"],
  ai: ["test/{ai,anthropic,chat,generate,llm,proposals,provider,rewrite,task,usage}*.test.ts"],
};
const module = (name: string, include: string[], others: string[] = []) => ({
  extends: true as const,
  test: { name, include, exclude: ["test/real-llm/**", ...others] },
});

export default defineConfig({
  test: {
    setupFiles: ["test/setup.ts"],
    environment: "node",
    testTimeout: 20_000,
    projects: [
      ...Object.entries(MODULES).map(([name, include]) => module(name, include)),
      module("decks", ["test/**/*.test.ts"], Object.values(MODULES).flat()),
    ],
  },
});
