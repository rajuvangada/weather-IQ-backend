#!/usr/bin/env node
/**
 * Scrape the Framer reference site into artifacts/reference/contextdev/.
 *
 * Build-time tool. Not imported by the application.
 *
 * Usage (from weather-IQ-backend/):
 *   node scripts/context-scrape-reference.mjs
 *   node scripts/context-scrape-reference.mjs --url https://example.com
 *   node scripts/context-scrape-reference.mjs --max-age-ms 0        # fresh, re-bills
 *
 * Requires CONTEXT_DEV_API_KEY in the environment or in .env.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..');

dotenv.config({ path: path.resolve(here, '..', '.env') });

const DEFAULTS = {
  url: 'https://invigorated-status-218135.framer.app/',
  maxAgeMs: 259_200_000, // documented default: 3 days
  outRoot: path.join(REPO_ROOT, 'artifacts', 'reference', 'contextdev'),
};

function parseArgs(argv) {
  const out = { ...DEFAULTS, fresh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') out.url = argv[++i];
    else if (a === '--out') out.outRoot = path.resolve(argv[++i]);
    else if (a === '--max-age-ms') out.maxAgeMs = Number(argv[++i]);
    else if (a === '--fresh') out.fresh = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    'Usage: node scripts/context-scrape-reference.mjs [--url <url>] [--out <dir>] [--max-age-ms <n>] [--fresh]',
  );
  process.exit(0);
}
if (args.fresh) args.maxAgeMs = 0;

const { contextDevService } = await import('../dist/services/contextDevService.js').catch(
  async () => await import('../src/services/contextDevService.ts'),
);

if (!contextDevService.isConfigured()) {
  console.error(
    'CONTEXT_DEV_API_KEY is not set.\n' +
      'Add it to weather-IQ-backend/.env, then re-run. No request was sent.',
  );
  process.exit(1);
}

const slug = (u) => {
  try {
    return new URL(u).hostname.replace(/[^a-z0-9.-]/gi, '_');
  } catch {
    return 'scrape';
  }
};
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.join(args.outRoot, `${stamp}-${slug(args.url)}`);

console.log(`Scraping ${args.url}`);
console.log(`maxAgeMs=${args.maxAgeMs}  ->  ${path.relative(REPO_ROOT, outDir)}`);

try {
  const { result, persisted } = await contextDevService.scrapeAndPersist(args.url, outDir, {
    maxAgeMs: args.maxAgeMs,
  });

  console.log('\n--- result ---');
  console.log('request_id        ', result.requestId ?? '(none)');
  console.log('credits consumed  ', result.creditsConsumed ?? '(n/a)');
  console.log('credits remaining ', result.creditsRemaining ?? '(n/a)');
  console.log('cache             ', result.cacheStatus ?? '(n/a)', `${result.cacheAgeMs ?? 0}ms`);
  console.log('title             ', result.title ?? '(none)');
  console.log('partial           ', result.isPartial);
  console.log('html              ', result.html ? `${result.html.length} bytes` : 'not returned');
  console.log('markdown          ', result.markdown ? `${result.markdown.length} bytes` : 'not returned');
  console.log('screenshot        ', result.screenshotDataUri ? 'returned' : 'not returned');
  console.log('images            ', result.images.length);

  if (persisted.warnings.length) {
    console.log('\n--- warnings ---');
    for (const w of persisted.warnings) {
      console.log(`  [${w.format}] ${w.code ?? ''} ${w.message}`.trim());
    }
  }

  console.log('\n--- files written ---');
  for (const f of persisted.files) console.log('  ', f);
  console.log(`\nOutput: ${persisted.directory}`);

  // Non-zero exit when a requested format failed, so a caller can react.
  process.exit(persisted.warnings.length > 0 ? 2 : 0);
} catch (e) {
  console.error(`\nScrape failed: ${e.name}: ${e.message}`);
  if (e.status) console.error(`  HTTP status: ${e.status}`);
  if (e.code) console.error(`  error code:  ${e.code}`);
  process.exit(1);
}
