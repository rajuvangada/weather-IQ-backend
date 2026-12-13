/**
 * Context.dev service — offline tests.
 *
 * No live API call is made. Every case injects a fake axios instance, so a
 * missing or invalid key cannot cause a real request, and a bug here cannot
 * bill credits.
 *
 * These tests encode the parts of the response contract that are easy to get
 * wrong: the three-state `success` field, the base64 screenshot, and partial
 * responses. See the header of contextDevService.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ContextDevService,
  ContextDevConfigError,
  ContextDevRequestError,
} from '../../src/services/contextDevService.js';

/** 1x1 transparent PNG — a real image, so the magic-number check passes. */
const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const ok = (data) => ({ requested: true, success: true, data });
const notRequested = () => ({ requested: false, success: null, data: null });
const failed = (error_code, message) => ({
  requested: true,
  success: false,
  data: null,
  error_code,
  message,
});

/** A complete successful payload. */
function payload(over = {}) {
  return {
    url: 'https://example.com/',
    html: ok('<html><body>hi</body></html>'),
    markdown: ok('# Example'),
    screenshot: ok(PNG_1PX),
    images: ok([{ url: 'https://example.com/a.png', alt: 'a' }]),
    metadata: { title: 'Example' },
    cache_metadata: { status: 'miss', age_ms: 0 },
    key_metadata: { credits_consumed: 1, credits_remaining: 999 },
    request_id: 'd7aa1c3a-38d2-4fb5-92c8-0f0cac3efa37',
    ...over,
  };
}

/** Minimal axios double. `post` returns {data}; `get` returns bytes. */
function fakeHttp({ data, error, getData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]) } = {}) {
  const calls = [];
  return {
    calls,
    post: async (url, body, cfg) => {
      calls.push({ url, body, cfg });
      if (error) throw error;
      return { data: typeof data === 'function' ? data() : data };
    },
    get: async () => ({ data: getData, headers: { 'content-type': 'image/png' } }),
  };
}

let tmpRoot;
beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ctxdev-test-'));
});
afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

const svc = (http) => new ContextDevService(http);

describe('configuration', () => {
  // The service reads CONTEXT_DEV_API_KEY from the environment by default, and
  // the suite's globalSetup loads .env. Tests therefore pass an explicit key
  // value so they assert the function's logic, not whatever happens to be in
  // the developer's .env file.
  it('reports not configured for an empty or blank key', () => {
    expect(svc(fakeHttp()).isConfigured('')).toBe(false);
    expect(svc(fakeHttp()).isConfigured('   ')).toBe(false);
  });

  it('reports configured when a key is present', () => {
    expect(svc(fakeHttp()).isConfigured('ctxt_secret_x')).toBe(true);
  });

  it('reads the key from the environment when none is passed', () => {
    const prev = process.env.CONTEXT_DEV_API_KEY;
    try {
      process.env.CONTEXT_DEV_API_KEY = 'ctxt_secret_from_env';
      expect(svc(fakeHttp()).isConfigured()).toBe(true);
      delete process.env.CONTEXT_DEV_API_KEY;
      expect(svc(fakeHttp()).isConfigured()).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.CONTEXT_DEV_API_KEY;
      else process.env.CONTEXT_DEV_API_KEY = prev;
    }
  });

  it('throws a config error and sends nothing when the key is absent', async () => {
    const http = fakeHttp({ data: payload() });
    await expect(svc(http).scrape('https://example.com', { apiKey: '' })).rejects.toBeInstanceOf(
      ContextDevConfigError,
    );
    expect(http.calls).toHaveLength(0); // nothing was sent
  });

  it('rejects a non-http url before any request', async () => {
    const http = fakeHttp({ data: payload() });
    await expect(
      svc(http).scrape('ftp://example.com', { apiKey: 'k' }),
    ).rejects.toBeInstanceOf(ContextDevConfigError);
    expect(http.calls).toHaveLength(0);
  });
});

describe('request shape', () => {
  it('requests exactly the four intended formats and nothing else', async () => {
    const http = fakeHttp({ data: payload() });
    await svc(http).scrape('https://example.com', { apiKey: 'k' });
    expect(http.calls[0].body.formats).toEqual({
      html: true,
      markdown: true,
      screenshot: true,
      images: true,
    });
    expect(http.calls[0].body.formats).not.toHaveProperty('parse');
    expect(http.calls[0].body.formats).not.toHaveProperty('json');
    expect(http.calls[0].body.formats).not.toHaveProperty('product');
  });

  it('sends the key as a bearer token and never in the body', async () => {
    const http = fakeHttp({ data: payload() });
    await svc(http).scrape('https://example.com', { apiKey: 'ctxt_secret_abc' });
    expect(http.calls[0].cfg.headers.Authorization).toBe('Bearer ctxt_secret_abc');
    expect(JSON.stringify(http.calls[0].body)).not.toContain('ctxt_secret_abc');
  });

  it('defaults maxAgeMs to the documented 3 days', async () => {
    const http = fakeHttp({ data: payload() });
    await svc(http).scrape('https://example.com', { apiKey: 'k' });
    expect(http.calls[0].body.maxAgeMs).toBe(259_200_000);
  });

  it('passes an explicit maxAgeMs through unchanged (0 = fresh)', async () => {
    const http = fakeHttp({ data: payload() });
    await svc(http).scrape('https://example.com', { apiKey: 'k', maxAgeMs: 0 });
    expect(http.calls[0].body.maxAgeMs).toBe(0);
  });

  it('does not send actions, headers or country', async () => {
    const http = fakeHttp({ data: payload() });
    await svc(http).scrape('https://example.com', { apiKey: 'k' });
    const b = http.calls[0].body;
    expect(b).not.toHaveProperty('sharedParams');
    expect(b).not.toHaveProperty('actions');
    expect(b).not.toHaveProperty('parseParams');
  });
});

