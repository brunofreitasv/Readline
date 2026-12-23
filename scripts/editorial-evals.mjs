import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..',import.meta.url));
const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve('vitest/package.json')),'vitest.mjs');
const temporary = mkdtempSync(join(tmpdir(),'readline-evals-'));
try {
  const [command,...args] = process.argv.slice(2);
  const statusPath = join(temporary,'exit-code');
  const proc = spawnSync(process.execPath,[bin,'run','--config','evals/vitest.config.ts'],{
    cwd:root,stdio:'inherit',env:{...process.env,READLINE_EVAL_COMMAND:command,READLINE_EVAL_ARGV:JSON.stringify(args),
      READLINE_EVAL_STATUS:statusPath},
  });
  const code = proc.status===0 ? Number(readFileSync(statusPath,'utf8')) : 2;
  process.exitCode = [0,1,2].includes(code) ? code : 2;
} catch {
  process.stderr.write('EVAL_RUNNER_DID_NOT_COMPLETE\n');
  process.exitCode=2;
} finally { rmSync(temporary,{recursive:true,force:true}); }
