import { defineConfig } from 'vitest/config';
import base from '../vitest.config';

export default defineConfig({
  ...base,
  test:{...base.test, include:['evals/cli.entry.ts'],reporters:[],testTimeout:2_147_483_647},
});
