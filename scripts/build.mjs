// Builds the CLI (Node, ESM) and the overlay (one browser file) into dist/.
import { rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });

await Promise.all([
  build({
    entryPoints: { cli: 'src/cli/bin.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    packages: 'external',
    legalComments: 'none',
  }),
  build({
    entryPoints: { overlay: 'src/overlay/index.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: ['es2020'],
    minify: true,
    legalComments: 'none',
  }),
]);