describe('successful scrape', () => {
  it('extracts every field and reports no warnings', async () => {
    const r = await svc(fakeHttp({ data: payload() })).scrape('https://example.com', { apiKey: 'k' });
    expect(r.html).toBe('<html><body>hi</body></html>');
    expect(r.markdown).toBe('# Example');
    expect(r.screenshotDataUri).toBe(PNG_1PX);
    expect(r.images).toHaveLength(1);
    expect(r.requestId).toBe('d7aa1c3a-38d2-4fb5-92c8-0f0cac3efa37');
    expect(r.creditsConsumed).toBe(1);
    expect(r.creditsRemaining).toBe(999);
    expect(r.isPartial).toBe(false);
    expect(r.warnings).toEqual([]);
  });
});

describe('three-state success field', () => {
  it('treats requested:false (success:null) as not-requested, not a failure', async () => {
    const r = await svc(
      fakeHttp({
        data: payload({ screenshot: notRequested(), images: notRequested() }),
      }),
    ).scrape('https://example.com', { apiKey: 'k' });
    expect(r.screenshotDataUri).toBeNull();
    expect(r.images).toEqual([]);
    // "we did not ask" must not be reported as a failure
    expect(r.warnings).toEqual([]);
  });

  it('records a failed format with its error code', async () => {
    const r = await svc(
      fakeHttp({ data: payload({ screenshot: failed('SCREENSHOT_FAILED', 'page too tall') }) }),
    ).scrape('https://example.com', { apiKey: 'k' });
    expect(r.screenshotDataUri).toBeNull();
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({
      format: 'screenshot',
      errorCode: 'SCREENSHOT_FAILED',
      message: 'page too tall',
    });
  });

  it('flags success:true with null data rather than writing an empty file', async () => {
    const r = await svc(
      fakeHttp({ data: payload({ markdown: { requested: true, success: true, data: null } }) }),
    ).scrape('https://example.com', { apiKey: 'k' });
    expect(r.markdown).toBeNull();
    expect(r.warnings.some((w) => w.format === 'markdown')).toBe(true);
  });
});

describe('partial responses', () => {
  it('preserves successful outputs and warns about the failed one', async () => {
    const r = await svc(
      fakeHttp({
        data: payload({
          isPartial: true,
          images: failed('IMAGES_FAILED', 'no images extracted'),
        }),
      }),
    ).scrape('https://example.com', { apiKey: 'k' });

    expect(r.isPartial).toBe(true);
    expect(r.markdown).toBe('# Example'); // kept
    expect(r.html).not.toBeNull(); // kept
    expect(r.images).toEqual([]);
    expect(r.warnings.map((w) => w.format)).toContain('images');
  });

  it('reads isPartial as strictly true (absent means complete)', async () => {
    const complete = await svc(fakeHttp({ data: payload() })).scrape('https://example.com', {
      apiKey: 'k',
    });
    expect(complete.isPartial).toBe(false);

    const partial = await svc(
      fakeHttp({ data: payload({ isPartial: false }) }),
    ).scrape('https://example.com', { apiKey: 'k' });
    expect(partial.isPartial).toBe(false);
  });
});

