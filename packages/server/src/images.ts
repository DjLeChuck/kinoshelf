import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { readBounded } from '@kinoshelf/core';
import { ApiError } from './api-error.js';
import { errorSchema } from './schemas.js';

const TMDB_IMAGES = 'https://image.tmdb.org/t/p';

/**
 * The widths the UI asks for (w780 for the backdrop behind a work's page); anything else would let
 * a client fill the disk with variants. TMDB serves each kind its own: `w300` and `w500` are the
 * ones a logo has (a logo has no `w342` nor `w780`), `w300` also fits a backdrop's grid.
 */
const IMAGE_SIZES = ['w92', 'w154', 'w300', 'w342', 'w500', 'w780'] as const;

/** TMDB's file names are a hash and an extension. Nothing else may reach the path or the URL. */
const FILE = /^[A-Za-z0-9]{1,64}\.(jpg|png)$/;

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 10_000;

const TYPES = { jpg: 'image/jpeg', png: 'image/png' } as const;

export interface ImageOptions {
  /** Where fetched images are kept; disposable, like the TMDB cache. */
  readonly cacheDir: string;
  /** Replaces the network, for tests. */
  readonly fetch?: typeof fetch;
  /** Where posters are fetched from, without a trailing slash; TMDB's own by default. */
  readonly baseUrl?: string;
}

/**
 * Serves TMDB posters through the server, so the browser never contacts TMDB (its address and
 * what it browses stay private) and an image is downloaded once.
 */
export function registerImageRoutes(api: FastifyInstance, options: ImageOptions): void {
  const get = options.fetch ?? fetch;

  const download = async (size: string, file: string): Promise<Uint8Array> => {
    let response: Response;
    try {
      response = await get(`${options.baseUrl ?? TMDB_IMAGES}/${size}/${file}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // TMDB's image host answers in place; a redirection is not one of its answers.
        redirect: 'error',
      });
    } catch {
      throw new ApiError(502, 'image.unavailable');
    }
    if (response.status === 404) {
      throw new ApiError(404, 'image.not-found');
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new ApiError(502, 'image.unavailable');
    }
    let bytes: Uint8Array;
    try {
      bytes = await readBounded(response, MAX_BYTES);
    } catch {
      throw new ApiError(502, 'image.unavailable');
    }
    if (bytes.length === 0) {
      throw new ApiError(502, 'image.unavailable');
    }
    return bytes;
  };

  // One download per image at a time: two pages asking for the same poster share it, rather than
  // race to the same file.
  const inFlight = new Map<string, Promise<Uint8Array>>();
  const fetchOnce = (path: string, size: string, file: string): Promise<Uint8Array> => {
    const running = inFlight.get(path);
    if (running) {
      return running;
    }
    const fetching = (async () => {
      const bytes = await download(size, file);
      // Written under a temporary name: a reader never sees half an image.
      const partial = `${path}.${randomUUID()}.tmp`;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(partial, bytes);
      await rename(partial, path);
      return bytes;
    })().finally(() => inFlight.delete(path));
    inFlight.set(path, fetching);
    return fetching;
  };

  api.get<{ Params: { size: (typeof IMAGE_SIZES)[number]; file: string } }>(
    '/api/images/:size/:file',
    {
      schema: {
        summary: 'A TMDB poster, fetched once and kept',
        description:
          '`file` is a candidate’s `posterPath` without its leading slash. The browser never ' +
          'contacts TMDB.',
        params: {
          type: 'object',
          required: ['size', 'file'],
          properties: {
            size: { type: 'string', enum: IMAGE_SIZES },
            file: { type: 'string' },
          },
        },
        response: { 200: { type: 'string', format: 'binary' }, 404: errorSchema, 502: errorSchema },
      },
    },
    async (request, reply) => {
      const { size, file } = request.params;
      const extension = /\.(jpg|png)$/.exec(file)?.[1] as keyof typeof TYPES | undefined;
      if (!FILE.test(file) || !extension) {
        throw new ApiError(404, 'image.not-found');
      }
      const path = join(options.cacheDir, size, file);
      const bytes =
        (await readFile(path).catch(() => undefined)) ?? (await fetchOnce(path, size, file));
      return reply
        .header('content-type', TYPES[extension])
        .header('cache-control', 'private, max-age=604800, immutable')
        .header('x-content-type-options', 'nosniff')
        .send(bytes);
    },
  );
}
