# Single sign-on (OIDC)

Kinoshelf can sign you in to the web UI through an identity provider that speaks OpenID Connect (Pocket ID,
Tinyauth, Authelia, Authentik…), so you do not type the API key each time.

- **The API key stays.** It still signs in on the page, and scripts keep using it as a bearer token. Replacing
  the key signs everyone out, sessions opened through the provider included.
- **Only the identity you link can open a session.** Kinoshelf has one owner. In the Settings you link your account
  at the provider to Kinoshelf once, with the key already in hand; after that, the sign-in page offers a button.
  Someone else with an account at the same provider is refused, whatever the provider lets them into.
- **Kinoshelf is a confidential client**: it holds a client secret and uses PKCE. A public client (no secret) is
  not supported.

## Set it up

1. At the provider, create a client for Kinoshelf and register the **redirect URI** the Settings show
   (**Settings › Single sign-on (OIDC)**): `https://kinoshelf.example.com/api/auth/oidc/callback`. It has to
   match exactly. Note the client ID and the client secret.
2. In the Settings, tick **Enable single sign-on**, fill in the issuer URL, the client ID and the secret, and save.
   **Test the configuration** reads the provider's discovery document and keys.
3. **Link my account**: the provider asks you to approve, then sends you back to the Settings, which now say who
   you are linked to.
4. Sign out: the sign-in page now has a **Sign in with …** button above the key field.

**Unlink** removes the link; the button then disappears from the sign-in page. Changing the issuer or the claim
below unlinks too, since the old link could not sign anyone in any more. Linking another account, or the same
name under another `sub`, ends the sessions the previous one had opened; linking the same one again changes nothing.

### Options

| Setting         | Default                | Purpose                                                                                            |
| --------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| `issuer`        | —                      | the provider's address, as in its discovery document (`https://id.example.com`)                    |
| `clientId`      | —                      | the client ID given by the provider                                                                |
| `clientSecret`  | —                      | the client secret; never shown again, left empty in the form it keeps the saved one                |
| `scopes`        | `openid profile email` | what is asked of the provider; `openid` is always added                                            |
| `usernameClaim` | `preferred_username`   | the claim that names you at the provider; the link is made of the issuer, this claim and its value |
| `buttonLabel`   | the issuer's host name | the text of the button: “Sign in with …”                                                           |

The link is made of the **claim's value**, which you can read and recognize, **and of the provider's `sub`**, which
Kinoshelf reads from the provider when you link and keeps: a claim can be edited, or given to someone else once
your account is deleted, so the name alone never opens your session. If the name comes back with another `sub`, the
sign-in is refused (“this name is now given to another identity”); sign in with the API key and link your account
again. Prefer a provider where nobody can register freely or change their user name; with `email` as the claim, one that
checks addresses. If the provider sends the claim in its user-info answer rather than in the ID token (Authelia does), Kinoshelf asks
for it there. A user for whom the claim is missing is refused.

## From the environment

Setting `KINOSHELF_OIDC_ISSUER` takes **the whole block from the environment**, the file's included: there is no
mixing field by field. The Settings then show it read-only, and the API refuses a change (409
`settings.oidc-from-env`). The test, the link and the unlink still work.

| Variable                        | Purpose                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `KINOSHELF_OIDC_ISSUER`         | the issuer; setting it switches the block to the environment |
| `KINOSHELF_OIDC_CLIENT_ID`      | the client ID                                                |
| `KINOSHELF_OIDC_CLIENT_SECRET`  | the client secret                                            |
| `KINOSHELF_OIDC_SCOPES`         | scopes, separated by spaces or commas                        |
| `KINOSHELF_OIDC_USERNAME_CLAIM` | the claim naming you                                         |
| `KINOSHELF_OIDC_BUTTON_LABEL`   | the button's text                                            |

The block is only used once the issuer, the client ID and the secret are all there.

In `config.yaml` it reads:

```yaml
oidc:
  issuer: https://id.example.com
  clientId: kinoshelf
  clientSecret: …
  # scopes: [openid, profile, email]
  # usernameClaim: preferred_username
  # buttonLabel: Pocket ID
```

## Address and reverse proxy

