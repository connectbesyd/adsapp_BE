import { createConfig } from '@adsapp/config/eslint';

export default createConfig({
  tsconfigRootDir: import.meta.dirname,
  ignores: ['src/generated/**', 'jest.config.js'],
});
