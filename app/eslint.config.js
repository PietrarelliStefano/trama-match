import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.worker },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // As in the suite's eslint.config.js (trama repo): types imported as types.
      "@typescript-eslint/consistent-type-imports": "error",
      // As in the suite: the app's own pieces instead of the browser's (CLAUDE.md: dates always with DateField,
      // confirmations with ConfirmDialog, texts with the app's dialogs).
      "no-restricted-syntax": [
        "error",
        { selector: "JSXAttribute[name.name='type'][value.value='date']", message: 'Niente <input type="date">: usa components/DateField (gg/mm/aaaa).' },
        { selector: "JSXAttribute[name.name='type'][value.value='time']", message: 'Niente <input type="time">: scrivi l\'ora come testo hh:mm, come il resto dell\'app.' },
        { selector: "JSXOpeningElement[name.name='select']", message: "Niente <select> nativo: usa components/Select (A6)." },
      ],
      "no-restricted-globals": [
        "error",
        { name: "confirm", message: "Niente confirm(): usa ConfirmDialog da components/Dialog." },
        { name: "prompt", message: "Niente prompt(): usa una finestra dell'app (components/Dialog)." },
      ],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "confirm", message: "Niente window.confirm: usa ConfirmDialog." },
        { object: "window", property: "prompt", message: "Niente window.prompt: usa una finestra dell'app." },
        { object: "globalThis", property: "confirm", message: "Niente confirm: usa ConfirmDialog." },
        { object: "globalThis", property: "prompt", message: "Niente prompt: usa una finestra dell'app." },
      ],
      // A leading underscore marks a value left out on purpose (as tsc's noUnusedParameters already allows).
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
);