The provider sends the browser back to the redirect URI, so it has to be the address you really use.

- Behind a reverse proxy, set [`KINOSHELF_TRUST_PROXY`](0-installation.md#behind-a-reverse-proxy) so Kinoshelf
  believes the host name and the HTTPS the proxy forwards.
- If that is not enough, or you prefer to say it, set **`KINOSHELF_PUBLIC_URL`** to the address of the site,
  `https://kinoshelf.example.com`: `http(s)://host[:port]`, with no path. The redirect URI and the cookie's
  `Secure` flag follow it. The server refuses to start with a value that is not of that shape.

Starting a sign-in is open to anyone who reaches the server, and the address it sends the provider back to
is built from what the request says, which the client writes. So Kinoshelf builds it only when you said
the address (`KINOSHELF_PUBLIC_URL`), declared a proxy (`KINOSHELF_TRUST_PROXY`), or was reached by a local
name or an IP address (or one listed in `KINOSHELF_ALLOWED_HOSTS`). Any other name is refused
(`auth.oidc-host-not-allowed`): set `KINOSHELF_PUBLIC_URL`.

## Plain HTTP

An issuer in `http` is refused (`auth.oidc-insecure-issuer`), unless its host is local: a private or loopback
IP address (`192.168.x.x`, `10.x.x.x`, `127.0.0.1`, `::1`…), `localhost`, a name without a dot, `.local`, `.lan`,
`.home.arpa`, `.internal`, or a host listed in `KINOSHELF_ALLOWED_HOSTS` (an IP address included). A public IP
address in `http` is refused, since the sign-in would cross the internet in clear: use HTTPS, or list the address
there if you accept it. It is meant for a provider on the same machine or network.

## What Kinoshelf checks

A sign-in is an authorization code with PKCE (S256). Kinoshelf checks the `state`, which works once and only for the
browser that started the sign-in, the `nonce`, the issuer, the audience, the expiry and **the signature of the ID
token against the provider's published keys**. A token signed with the client secret (`HS256`) is refused: the
provider has to sign with a key. The clock tolerance is 30 seconds; a server whose clock is far off sees its tokens
refused, and the System log (`auth`) says so.

The secret and the tokens are never logged. The `auth` component of the log records who linked an account, and
the refused sign-ins (the address, the issuer and the name that was not linked). A refused sign-in counts like a
wrong key: ten in ten minutes from one address and that address waits.

## Providers

These are the settings that matter; each provider's own documentation has the details of its screens. Only
**Pocket ID has been tried on a real instance so far**: what was checked is noted at the end.

### Pocket ID

Create an **OIDC client** with the redirect URI above. Keep it **confidential** (a client secret) with PKCE on.
Pocket ID can restrict a client to **allowed groups**, which keeps other users out upstream.

### Tinyauth (v5.1 and later)

Create the client with Tinyauth's `oidc create` command and list the redirect URI in the client's
`trustedRedirectUris`. Tinyauth does **not** filter which users may use a client, which is why the link matters:
only the identity you linked gets into Kinoshelf.

### Authelia

Add a client under `identity_providers.oidc.clients`:

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: kinoshelf
        client_name: Kinoshelf
        client_secret: '$pbkdf2-sha512$…' # the hash of the secret you give Kinoshelf
        public: false
        authorization_policy: one_factor
        require_pkce: true
        pkce_challenge_method: S256
        redirect_uris:
          - https://kinoshelf.example.com/api/auth/oidc/callback
        scopes: [openid, profile, email]
        token_endpoint_auth_method: client_secret_basic
```

`authorization_policy` decides who may sign in. Authelia sends `preferred_username` in its user-info answer, which
Kinoshelf reads.

### Authentik

Create an **OAuth2/OpenID provider** and an application for it. Keep the client **confidential**, set the redirect
URI as **strict**, and **choose a signing key**: without one, Authentik signs its ID tokens with the client secret
(`HS256`), which Kinoshelf refuses. Bind the application to the users or groups that may use it.

### Checked by hand

- **Pocket ID**: signing in, linking the account and signing in again with it work.

Tinyauth, Authelia and Authentik have not been tried yet; this section will list each provider and version checked.
