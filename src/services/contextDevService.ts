/**
 * Context.dev scraping service — BUILD-TIME REFERENCE ANALYSIS ONLY.
 *
 * WHY THIS EXISTS
 * The WeatherIQ landing page is being rebuilt to match a Framer reference
 * site. Reading that reference through a browser gives rendered geometry, but
 * not the page's own HTML, its images, or a clean text extraction. Context.dev
 * returns all four in one call.
 *
 * SCOPE — read before extending this file.
 * This is NOT a user-facing feature. There is no route, no controller and no
 * middleware that reaches it, deliberately: scraping other people's pages on a
 * user's behalf is a different product decision with different legal exposure.
 * Nothing here may be wired to an endpoint without that decision being made
 * explicitly.
 *
 * CONTRACT (verified against the published OpenAPI spec, not from memory —
 * https://docs.context.dev/api-reference/web-scraping/scrape.md):
 *
 *   - The request flag is `formats.parse`; the RESPONSE field is `parsed`.
 *     They do not share a name. Nothing here requests `parse`, but the
 *     asymmetry is a trap for whoever adds it.
 *   - `screenshot.data` is a base64 DATA URI, not a URL. So is `images[].url`
 *     when the image is inline. Both are decoded to bytes below; treating
 *     either as a URL writes a text file full of base64 and looks like it
 *     worked.
 *   - Every format is `{requested, success, data, error_code?, message?}`.
 *     `success: null` means "not requested" and is NOT a failure. The three
 *     states are distinguished, because collapsing them loses the difference
 *     between "we did not ask" and "it broke".
 *   - `isPartial: true` is present only on partial success, and is absent
 *     otherwise — never `false`. It is read as `=== true`.
 */
import axios, { AxiosInstance } from 'axios';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Documented default: 3 days. A re-run inside this window is served from
 *  Context.dev's cache and does not bill credits. */
export const DEFAULT_MAX_AGE_MS = 259_200_000;
export const DEFAULT_TIMEOUT_MS = 120_000;

const API_URL = 'https://api.context.dev/v1/web/scrape';

/* ---------------------------------------------------------------- types */

/** One requested output. `success: null` means it was not requested. */
export interface FormatResult<T = unknown> {
  requested: boolean;
  success: boolean | null;
  data: T | null;
  error_code?: string;
  message?: string;
}

export interface ScrapeImage {
  url: string;
  alt: string | null;
  width?: number;
  height?: number;
  classification?: string;
  fileUrl?: string;
}

export interface ScrapeResponse {
  url: string;
  html: FormatResult<string>;
  markdown: FormatResult<string>;
  screenshot: FormatResult<string>;
  images: FormatResult<ScrapeImage[]>;
  isPartial?: true;
  metadata?: { title?: string; [k: string]: unknown };
  cache_metadata?: { status?: string; age_ms?: number };
  key_metadata?: { credits_consumed?: number; credits_remaining?: number };
  request_id?: string;
}

/** A problem that did not stop the scrape. Kept, never swallowed. */
export interface ScrapeWarning {
  format: string;
  errorCode?: string;
  message: string;
}

export interface ScrapeResult {
  url: string;
  requestId?: string;
  creditsConsumed?: number;
  creditsRemaining?: number;
  cacheStatus?: string;
  cacheAgeMs?: number;
  title?: string;
  /** Absent when the whole response was a failure and nothing was usable. */
  isPartial: boolean;
  warnings: ScrapeWarning[];
  html: string | null;
  markdown: string | null;
  /** Raw data URI, decoded at persist time. */
  screenshotDataUri: string | null;
  images: ScrapeImage[];
}

export interface ScrapeOptions {
  /** Max age of a cached result. 0 always fetches fresh. */
  maxAgeMs?: number;
  timeoutMs?: number;
  /** Injected for tests. */
  http?: AxiosInstance;
  apiKey?: string;
}

export interface PersistResult {
  directory: string;
  files: string[];
  warnings: ScrapeWarning[];
}

/** Thrown when the service is used without a configured key. Distinct from a
 *  request error: nothing was sent. */
export class ContextDevConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextDevConfigError';
  }
}

/** Thrown when the API refused or failed the request. */
export class ContextDevRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ContextDevRequestError';
  }
}

/* ---------------------------------------------------------------- service */

export class ContextDevService {
  private readonly http: AxiosInstance;

  constructor(http?: AxiosInstance) {
    this.http =
      http ??
      axios.create({
        timeout: DEFAULT_TIMEOUT_MS,
        // The key is attached per request so a key added after construction is
        // picked up, and so the value never lives on a shared instance.
      });
  }

