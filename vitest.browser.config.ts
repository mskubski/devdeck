import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.config.js';

const config = mergeConfig(base, defineConfig({ test: { testTimeout: 60_000 } }));
config.test!.include = ['packages/*/browser/**/*.test.ts'];
export default config;
