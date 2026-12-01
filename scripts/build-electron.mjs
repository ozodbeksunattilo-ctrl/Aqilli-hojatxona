// Bundles the Electron main + preload scripts (TypeScript) into dist-electron/*.cjs.
import { build } from 'esbuild';
import { config } from 'dotenv';

// The 24/7 bot cloud (electron/cloud.ts): CLOUD_URL and SYNC_KEY from .env are baked into the app.
config();
const define = {
  __CLOUD_URL__: JSON.stringify(process.env.CLOUD_URL ?? ''),
  __SYNC_KEY__: JSON.stringify(process.env.SYNC_KEY ?? ''),
};

const watch = process.argv.includes('--watch');
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'serialport', 'node:sqlite'],
  logLevel: 'info',
  define,
};

await build({ ...common, entryPoints: ['electron/main.ts'], outfile: 'dist-electron/main.cjs' });
await build({ ...common, entryPoints: ['electron/preload.ts'], outfile: 'dist-electron/preload.cjs' });
if (watch) console.log('(watch mode not implemented — rerun after changes)');
