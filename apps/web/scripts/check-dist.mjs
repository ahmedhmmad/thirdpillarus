// CI gate after the release build: the test-only sign-in hook must not be in dist.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const dist = new URL('../dist', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const bad = walk(dist).filter((f) => /\.(js|html|css|map)$/.test(f) && readFileSync(f, 'utf8').includes('__bmsSignIn'));
if (bad.length) {
  console.error(`dist contains the e2e sign-in hook (__bmsSignIn): ${bad.join(', ')}`);
  process.exit(1);
}
console.log('dist is free of the e2e sign-in hook');
