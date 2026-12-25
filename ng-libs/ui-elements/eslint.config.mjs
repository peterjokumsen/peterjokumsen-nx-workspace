import jsoncEslintParser from 'jsonc-eslint-parser';
import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'pjUi',
    componentPrefix: 'pj-ui',
    disablePreferStandalone: true,
    disablePreferOnPush: true,
  }),
  {
    files: ['**/*.json'],
    rules: {
      '@nx/dependency-checks': 'error',
    },
    languageOptions: {
      parser: jsoncEslintParser,
    },
  },
];

export default eslintConfig;
