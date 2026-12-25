import jsoncEslintParser from 'jsonc-eslint-parser';
import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'pjMdr',
    componentPrefix: 'pj-mdr',
    disablePreferStandalone: true,
    disablePreferOnPush: true,
  }),
  {
    files: ['**/*.json'],
    rules: {
      '@nx/dependency-checks': 'warn',
    },
    languageOptions: {
      parser: jsoncEslintParser,
    },
  },
];

export default eslintConfig;
