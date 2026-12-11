import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from 'jose';
import * as client from 'openid-client';
import { ApiError } from './api-error.js';
import { isIP } from 'node:net';
import { isLocalAddress } from './custom-image.js';
import { allowedHosts, isLocalHost } from './local-host.js';
import type { Identity } from './identities.js';
import type { OidcConfig } from './oidc-config.js';

type Env = Readonly<Record<string, string | undefined>>;

/** What the provider is given a quarter of a minute of, and no more: a NAS clock drifts. */
const CLOCK_TOLERANCE_SECONDS = 30;
/** Every request to the provider is cut off after this: a hung one would hold the sign-in. */
const REQUEST_TIMEOUT_MS = 10_000;
/** A sign-in the user left half-way is forgotten after this. */
export const TRANSACTION_TTL_MS = 10 * 60_000;
export const MAX_TRANSACTIONS = 100;
/** What one address may have in flight: a person signs in once, a script floods. */
export const MAX_TRANSACTIONS_PER_ADDRESS = 5;
/** A provider that could not be reached is not asked again for this long (each ask costs up to 10 s). */
export const DISCOVERY_RETRY_MS = 5_000;

export type OidcPurpose = 'signin' | 'link';

/** What a sign-in in progress remembers between `start` and `callback`, server side only. */
export interface OidcTransaction {
  state: string;
  nonce: string;
  verifier: string;
  purpose: OidcPurpose;
  /** `link` only: whose session asked, read at `start` (the callback carries no session cookie). */
  accountId?: number;
  /** `link` only: the hash of that session, spared when the link changes who the provider's sessions vouch for. */
  sessionHash?: string;
  /** A path of this server, already checked. */
  returnTo: string;
  /** Frozen at `start`, and reused as is when the code is exchanged: the provider compares them. */
  redirectUri: string;
  /** The random value of the `kinoshelf_oidc` cookie, which ties the callback to this browser. */
  binding: string;
  /** Who started it (`addressKey`), so a flood from one address cannot push out the others'. */
  address?: string;
  expiresAt: number;
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * The transactions in flight, in memory: a restart loses them and the user starts again. A `state`
 * works once, and only for the browser that holds its cookie.
 */
export class OidcTransactions {
  private readonly pending = new Map<string, OidcTransaction>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.pending.size;
  }

  add(transaction: OidcTransaction): void {
    const now = this.now();
    for (const [state, other] of this.pending) {
      if (other.expiresAt <= now) {
        this.pending.delete(state);
      }
    }
    const address = transaction.address ?? '';
    // An address holding its share loses its own oldest, whatever the room left.
    while (this.countOf(address) >= MAX_TRANSACTIONS_PER_ADDRESS) {
      this.dropOldest(address);
    }
    // Full: the address holding most gives one up (the oldest of it), so a flood pays for itself
    // and a lone sign-in stays. A map keeps its insertion order.
    while (this.pending.size >= MAX_TRANSACTIONS) {
      this.dropOldest(this.busiestAddress());
    }
    this.pending.set(transaction.state, transaction);
  }

  private countOf(address: string): number {
    let count = 0;
    for (const other of this.pending.values()) {
      if ((other.address ?? '') === address) {
        count += 1;
      }
    }
    return count;
  }

  private busiestAddress(): string {
    const counts = new Map<string, number>();
    let busiest = '';
    let most = 0;
    for (const other of this.pending.values()) {
      const address = other.address ?? '';
      const count = (counts.get(address) ?? 0) + 1;
      counts.set(address, count);
      if (count > most) {
        most = count;
        busiest = address;
      }
    }
    return busiest;
  }

  private dropOldest(address: string): void {
    for (const [state, other] of this.pending) {
      if ((other.address ?? '') === address) {
        this.pending.delete(state);
        return;
      }
    }
  }

