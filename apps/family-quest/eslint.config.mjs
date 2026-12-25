import playwright from 'eslint-plugin-playwright';
import sharedConfig from '../../ng-libs/family-quest/eslint.config.mjs';

export default [
  ...sharedConfig,
  {
    ...playwright.configs['flat/recommended'],
    files: ['e2e/**/*.ts', 'playwright.config.mts'],
  },
];
