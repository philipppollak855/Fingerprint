import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'dist-buero/**/*',
      'dist-mobil/**/*',
      'node_modules/**/*',
      '**/*.ts',
      '**/*.tsx',
      '**/*.js',
      '**/*.mjs',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