  /** Consumes the transaction, whatever follows: a `state` is never tried twice. */
  take(state: string | null, binding: string | undefined): OidcTransaction | undefined {
    if (state === null) {
      return undefined;
    }
    const transaction = this.pending.get(state);
    this.pending.delete(state);
    if (
      transaction === undefined ||
      transaction.expiresAt <= this.now() ||
      binding === undefined ||
      !timingSafeEqual(digest(binding), digest(transaction.binding))
    ) {
      return undefined;
    }
    return transaction;
  }
}

/** A refusal with its stable code: `auth.oidc-*`, translated by the web. */
export class OidcError extends ApiError {
  constructor(
    code: ConstructorParameters<typeof ApiError>[1],
    params?: Readonly<Record<string, string | number>>,
    /** What went wrong in detail, for the log: never shown, never a token. */
    readonly detail?: string,
  ) {
    super(code === 'auth.oidc-not-configured' ? 409 : 502, code, params);
    this.name = 'OidcError';
  }
}

export interface OidcClientOptions {
  /** Read at each use: the settings change without a restart. */
  config: () => OidcConfig | null;
  env: Env;
  /** Tests point the client at a fake provider. */
  fetch?: typeof fetch;
  /** Tests move the clock. */
  now?: () => number;
  transactions?: OidcTransactions;
}

export interface OidcCheck {
  issuer: string;
  /** The ways the provider says its token endpoint can be asked. */
  methods: string[];
}

/**
 * Whether a plain-HTTP issuer is on the machine or its network. A name is local by `isLocalHost`;
 * an IP address must be a private or loopback one, since a public IP in `http` would carry the
 * sign-in in clear across the internet. A host the owner listed (`KINOSHELF_ALLOWED_HOSTS`) is theirs
 * to vouch for, IP included.
 */
