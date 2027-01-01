import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

export default defineConfig([
  // Third-party libraries that example plugins ship as built files.
  globalIgnores(['dist', '.data', '.models', 'public/help', 'examples/plugins/*/vendor', 'desktop/shell/dist', 'desktop/native/target', 'desktop/out']),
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
    files: ['public/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    // The desktop app's window process (Electron's main process), its tests and its build scripts run in Node.
    files: ['desktop/**/*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    // The window's preload and its own pages (Connect, offline) run beside its pages.
    files: ['desktop/shell/src/*.{js,cjs}'],
    languageOptions: { globals: globals.browser },
  },
  {
    // Electron loads a sandboxed preload as CommonJS.
    files: ['desktop/shell/src/preload.cjs'],
    languageOptions: { globals: globals.commonjs },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Example plugins: browser modules packed by scripts/build-example-plugins.ts.
    files: ['examples/plugins/**/*.{js,jsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    // These two build elements with React.createElement, where the refs rule takes every `ref` prop for
    // a ref read during render.
    files: ['examples/plugins/windows-98/**/*.js', 'examples/plugins/linux-terminal/**/*.js'],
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
    rules: {
      'react-refresh/only-export-components': ['error', { allowConstantExport: true, allowExportNames: ['useSession', 'useWorkspace'] }],
    },
  },
])
