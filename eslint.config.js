// Lint for Altiora's own code. Agents write most of it, so the mistakes they
// tend to make are errors here, not review notes.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'test/fixtures/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'smart'],
      'no-implicit-globals': 'error',
    },
  },
  {
    files: ['app/public/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
];
