# Connexion unique (OIDC)

Kinoshelf peut vous connecter à l’interface web par l’intermédiaire d’un fournisseur d’identité qui parle
OpenID Connect (Pocket ID, Tinyauth, Authelia, Authentik…), pour que vous n’ayez pas à saisir la clé d’API à
chaque fois.

- **La clé d’API reste.** Elle permet toujours de se connecter sur la page, et les scripts continuent de
  l’utiliser comme jeton porteur. Remplacer la clé déconnecte tout le monde, sessions ouvertes par le
  fournisseur comprises.
- **Seule l’identité que vous liez peut ouvrir une session.** Kinoshelf a un seul propriétaire. Dans les
  Réglages, vous liez une fois votre compte chez le fournisseur à Kinoshelf, la clé déjà en main ; ensuite, la
  page de connexion propose un bouton. Quelqu’un d’autre ayant un compte chez le même fournisseur est refusé,
  quoi que le fournisseur lui laisse faire.
- **Kinoshelf est un client confidentiel** : il détient un secret client et utilise PKCE. Un client public
  (sans secret) n’est pas pris en charge.

## Mise en place

1. Chez le fournisseur, créez un client pour Kinoshelf et déclarez l’**URI de redirection** que montrent les
   Réglages (**Réglages › Connexion unique (OIDC)**) : `https://kinoshelf.example.com/api/auth/oidc/callback`.
   Elle doit correspondre exactement. Notez l’identifiant client et le secret client.
2. Dans les Réglages, cochez **Activer la connexion unique**, renseignez l’URL de l’émetteur, l’identifiant
   client et le secret, puis enregistrez. **Tester la configuration** lit le document de découverte et les clés
   du fournisseur.
3. **Lier mon compte** : le fournisseur vous demande d’approuver, puis vous renvoie aux Réglages, qui indiquent
   maintenant à quel compte Kinoshelf est lié.
4. Déconnectez-vous : la page de connexion a désormais un bouton **Se connecter avec …** au-dessus du champ de
   la clé.

**Délier** supprime le lien ; le bouton disparaît alors de la page de connexion. Changer l’émetteur ou la
déclaration (claim) ci-dessous délie aussi, puisque l’ancien lien ne pourrait plus connecter personne. Lier un autre compte, ou le même nom sous un autre
`sub`, termine les sessions que le précédent avait ouvertes ; lier à nouveau le même compte ne change rien.

### Options

| Réglage         | Par défaut                  | Rôle                                                                                                                     |
| --------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `issuer`        | —                           | l’adresse du fournisseur, telle qu’elle figure dans son document de découverte (`https://id.example.com`)                |
| `clientId`      | —                           | l’identifiant client donné par le fournisseur                                                                            |
| `clientSecret`  | —                           | le secret client ; jamais réaffiché, laissé vide dans le formulaire il conserve celui qui est enregistré                 |
| `scopes`        | `openid profile email`      | ce qui est demandé au fournisseur ; `openid` est toujours ajouté                                                         |
| `usernameClaim` | `preferred_username`        | la déclaration qui vous nomme chez le fournisseur ; le lien est fait de l’émetteur, de cette déclaration et de sa valeur |
| `buttonLabel`   | le nom d’hôte de l’émetteur | le texte du bouton : « Se connecter avec … »                                                                             |

Le lien est fait de la **valeur de la déclaration**, que vous pouvez lire et reconnaître, **et du `sub` du
fournisseur**, que Kinoshelf lit chez le fournisseur quand vous liez et conserve : une déclaration peut être
modifiée, ou donnée à quelqu’un d’autre une fois votre compte supprimé, si bien que le nom seul n’ouvre jamais
votre session. Si le nom revient avec un autre `sub`, la connexion est refusée (« le fournisseur l’attribue
maintenant à une autre identité ») ; connectez-vous avec la clé d’API et liez de nouveau votre compte. Préférez
un fournisseur où personne ne peut s’inscrire librement ni changer son nom d’utilisateur ; avec `email` comme
déclaration, un fournisseur qui vérifie les adresses. Si le fournisseur envoie la déclaration dans sa réponse
user-info plutôt que dans le jeton d’identité (c’est le cas d’Authelia), Kinoshelf la demande là. Un
utilisateur pour qui la déclaration est absente est refusé.

## Depuis l’environnement

Définir `KINOSHELF_OIDC_ISSUER` prend **tout le bloc dans l’environnement**, celui du fichier compris : on ne
mélange pas champ par champ. Les Réglages l’affichent alors en lecture seule, et l’API refuse une modification
(409 `settings.oidc-from-env`). Le test, le lien et le délien fonctionnent toujours.

| Variable                        | Rôle                                                               |
| ------------------------------- | ------------------------------------------------------------------ |
| `KINOSHELF_OIDC_ISSUER`         | l’émetteur ; le définir fait basculer le bloc dans l’environnement |
| `KINOSHELF_OIDC_CLIENT_ID`      | l’identifiant client                                               |
| `KINOSHELF_OIDC_CLIENT_SECRET`  | le secret client                                                   |
| `KINOSHELF_OIDC_SCOPES`         | les scopes, séparés par des espaces ou des virgules                |
| `KINOSHELF_OIDC_USERNAME_CLAIM` | la déclaration qui vous nomme                                      |
| `KINOSHELF_OIDC_BUTTON_LABEL`   | le texte du bouton                                                 |