  /**
   * True when a key is present. Never logs the value.
   *
   * `apiKey` is optional but NOT defaulted to the environment on purpose:
   * a default parameter would make `isConfigured(undefined)` mean "use the
   * ambient key", so a caller asking about a genuinely absent key would get
   * `true` and the function could not be tested honestly. Pass nothing to ask
   * about the environment.
   */
  isConfigured(apiKey?: string): boolean {
    const key = apiKey === undefined ? process.env.CONTEXT_DEV_API_KEY : apiKey;
    return typeof key === 'string' && key.trim().length > 0;
  }

  /**
   * Scrape one URL. Requests HTML, Markdown, a screenshot and images — the
   * four outputs this project needs — and nothing else.
   *
   * Partial results are RETURNED, not thrown: a page whose screenshot failed
   * still has useful Markdown, and discarding it would force a re-bill.
   */
  async scrape(url: string, opts: ScrapeOptions = {}): Promise<ScrapeResult> {
    if (!/^https?:\/\//i.test(url)) {
      throw new ContextDevConfigError(
        `scrape() needs a public http(s) URL, received: ${url}`,
      );
    }

    const apiKey = opts.apiKey ?? process.env.CONTEXT_DEV_API_KEY;
    if (!this.isConfigured(apiKey)) {
      throw new ContextDevConfigError(
        'CONTEXT_DEV_API_KEY is not set. Add it to weather-IQ-backend/.env ' +
          'before scraping. No request was sent.',
      );
    }

    const body = {
      url,
      formats: { html: true, markdown: true, screenshot: true, images: true },
      maxAgeMs: opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS,
    };

    let payload: ScrapeResponse;
    try {
      const res = await this.http.post<ScrapeResponse>(API_URL, body, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      payload = res.data;
    } catch (error) {
      throw this.toRequestError(error);
    }

    return this.normalize(payload);
  }

  /**
   * Turn a raw response into a result that separates "failed" from "not
   * requested" and collects every failure as a warning.
   */
  private normalize(payload: ScrapeResponse): ScrapeResult {
    const warnings: ScrapeWarning[] = [];
    const rawUrl = payload?.url ?? '';

    if (!payload || typeof payload !== 'object') {
      throw new ContextDevRequestError(
        'Context.dev returned a response that was not an object.',
      );
    }

    const read = <T>(name: keyof ScrapeResponse): FormatResult<T> | null => {
      const entry = payload[name] as unknown as FormatResult<T> | undefined;
      if (!entry || typeof entry !== 'object') return null;
      // Not requested is not a failure, and carries no data.
      if (entry.requested !== true) return null;
      if (entry.success === false) {
        warnings.push({
          format: name as string,
          errorCode: entry.error_code,
          message:
            entry.message ??
            `${String(name)} failed with no message from the API.`,
        });
        return null;
      }
      if (entry.success !== true) return null;
      if (entry.data === null || entry.data === undefined) {
        // success:true with no data would otherwise be written as an empty
        // file that looks like a real capture.
        warnings.push({
          format: name as string,
          message: `${String(name)} reported success but returned no data.`,
        });
        return null;
      }
      return entry;
    };

    const html = read<string>('html');
    const markdown = read<string>('markdown');
    const screenshot = read<string>('screenshot');
    const images = read<ScrapeImage[]>('images');

    return {
      url: rawUrl,
      requestId: payload.request_id,
      creditsConsumed: payload.key_metadata?.credits_consumed,
      creditsRemaining: payload.key_metadata?.credits_remaining,
      cacheStatus: payload.cache_metadata?.status,
      cacheAgeMs: payload.cache_metadata?.age_ms,
      title: payload.metadata?.title,
      // Absent means complete; the API only ever writes `true`.
      isPartial: payload.isPartial === true,
      warnings,
      html: html?.data ?? null,
      markdown: markdown?.data ?? null,
      screenshotDataUri: screenshot?.data ?? null,
      images: images?.data ?? [],
    };
  }

  private toRequestError(error: unknown): ContextDevRequestError {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      const data = error.response?.data as
        | { error?: { code?: string; message?: string }; message?: string }
        | undefined;
      const code = data?.error?.code;
      const detail =
        data?.error?.message ??
        data?.message ??
        error.message;
      return new ContextDevRequestError(
        `Context.dev request failed${status ? ` (HTTP ${status})` : ''}: ${detail}`,
        status,
        code,
      );
    }
    return new ContextDevRequestError(
      `Context.dev request failed: ${(error as Error)?.message ?? String(error)}`,
    );
  }

