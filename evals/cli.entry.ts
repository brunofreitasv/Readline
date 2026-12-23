import { test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { runCli } from './cli';

test('editorial eval CLI', async () => {
  const code = await runCli(JSON.parse(process.env.READLINE_EVAL_ARGV ?? '[]'),
    process.env.READLINE_EVAL_COMMAND==='case' ? 'case' : 'run');
  writeFileSync(process.env.READLINE_EVAL_STATUS!,String(code),{flag:'wx',mode:0o600});
});
