import type { Config } from '@kinoshelf/core';
import { oidcSecrets } from './oidc-config.js';

/**
 * Every value the settings and the environment hold that must never be written out (a log line, the
 * output of a command): the API keys, the webhook addresses and headers, the OIDC client secret.
 * Read each time it is needed, since the settings change while the server runs.
 */
export function secretsOf(
  config: Config,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  return [
    env.TMDB_API_KEY ?? '',
    env.KINOSHELF_API_KEY ?? '',
    config.apiKey?.tmdb ?? '',
    config.apiKey?.plex ?? '',
    config.apiKey?.jellyfin ?? '',
    ...oidcSecrets(config, env),
    ...(config.notify?.webhooks ?? []).flatMap((hook) => [
      hook.url,
      ...Object.values(hook.headers ?? {}),
    ]),
  ];
}
