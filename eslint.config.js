import svelte from 'eslint-plugin-svelte';
import tseslint from 'typescript-eslint';

const webProject = './packages/web/tsconfig.json';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      'node_modules/**',
      // Local state of the dev players (dev/players): not ours, and not always JavaScript.
      '.work/**',
      'packages/web/src/lib/api-schema.d.ts',
    ],
  },
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: './tsconfig.check.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  { files: ['**/*.js', '**/*.mjs'], ...tseslint.configs.disableTypeChecked },
  // The web UI runs in a browser: it has its own tsconfig (DOM, bundler resolution) and Svelte
  // files, which are parsed by svelte-eslint-parser with TypeScript inside.
  ...svelte.configs['flat/recommended'].map((config) => ({
    ...config,
    files: ['packages/web/**/*.svelte'],
  })),
  {
    files: ['packages/web/**/*.ts', 'packages/web/**/*.svelte'],
    languageOptions: {
      parserOptions: {
        project: webProject,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.svelte'],
      },
    },
  },
  {
    files: ['packages/web/**/*.svelte'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  // A listener that asks the server must go through the gate (a burst counts once, never two reads
  // at once): `refetchOn`, `resource` or `onTopicsGated`. A bare `onTopics` is for what makes no
  // request; a use that is one says so where it is (an `eslint-disable` with the reason).
  {
    files: ['packages/web/**/*.ts', 'packages/web/**/*.svelte'],
    ignores: ['packages/web/src/lib/events.svelte.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='onTopics']",
          message:
            'A bare onTopics must never ask the server: use refetchOn, resource or onTopicsGated (see "Events" in AGENTS.md).',
        },
      ],
    },
  },
  // Runes files (`.svelte.ts`) hold module-level state, which reads as an unused expression to
  // the generic rules.
  {
    files: ['packages/web/**/*.svelte.ts'],
    rules: { '@typescript-eslint/no-unnecessary-condition': 'off' },
  },
);
