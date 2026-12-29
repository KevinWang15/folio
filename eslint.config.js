import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig([
  // Third-party libraries that example plugins ship as built files.
  globalIgnores(['dist', '.data', '.models', 'public/help', 'examples/plugins/*/vendor']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['*.{js,ts}', 'backend/**/*.ts', 'dev/**/*.ts', 'tests/**/*.{js,ts}', '**/*.{mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['public/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // Example plugins: browser modules packed by scripts/build-example-plugins.ts. Windows 98 builds its
    // elements with React.createElement, where the refs rule takes every `ref` prop for a ref read during
    // render, so that rule is left to JSX code.
    files: ['examples/plugins/**/*.{js,jsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { 'react-hooks/refs': 'off' },
  },
  {
    // A terminal reads and filters control characters on purpose.
    files: ['examples/plugins/linux-terminal/**/*.js'],
    rules: { 'no-control-regex': 'off' },
  },
  {
    files: ['frontend/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
    rules: {
      'react-refresh/only-export-components': ['error', { allowConstantExport: true, allowExportNames: ['useSession', 'useWorkspace'] }],
    },
  },
])
