#!/usr/bin/env node
/**
 * Compile the eight base model files to the isolated .drizzle-build output
 * that drizzle.base.config.ts consumes.
 *
 * Why this exists: the models use ESM `.js` import specifiers under
 * moduleResolution "bundler". drizzle-kit loads schema files through CJS
 * `require`, which cannot follow `./user.js` to `./user.ts`, so generation
 * against the .ts sources fails with "Cannot find module './user.js'".
 * Compiling first produces JS whose specifiers CJS can resolve, without
 * changing a single source import.
 *
 * Emits to .drizzle-build, NOT dist — dist is the application build artifact.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, '.drizzle-build');

// Start clean so the generation step can never read a stale model.
if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });

const tsc = path.join('node_modules', 'typescript', 'bin', 'tsc');
if (!existsSync(path.join(root, tsc))) {
  console.error('TypeScript not found. Run npm install first.');
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [tsc, '--outDir', '.drizzle-build', '--declaration', 'false'],
  { stdio: 'inherit', cwd: root },
);

if (result.status !== 0) {
  console.error('Base schema build failed.');
  process.exit(result.status ?? 1);
}

const emitted = path.join(outDir, 'models');
if (!existsSync(emitted)) {
  console.error(`Build produced no ${emitted}. Check tsconfig rootDir/outDir.`);
  process.exit(1);
}

console.log(`\n✅ Base models compiled to ${path.relative(root, emitted)}`);
