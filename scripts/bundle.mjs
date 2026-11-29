// Bundles the npm libraries (Firebase, DiceBear) into plain scripts the app page can load.
import { build } from 'esbuild';

const common = { bundle: true, format: 'iife', platform: 'browser', target: 'chrome120', minify: true, legalComments: 'external', logLevel: 'info' };

await build({ ...common, entryPoints: ['src/cloud.js'], outfile: 'vendor/cloud.bundle.js' });
await build({ ...common, entryPoints: ['src/persona.js'], outfile: 'vendor/persona.bundle.js', globalName: 'Persona' });
