import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "test-results/", "playwright-report/", "fixtures/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ["src/ui/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Screens copy fetched kits, drafts and settings into editable form state when they arrive.
      // That is deliberate, so this React Compiler rule (react-hooks 7) stays off.
      "react-hooks/set-state-in-effect": "off",
      // Rendered slide HTML belongs only in the sandboxed preview iframe (security: XSS).
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Render slide HTML only in the sandboxed preview iframe.",
        },
      ],
    },
  },
);
