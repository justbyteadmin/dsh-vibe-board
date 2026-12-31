import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = ['engine.test.mjs', 'migration.test.mjs', 'host.test.mjs', 'client.test.mjs', 'path_key.test.mjs'];
for (const script of scripts) {
  const result = spawnSync(process.execPath, [path.join(here, script)], { stdio: 'inherit', cwd: path.resolve(here, '..') });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log('PLUGIN TESTS OK');
