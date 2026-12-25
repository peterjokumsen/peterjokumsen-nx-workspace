import { createAngularEslintConfig } from '../../eslint.angular.config.mjs';
import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  ...createAngularEslintConfig({
    directivePrefix: 'fq',
    componentPrefix: 'fq',
  }),
];
