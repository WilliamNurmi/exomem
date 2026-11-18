module.exports = {
  root: true,
  env: {
    node: true,
    es2021: true,
  },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    project: ['./tsconfig.json'],
    tsconfigRootDir: __dirname,
    sourceType: 'module',
    ecmaVersion: 12,
  },
  plugins: ['@typescript-eslint', 'import'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/strict-type-checked',
    'prettier',
  ],
  rules: {
    'no-console': ['warn', { allow: ['warn', 'error'] }],
    'semi': ['error', 'always'],
    '@typescript-eslint/semi': ['error', 'always'],
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    // Private extensions build on the public code, never the other way round (docs/extensions.md).
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['**/private/**'],
            message: 'Tracked code must not import from private/. Reach extensions through src/extensions/manifest.ts.',
          },
        ],
      },
    ],
    '@typescript-eslint/quotes': [
      'error',
      'single',
      { allowTemplateLiterals: true, avoidEscape: true },
    ],
  },
}; 