  /**
   * Write a scrape to disk. Nothing is overwritten: a directory that already
   * exists is an error, so a re-run cannot silently destroy a prior capture.
   */
  async persist(result: ScrapeResult, outDir: string): Promise<PersistResult> {
    const files: string[] = [];
    const warnings: ScrapeWarning[] = [...result.warnings];

    // Create parents as needed, but never adopt an existing leaf: a re-run
    // must not silently destroy a prior capture.
    const existed = await fs
      .access(outDir)
      .then(() => true)
      .catch(() => false);
    if (existed) {
      throw new ContextDevConfigError(
        `Output directory already exists, refusing to overwrite: ${outDir}`,
      );
    }
    await fs.mkdir(outDir, { recursive: true });

    if (result.html !== null) {
      await fs.writeFile(path.join(outDir, 'page.html'), result.html, 'utf8');
      files.push('page.html');
    }
    if (result.markdown !== null) {
      await fs.writeFile(path.join(outDir, 'page.md'), result.markdown, 'utf8');
      files.push('page.md');
    }

    if (result.screenshotDataUri) {
      const decoded = this.decodeDataUri(result.screenshotDataUri);
      if (decoded) {
        const name = `screenshot.${decoded.ext}`;
        await fs.writeFile(path.join(outDir, name), decoded.bytes);
        files.push(name);
      } else {
        warnings.push({
          format: 'screenshot',
          message:
            'Screenshot data was not a recognisable image data URI; nothing written.',
        });
      }
    }

    if (result.images.length > 0) {
      const imgDir = path.join(outDir, 'images');
      await fs.mkdir(imgDir, { recursive: true });
      let n = 0;
      for (const img of result.images) {
        const inline = img.url.startsWith('data:');
        const remote = img.fileUrl ?? (inline ? null : img.url);
        const label = `img-${String(++n).padStart(2, '0')}`;

        if (inline) {
          const decoded = this.decodeDataUri(img.url);
          if (decoded) {
            await fs.writeFile(path.join(imgDir, `${label}.${decoded.ext}`), decoded.bytes);
            files.push(`images/${label}.${decoded.ext}`);
          }
          continue;
        }
        if (remote) {
          try {
            const res = await this.http.get<ArrayBuffer>(remote, {
              responseType: 'arraybuffer',
              timeout: DEFAULT_TIMEOUT_MS,
            });
            const ext = this.extensionFor(remote, res.headers?.['content-type']);
            await fs.writeFile(path.join(imgDir, `${label}.${ext}`), Buffer.from(res.data));
            files.push(`images/${label}.${ext}`);
          } catch (e) {
            warnings.push({
              format: 'images',
              message: `Could not download ${remote}: ${(e as Error).message}`,
            });
          }
        }
      }
    }

    const manifest = {
      url: result.url,
      scrapedAt: new Date().toISOString(),
      requestId: result.requestId ?? null,
      creditsConsumed: result.creditsConsumed ?? null,
      creditsRemaining: result.creditsRemaining ?? null,
      cacheStatus: result.cacheStatus ?? null,
      cacheAgeMs: result.cacheAgeMs ?? null,
      title: result.title ?? null,
      isPartial: result.isPartial,
      formats: {
        html: result.html !== null,
        markdown: result.markdown !== null,
        screenshot: result.screenshotDataUri !== null,
        images: result.images.length,
      },
      warnings,
      files,
    };
    await fs.writeFile(
      path.join(outDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
    files.push('manifest.json');

    return { directory: outDir, files, warnings };
  }

  /** Scrape and persist in one call. */
  async scrapeAndPersist(
    url: string,
    outDir: string,
    opts: ScrapeOptions = {},
  ): Promise<{ result: ScrapeResult; persisted: PersistResult }> {
    const result = await this.scrape(url, opts);
    const persisted = await this.persist(result, outDir);
    return { result, persisted };
  }

  /* ------------------------------------------------------------ helpers */

  /** Decode a `data:image/<type>;base64,<payload>` URI to bytes. */
  private decodeDataUri(uri: string): { bytes: Buffer; ext: string } | null {
    const m = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
    if (!m) return null;
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const bytes = Buffer.from(m[2], 'base64');
    // A truncated payload decodes to something short but "valid"; verify the
    // magic number so a broken capture cannot pass as an image.
    if (!this.looksLikeImage(bytes, ext)) return null;
    return { bytes, ext };
  }

  private looksLikeImage(b: Buffer, ext: string): boolean {
    if (b.length < 12) return false;
    if (ext === 'png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (ext === 'jpg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    if (ext === 'gif') return b.subarray(0, 3).toString('ascii') === 'GIF';
    if (ext === 'webp') return b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP';
    return false;
  }

  private extensionFor(url: string, contentType?: string): string {
    const ct = (contentType ?? '').toLowerCase();
    if (ct.includes('png')) return 'png';
    if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
    if (ct.includes('webp')) return 'webp';
    if (ct.includes('gif')) return 'gif';
    if (ct.includes('svg')) return 'svg';
    const ext = path.extname(new URL(url).pathname).replace('.', '').toLowerCase();
    return /^(png|jpe?g|webp|gif|svg)$/.test(ext) ? (ext === 'jpeg' ? 'jpg' : ext) : 'bin';
  }
}

export const contextDevService = new ContextDevService();
export default contextDevService;
