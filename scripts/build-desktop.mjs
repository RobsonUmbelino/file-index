import { build } from 'esbuild'

const options = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron', 'better-sqlite3'],
  outExtension: { '.js': '.cjs' },
}

await Promise.all([
  build({
    ...options,
    entryPoints: {
      main: 'src/main/main.ts',
      preload: 'src/preload/index.ts',
      'scan-worker': 'src/main/indexing/worker.ts',
      'duplicates-worker': 'src/main/duplicates-worker.ts',
    },
    outdir: 'dist/desktop',
  }),
  build({ ...options, entryPoints: ['tests/indexing.test.ts', 'tests/duplicates.test.ts'], outdir: 'dist/tests' }),
])