function isLocalIssuer(issuer: URL, allowed: readonly string[]): boolean {
  const host = issuer.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (allowed.includes(host)) {
    return true;
  }
  return isIP(host) === 0 ? isLocalHost(issuer.host, allowed) : isLocalAddress(host);
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

interface DiscoveryEntry {
  key: string;
  configuration: Promise<client.Configuration>;
  failedAt?: number;
}

/** The only code that talks to `openid-client`. */
export class OidcClient {
  readonly transactions: OidcTransactions;
  private cache:
    { key: string; configuration: Promise<client.Configuration>; failedAt?: number } | undefined;

  constructor(private readonly options: OidcClientOptions) {
    this.transactions = options.transactions ?? new OidcTransactions();
  }

  /** Forgets the discovery: the settings changed, or the provider could not be reached. */
  invalidate(): void {
    this.cache = undefined;
  }

  private current(): OidcConfig {
    const config = this.options.config();
    if (config === null) {
      throw new OidcError('auth.oidc-not-configured');
    }
    return config;
  }

  private discover(config: OidcConfig): Promise<client.Configuration> {
    const key = JSON.stringify([config.issuer, config.clientId, config.clientSecret]);
    const cached = this.cache;
    // A failure is kept a few seconds as well: the sign-in route is public, and each new try at a
    // provider that does not answer would hold a request for 10 s.
    if (
      cached?.key === key &&
      (cached.failedAt === undefined ||
        (this.options.now ?? Date.now)() - cached.failedAt < DISCOVERY_RETRY_MS)
    ) {
      return cached.configuration;
    }
    const entry: DiscoveryEntry = {
      key,
      configuration: this.discovery(config).catch((error: unknown) => {
        entry.failedAt = (this.options.now ?? Date.now)();
        throw error;
      }),
    };
    this.cache = entry;
    return entry.configuration;
  }

  private async discovery(config: OidcConfig): Promise<client.Configuration> {
    const issuer = new URL(config.issuer);
    const insecure = issuer.protocol === 'http:';
    // A provider over plain HTTP is for a test on the same machine or network, never the internet.
    if (insecure && !isLocalIssuer(issuer, allowedHosts(this.options.env))) {
      throw new OidcError('auth.oidc-insecure-issuer', { host: issuer.host });
    }
    const customFetch: client.CustomFetch = (url, init) =>
      (this.options.fetch ?? fetch)(url, {
        ...(init as RequestInit),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    const metadata: Partial<client.ClientMetadata> = {
      [client.clockTolerance]: CLOCK_TOLERANCE_SECONDS,
    };
    const tune = (configuration: client.Configuration): client.Configuration => {
      configuration[client.customFetch] = customFetch;
      if (insecure) {
        // Deliberate, and only for an issuer `isLocalHost` accepted above.
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        client.allowInsecureRequests(configuration);
      }
      return configuration;
    };

    let configuration: client.Configuration;
    try {
      configuration = await client.discovery(
        issuer,
        config.clientId,
        metadata,
        client.ClientSecretBasic(config.clientSecret),
        {
          [client.customFetch]: customFetch,
          // eslint-disable-next-line @typescript-eslint/no-deprecated
          ...(insecure ? { execute: [client.allowInsecureRequests] } : {}),
        },
      );
    } catch (error) {
      throw new OidcError('auth.oidc-unreachable', { detail: messageOf(error).slice(0, 200) });
    }
    // Basic is the default of the specification; post only when it is all the provider offers.
    const offered = configuration.serverMetadata().token_endpoint_auth_methods_supported;
    if (
      offered !== undefined &&
      !offered.includes('client_secret_basic') &&
      offered.includes('client_secret_post')
    ) {
      configuration = new client.Configuration(
        configuration.serverMetadata(),
        config.clientId,
        metadata,
        client.ClientSecretPost(config.clientSecret),
      );
    }
    return tune(configuration);
  }

  /**
   * `openid-client` leaves the signature of an ID token received from the token endpoint unchecked
   * (the specification lets TLS stand in), and a provider on a local network may speak plain HTTP:
   * it is checked here against the published keys. A token signed with the client secret (`HS*`) is
   * refused: the provider must be given a signing key.
   */
  private async verifySignature(
    configuration: client.Configuration,
    idToken: string,
  ): Promise<void> {
    const { alg } = decodeProtectedHeader(idToken);
    if (alg === undefined || alg === 'none') {
      throw new Error('the ID token is not signed');
    }
    const options = { algorithms: [alg], clockTolerance: CLOCK_TOLERANCE_SECONDS };
    if (alg.startsWith('HS')) {
      throw new Error('the ID token is signed with the client secret, not a key');
    }
    const { jwks_uri: jwksUri } = configuration.serverMetadata();
    if (jwksUri === undefined) {
      throw new Error('the provider publishes no keys');
    }
    const response = await (this.options.fetch ?? fetch)(jwksUri, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`the keys answered ${String(response.status)}`);
    }
    await jwtVerify(idToken, createLocalJWKSet((await response.json()) as JSONWebKeySet), options);
  }

  /** The provider's discovery document and keys, read from the settings in force. */
  async check(): Promise<OidcCheck> {
    const config = this.current();
    const configuration = await this.discover(config);
    const metadata = configuration.serverMetadata();
    try {
      // The keys are what a sign-in verifies against: a dead `jwks_uri` is worth knowing now.
      if (metadata.jwks_uri !== undefined) {
        const response = await (this.options.fetch ?? fetch)(metadata.jwks_uri, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const body = (await response.json()) as { keys?: unknown };
        if (!response.ok || !Array.isArray(body.keys)) {
          throw new Error(`the keys answered ${response.status}`);
        }
      }
    } catch (error) {
      this.invalidate();
      throw new OidcError('auth.oidc-unreachable', { detail: messageOf(error).slice(0, 200) });
    }
    return {
      issuer: metadata.issuer,
      methods: metadata.token_endpoint_auth_methods_supported ?? ['client_secret_basic'],
    };
  }

  /** Starts a sign-in or a link: the address to send the browser to, and the cookie's value. */
  async begin(input: {
    purpose: OidcPurpose;
    accountId?: number;
    sessionHash?: string;
    returnTo: string;
    redirectUri: string;
    address?: string;
  }): Promise<{ url: URL; binding: string }> {
    const config = this.current();
    const configuration = await this.discover(config);
    const verifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const binding = randomBytes(32).toString('base64url');
    let url: URL;
    try {
      url = client.buildAuthorizationUrl(configuration, {
        redirect_uri: input.redirectUri,
        scope: config.scopes.join(' '),
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
    } catch (error) {
      throw new OidcError('auth.oidc-failed', undefined, messageOf(error));
    }
    this.transactions.add({
      state,
      nonce,
      verifier,
      purpose: input.purpose,
      ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
      ...(input.sessionHash === undefined ? {} : { sessionHash: input.sessionHash }),
      returnTo: input.returnTo,
      redirectUri: input.redirectUri,
      binding,
      ...(input.address === undefined ? {} : { address: input.address }),
      expiresAt: Date.now() + TRANSACTION_TTL_MS,
    });
    return { url, binding };
  }

  /**
   * Exchanges the code of the callback and reads who signed in. `search` is the callback's query
   * string, which holds the `code`: it goes nowhere but into the library.
   */
  async complete(transaction: OidcTransaction, search: string): Promise<Identity> {
    const config = this.current();
    const configuration = await this.discover(config);
    // The provider compares the address the code is traded at with the one it was asked for.
    const callback = new URL(transaction.redirectUri);
    callback.search = search;
    if (callback.searchParams.has('error')) {
      throw new OidcError('auth.oidc-provider-error', {
        error: (callback.searchParams.get('error') ?? '').slice(0, 100),
      });
    }

    let claims: Record<string, unknown>;
    let idTokenSubject: string;
    try {
      const tokens = await client.authorizationCodeGrant(configuration, callback, {
        pkceCodeVerifier: transaction.verifier,
        expectedState: transaction.state,
        expectedNonce: transaction.nonce,
        idTokenExpected: true,
      });
      const idToken = tokens.claims();
      if (idToken === undefined || tokens.id_token === undefined) {
        throw new Error('no ID token in the answer');
      }
      await this.verifySignature(configuration, tokens.id_token);
      claims = { ...idToken };
      if (typeof idToken.sub !== 'string' || idToken.sub === '') {
        throw new Error('no subject in the ID token');
      }
      idTokenSubject = idToken.sub;
      let fromUserInfo: Record<string, unknown> = {};
      if (configuration.serverMetadata().userinfo_endpoint !== undefined) {
        try {
          fromUserInfo = {
            ...(await client.fetchUserInfo(configuration, tokens.access_token, idToken.sub)),
          };
        } catch (error) {
          // The ID token may already say all there is to say: only a missing claim makes it fatal.
          if (typeof idToken[config.usernameClaim] !== 'string') {
            throw error;
          }
        }
      }
      // The ID token is the signed proof; the user-info answer only fills in what it leaves out.
      claims = { ...fromUserInfo, ...claims };
    } catch (error) {
      if (error instanceof client.AuthorizationResponseError) {
        throw new OidcError('auth.oidc-provider-error', { error: error.error.slice(0, 100) });
      }
      // The cause is for the log: a clock out of step looks like an expired token here.
      throw new OidcError('auth.oidc-failed', undefined, messageOf(error));
    }

    const value = claims[config.usernameClaim];
    if (typeof value !== 'string' || value === '') {
      throw new OidcError('auth.oidc-claim-missing', { claim: config.usernameClaim });
    }
    // The ID token is signed and checked, its `sub` is the provider's own name for the user: the user-info
    // answer is only asked for the same one (`fetchUserInfo` refuses another).
    const subject = idTokenSubject;
    return {
      // The issuer as configured, not the one the metadata announces: the list of links, the sign-in button
      // and `dropStaleIdentities` all compare with the configured one, and a provider may announce it with a
      // different spelling (a trailing slash), which left a link made and never seen.
      issuer: config.issuer,
      claim: config.usernameClaim,
      value,
      subject,
    };
  }
}