Le bloc n’est utilisé que lorsque l’émetteur, l’identifiant client et le secret sont tous présents.

Dans `config.yaml`, cela s’écrit :

```yaml
oidc:
  issuer: https://id.example.com
  clientId: kinoshelf
  clientSecret: …
  # scopes: [openid, profile, email]
  # usernameClaim: preferred_username
  # buttonLabel: Pocket ID
```

## Adresse et reverse proxy

Le fournisseur renvoie le navigateur à l’URI de redirection : ce doit donc être l’adresse que vous utilisez
réellement.

- Derrière un reverse proxy, définissez [`KINOSHELF_TRUST_PROXY`](0-installation.md#derrière-un-reverse-proxy)
  pour que Kinoshelf croie le nom d’hôte et le HTTPS que le proxy transmet.
- Si cela ne suffit pas, ou si vous préférez l’indiquer, définissez **`KINOSHELF_PUBLIC_URL`** avec l’adresse du
  site, `https://kinoshelf.example.com` : `http(s)://host[:port]`, sans chemin. L’URI de redirection et
  l’attribut `Secure` du cookie la suivent. Le serveur refuse de démarrer avec une valeur qui n’a pas cette
  forme.

Lancer une connexion est ouvert à quiconque atteint le serveur, et l’adresse vers laquelle il renvoie le
fournisseur est construite à partir de ce que dit la requête, que le client écrit. Kinoshelf ne la construit donc
que si vous avez donné l’adresse (`KINOSHELF_PUBLIC_URL`), déclaré un proxy (`KINOSHELF_TRUST_PROXY`), ou s’il a
été joint par un nom local ou une adresse IP (ou un nom listé dans `KINOSHELF_ALLOWED_HOSTS`). Tout autre nom est
refusé (`auth.oidc-host-not-allowed`) : définissez `KINOSHELF_PUBLIC_URL`.

## HTTP simple

Un émetteur en `http` est refusé (`auth.oidc-insecure-issuer`), sauf si son hôte est local : une adresse IP
privée ou de bouclage (`192.168.x.x`, `10.x.x.x`, `127.0.0.1`, `::1`…), `localhost`, un nom sans point, `.local`,
`.lan`, `.home.arpa`, `.internal`, ou un hôte listé dans `KINOSHELF_ALLOWED_HOSTS` (adresse IP comprise). Une
adresse IP publique en `http` est refusée, puisque la connexion traverserait internet en clair : utilisez HTTPS,
ou listez-y l’adresse si vous l’acceptez. C’est prévu pour un fournisseur sur la même machine ou le même réseau.

## Ce que Kinoshelf vérifie

Une connexion est un code d’autorisation avec PKCE (S256). Kinoshelf vérifie le `state`, qui ne sert qu’une fois
et seulement pour le navigateur qui a lancé la connexion, le `nonce`, l’émetteur, l’audience, l’expiration et
**la signature du jeton d’identité par rapport aux clés publiées du fournisseur**. Un jeton signé avec le secret
client (`HS256`) est refusé : le fournisseur doit signer avec une clé. La tolérance d’horloge est de 30
secondes ; un serveur dont l’horloge est très décalée voit ses jetons refusés, et le journal du Système (`auth`)
le dit.

Le secret et les jetons ne sont jamais journalisés. Le composant `auth` du journal consigne qui a lié un compte,
et les connexions refusées (l’adresse, l’émetteur et le nom qui n’était pas lié). Une connexion refusée compte
comme une clé erronée : dix en dix minutes depuis une même adresse, et cette adresse attend.

## Fournisseurs

Voici les réglages qui comptent ; la documentation de chaque fournisseur détaille ses écrans. Seul
**Pocket ID a été essayé sur une instance réelle pour l’instant** : ce qui a été vérifié est noté à la fin.

### Pocket ID

Créez un **client OIDC** avec l’URI de redirection ci-dessus. Gardez-le **confidentiel** (un secret client)
avec PKCE activé. Pocket ID peut restreindre un client à des **groupes autorisés**, ce qui écarte les autres
utilisateurs en amont.

### Tinyauth (v5.1 et suivantes)

Créez le client avec la commande `oidc create` de Tinyauth et listez l’URI de redirection dans les
`trustedRedirectUris` du client. Tinyauth ne filtre **pas** les utilisateurs autorisés à se servir d’un client,
c’est pourquoi le lien compte : seule l’identité que vous avez liée entre dans Kinoshelf.

### Authelia

Ajoutez un client sous `identity_providers.oidc.clients` :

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

`authorization_policy` décide qui peut se connecter. Authelia envoie `preferred_username` dans sa réponse
user-info, que Kinoshelf lit.

### Authentik

Créez un **fournisseur OAuth2/OpenID** et une application pour lui. Gardez le client **confidentiel**, définissez
l’URI de redirection comme **stricte**, et **choisissez une clé de signature** : sans cela, Authentik signe ses
jetons d’identité avec le secret client (`HS256`), que Kinoshelf refuse. Associez l’application aux utilisateurs
ou groupes qui peuvent s’en servir.

### Vérifié à la main

- **Pocket ID** : la connexion, la liaison du compte et une nouvelle connexion avec celui-ci fonctionnent.

Tinyauth, Authelia et Authentik n’ont pas encore été essayés ; cette section listera chaque fournisseur et version vérifiés.
