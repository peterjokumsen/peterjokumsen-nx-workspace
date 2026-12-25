/* eslint-disable */
export default {
  displayName: 'md-parser',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: '../../coverage/ts-libs/md-parser',
  coverageThreshold: {
    global: {
      branches: 91,
      functions: 100,
      lines: 96,
      statements: 96,
    },
  },
};
