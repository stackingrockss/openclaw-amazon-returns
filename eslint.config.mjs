export default [{
  files: ['src/**/*.mjs', 'demo/**/*.mjs'],
  rules: {
    'no-unused-vars': 'error', 'no-unreachable': 'error', 'no-dupe-keys': 'error',
    'no-constant-condition': 'error', 'no-fallthrough': 'error', 'no-eval': 'error',
    'no-duplicate-imports': 'error', 'eqeqeq': ['error', 'always', { null: 'ignore' }],
  },
}];