describe('request errors', () => {
  const axiosErr = (status, code, message) => {
    const e = new Error(message);
    e.isAxiosError = true;
    e.response = { status, data: { error: { code, message } } };
    return e;
  };

  // axios.isAxiosError accepts any object carrying isAxiosError: true, which
  // is what axiosErr() builds — no shimming of the axios module needed.

  it('surfaces a 401 as a typed request error with status', async () => {
    const err = await svc(fakeHttp({ error: axiosErr(401, 'UNAUTHORIZED', 'bad key') }))
      .scrape('https://example.com', { apiKey: 'k' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ContextDevRequestError);
    expect(err.status).toBe(401);
  });

  it('surfaces a 429 without retrying', async () => {
    const http = fakeHttp({ error: axiosErr(429, 'RATE_LIMITED', 'slow down') });
    await expect(svc(http).scrape('https://example.com', { apiKey: 'k' })).rejects.toBeInstanceOf(
      ContextDevRequestError,
    );
    expect(http.calls).toHaveLength(1); // one attempt, no storm
  });

  it('surfaces ZDR_NOT_ENABLED from a 403', async () => {
    const err = await svc(fakeHttp({ error: axiosErr(403, 'ZDR_NOT_ENABLED', 'no zdr') }))
      .scrape('https://example.com', { apiKey: 'k' })
      .catch((e) => e);
    expect(err.code).toBe('ZDR_NOT_ENABLED');
  });

  it('rejects a non-object response body', async () => {
    await expect(
      svc(fakeHttp({ data: 'not json' })).scrape('https://example.com', { apiKey: 'k' }),
    ).rejects.toBeInstanceOf(ContextDevRequestError);
  });
});

describe('persistence', () => {
  it('writes html, markdown, screenshot and a manifest', async () => {
    const dir = path.join(tmpRoot, 'run-a');
    const { result, persisted } = await svc(fakeHttp({ data: payload() })).scrapeAndPersist(
      'https://example.com',
      dir,
      { apiKey: 'k' },
    );

    expect(result.isPartial).toBe(false);
    expect(persisted.files).toEqual(
      expect.arrayContaining(['page.html', 'page.md', 'screenshot.png', 'manifest.json']),
    );

    const png = await fs.readFile(path.join(dir, 'screenshot.png'));
    // Real PNG bytes, not the base64 text.
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);

    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.requestId).toBe('d7aa1c3a-38d2-4fb5-92c8-0f0cac3efa37');
    expect(manifest.creditsConsumed).toBe(1);
    expect(manifest.formats).toMatchObject({ html: true, markdown: true, screenshot: true });
  });

  it('preserves partial failures in the manifest', async () => {
    const dir = path.join(tmpRoot, 'run-partial');
    await svc(
      fakeHttp({
        data: payload({ isPartial: true, images: failed('IMAGES_FAILED', 'none found') }),
      }),
    ).scrapeAndPersist('https://example.com', dir, { apiKey: 'k' });

    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.isPartial).toBe(true);
    expect(manifest.warnings).toHaveLength(1);
    expect(manifest.warnings[0]).toMatchObject({ format: 'images', errorCode: 'IMAGES_FAILED' });
    // the outputs that did succeed are still on disk
    await expect(fs.access(path.join(dir, 'page.md'))).resolves.toBeUndefined();
  });

  it('refuses to overwrite an existing output directory', async () => {
    const dir = path.join(tmpRoot, 'run-exists');
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'keep.txt'), 'do not delete', 'utf8');

    await expect(
      svc(fakeHttp({ data: payload() })).scrapeAndPersist('https://example.com', dir, {
        apiKey: 'k',
      }),
    ).rejects.toBeInstanceOf(ContextDevConfigError);

    // the pre-existing file is untouched
    expect(await fs.readFile(path.join(dir, 'keep.txt'), 'utf8')).toBe('do not delete');
  });

  it('rejects a malformed screenshot data URI instead of writing garbage', async () => {
    const dir = path.join(tmpRoot, 'run-badpng');
    const { persisted } = await svc(
      fakeHttp({ data: payload({ screenshot: ok('data:image/png;base64,AAAA') }) }),
    ).scrapeAndPersist('https://example.com', dir, { apiKey: 'k' });

    await expect(fs.access(path.join(dir, 'screenshot.png'))).rejects.toThrow();
    expect(persisted.warnings.some((w) => w.format === 'screenshot')).toBe(true);
  });

  it('downloads remote images and records the file in the manifest', async () => {
    const dir = path.join(tmpRoot, 'run-imgs');
    const { persisted } = await svc(fakeHttp({ data: payload() })).scrapeAndPersist(
      'https://example.com',
      dir,
      { apiKey: 'k' },
    );
    expect(persisted.files.some((f) => f.startsWith('images/'))).toBe(true);
  });

  it('warns instead of failing when one image cannot be downloaded', async () => {
    const http = fakeHttp({ data: payload() });
    http.get = async () => {
      throw new Error('network down');
    };
    const dir = path.join(tmpRoot, 'run-imgfail');
    const { persisted } = await svc(http).scrapeAndPersist('https://example.com', dir, {
      apiKey: 'k',
    });
    expect(persisted.warnings.some((w) => w.format === 'images')).toBe(true);
    // the rest of the capture still landed
    await expect(fs.access(path.join(dir, 'page.md'))).resolves.toBeUndefined();
  });
});

describe('live API', () => {
  // Never runs by default. Requires both a configured key and an explicit opt-in.
  const live = process.env.CONTEXT_DEV_API_KEY && process.env.LIVE_CONTEXTDEV === '1';
  (live ? it : it.skip)('scrapes the reference site for real', async () => {
    const r = await svc().scrape('https://invigorated-status-218135.framer.app/');
    expect(r.markdown).toBeTruthy();
    expect(r.requestId).toBeTruthy();
  }, 120_000);
});
