import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

const eslintConfig = [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'buJo',
    componentPrefix: 'bu-jo',
    disablePreferStandalone: true,
    disablePreferOnPush: true,
  }),
];

export default eslintConfig;
