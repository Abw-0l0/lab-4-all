/**
 * Fold the built Angular app into the server package so `npx kube-canvas`
 * ships one artifact and serves the UI from the same origin as the API.
 */
import { cp, rm, mkdir, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../dist/web/browser');
const target = resolve(here, '../../server/dist/public');

try {
  await access(source);
} catch {
  console.error(`web build not found at ${source} — did "ng build" run?`);
  process.exit(1);
}

await rm(target, { recursive: true, force: true });
await mkdir(dirname(target), { recursive: true });
await cp(source, target, { recursive: true });
console.log(`web → ${target}`);
