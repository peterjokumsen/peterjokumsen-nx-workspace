import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'app',
    componentPrefix: 'app',
    disablePreferStandalone: true,
    disablePreferOnPush: true,
  }),
  {
    ignores: ['.obsidian'],
  },
];

export default eslintConfig;
