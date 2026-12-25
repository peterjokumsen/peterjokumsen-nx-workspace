import nx from '@nx/eslint-plugin';

export function createAngularEslintConfig({
  directivePrefix,
  componentPrefix,
  disablePreferStandalone = false,
  disablePreferOnPush = false,
}) {
  const rules = {
    '@angular-eslint/directive-selector': [
      'error',
      {
        type: 'attribute',
        prefix: directivePrefix,
        style: 'camelCase',
      },
    ],
    '@angular-eslint/component-selector': [
      'error',
      {
        type: 'element',
        prefix: componentPrefix,
        style: 'kebab-case',
      },
    ],
  };

  if (disablePreferStandalone) {
    rules['@angular-eslint/prefer-standalone'] = 'off';
  }

  if (disablePreferOnPush) {
    // Angular 22's change-detection migration intentionally preserves pre-v22 Eager behavior on existing components.
    rules['@angular-eslint/prefer-on-push-component-change-detection'] = 'off';
  }

  return [
    ...nx.configs['flat/angular'],
    {
      files: ['**/*.ts'],
      rules,
    },
    ...nx.configs['flat/angular-template'],
  ];
}
