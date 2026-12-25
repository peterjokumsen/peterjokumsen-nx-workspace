import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'app',
    componentPrefix: 'app',
    disablePreferOnPush: true,
  }),
];

export default eslintConfig;
