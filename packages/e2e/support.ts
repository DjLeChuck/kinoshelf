import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Everything the stack writes lives here; `stack.mjs` empties it at each start. */
export const DIR = process.env.E2E_DIR ?? join(tmpdir(), 'kinoshelf-e2e');
export const PORT = 8587;
export const TMDB_PORT = 8588;
export const PLEX_PORT = 8589;
export const OIDC_PORT = 8590;
export const BASE_URL = `http://127.0.0.1:${PORT}`;
/** The fake identity provider: a local `http` issuer, which the server accepts. */
export const OIDC_URL = `http://127.0.0.1:${OIDC_PORT}`;
/** What a test types in the settings for it, and what the fake checks. */
export const OIDC_CLIENT_ID = 'e2e-client';
export const OIDC_CLIENT_SECRET = 'e2e-client-secret';
/** At least 32 characters, as the server demands. */
export const API_KEY = 'e2e-api-key-0123456789-0123456789';
/** What a request to the API sends to be let in. */
export const AUTH_HEADERS = { authorization: `Bearer ${API_KEY}` };

export const incoming = (...parts: string[]): string => join(DIR, 'incoming', ...parts);
export const library = (...parts: string[]): string => join(DIR, 'library', ...parts);
