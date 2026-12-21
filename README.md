# 🔗 whatsapp-pairing-site (privé)

Site d'appairage **public** du bot [WhatsApp-ai-bot](https://github.com/Chevalier577pro/WhatsApp-ai-bot) :
n'importe qui génère son **SESSION_ID** ici (code à 8 caractères ou QR code), puis héberge **son propre bot**
sur son propre **GitHub Actions** avec sa propre clé NVIDIA. Ce dépôt ne contient **que le site**, pas le bot.

Le site présente aussi les **fonctionnalités du bot** (assistant IA, appels vocaux gratuits `.aicall`/`.autoaicall`,
notes vocales `.vocal` / `.ecoute`, plage silencieuse `.nuit`, recherche Internet gratuite `.web`, vision, génération
d'images/vidéos, musique…), une section **« Nouveautés »** (notes vocales dans les deux sens, appels programmés,
commandes vocales en appel « cherche sur Internet… » / « raccroche », mode nuit), un **tutoriel illustré** (chaque étape
avec sa capture stylisée et un tableau **« Quelle clé pour quoi ? »** : NVIDIA obligatoire, Z.ai / Groq / Gemini /
MongoDB facultatifs gratuits, recherche Internet sans clé) et un **catalogue complet des commandes**
(`src/web/public/assets/catalog.json`, 59 commandes réparties en 9 catégories) avec recherche et filtres par catégorie.

## Fonctionnement

- **Pool multi-visiteurs illimité** (`src/pool.js`) : chaque appairage a son socket WhatsApp éphémère et ses identifiants **isolés en RAM** (`MemoryKV`). Aucune limite d'appairages ni de sessions simultanées.
- **Vie privée** : les creds ne sont jamais écrits sur disque ni en base. Le socket est fermé ~45 s après l'appairage (`SOCKET_GRACE_MS`), le SESSION_ID reste copiable 10 min (`SESSION_TTL_MS`) puis tout est effacé — ou immédiatement quand le visiteur clique « J'ai copié, effacer du serveur ». Le site ignore tous les messages WhatsApp.
- **Garde-fou RAM** : au-delà de `MEMORY_GUARD_MB` (défaut 430 Mo ; le workflow GitHub Actions le règle à 6000 Mo car les runners ont ~7 Go), les nouveaux appairages reçoivent un 503 « réessaie dans une minute ». Ce n'est PAS une limite de sessions (0 = désactivé).
- **Admin** (`/admin`, protégé par `ADMIN_PASSWORD`) : sessions en direct (numéros masqués), kill, blacklist IP/numéros, stats persistées (compteurs, 14 jours, évènements), logs récents.
- **Stockage** (`MONGODB_URI` ou fichier local) : uniquement stats + blacklist. `MONGODB_DB=whatsapp_pairing_site` pour ne pas mélanger avec la base du bot.

## Routes

| Route | Accès | Rôle |
| --- | --- | --- |
| `GET /` | public | page d'appairage + nouveautés + fonctionnalités + catalogue des commandes + tuto illustré + « Quelle clé pour quoi ? » + FAQ |
| `POST /api/pair` | public | appairage par code → id, token, code |
| `POST /api/qr` | public | appairage QR → id, token, qr |
| `GET /api/session/:id` | token visiteur | statut → code/QR → SESSION_ID |
| `POST /api/session/:id/cancel` | token visiteur | efface la session du serveur |
| `GET /admin` | page publique, login requis | interface admin |
| `GET /api/admin/overview` | ADMIN_PASSWORD | stats + sessions + blacklist + logs |
| `POST /api/admin/kill` · `/api/admin/blacklist` | ADMIN_PASSWORD | modération |
| `GET /health` | public | sonde de vie |

## Déploiement (GitHub Actions — remplace Render)

Le site tourne dans un job GitHub Actions (`.github/workflows/site.yml`). Comme un job est limité à 6 h, `scripts/actions-host.mjs` :

- lance le site (`src/index.js`) **et un tunnel public** (le runner n'a pas d'adresse Internet) ;
- ~4 min avant la fin, déclenche un **nouveau run** qui attend la fin de l'ancien (jamais deux instances) → coupure d'environ 30 s toutes les ~6 h ;
- un **cron toutes les 30 min** relance la chaîne si elle s'est interrompue (et ne fait rien si un run est déjà actif).

### Mise en route

1. Le dépôt doit être **public** (minutes Actions illimitées ; en privé : 2 000 min/mois, insuffisant).
2. **Settings → Secrets and variables → Actions → Secrets** : `ADMIN_PASSWORD`, `MONGODB_URI` (même cluster que le bot).
   Atlas : *Network Access* → autoriser `0.0.0.0/0` (les IP des runners changent).
3. **Settings → Actions → General → Workflow permissions** : *Read and write permissions*.
4. Onglet **Actions → « Site d'appairage (24h/24) » → Run workflow**. Le run affiche l'adresse du site dans son *Summary*.
5. (Quick tunnel seulement) **Settings → Pages** → *Deploy from a branch* → `gh-pages` / `/ (root)` : tu obtiens une **adresse fixe** `https://<ton-pseudo>.github.io/whatsapp-pairing-site/` qui redirige vers le tunnel courant (mise à jour automatiquement à chaque relais, ~1 min).

### Choisir le tunnel public

| Option | Secrets / variables | URL | Remarque |
| --- | --- | --- | --- |
| **Quick tunnel** (défaut) | aucun | aléatoire `*.trycloudflare.com`, change à chaque relais ; adresse fixe via GitHub Pages | gratuit, sans compte. |
| **ngrok** | secret `NGROK_AUTHTOKEN` + variable `NGROK_DOMAIN` (domaine statique gratuit ngrok) | fixe | le plus simple pour une URL stable gratuite |
| **Cloudflare nommé** | secret `CLOUDFLARE_TUNNEL_TOKEN` + variable `PUBLIC_URL` | fixe | nécessite un domaine géré par Cloudflare |

### Statut du bot dans `/admin`

Le bot (sur GitHub Actions aussi) écrit un signal de vie dans MongoDB (base `OWNER_BOT_DB`, défaut `whatsapp_ai_bot`, collection `heartbeat`) ; `/admin` l'affiche. `OWNER_BOT_URL` reste utilisable si ton bot est joignable en HTTP.

### Variables utiles

`HOST_ENABLED=false` (variable) arrête la chaîne (annule aussi le run en cours) · `RUN_MINUTES` (défaut 345) · `LOG_LEVEL` · `BOT_NAME` · `PREFIX` · `PUBLIC_REPO_URL`.

⚠️ Dépôt public = **logs publics** : les secrets sont masqués par GitHub, mais n'active pas de logs verbeux (`LOG_LEVEL=debug`) qui afficheraient des données de visiteurs.

## Local

```
npm install
cp .env.example .env   # ADMIN_PASSWORD au minimum
npm start              # http://localhost:3000
npm test               # tests hors ligne (socket WhatsApp simulé)
```

## Structure

```
src/
├── index.js        démarrage
├── config.js       variables d'environnement
├── ownerBot.js     statut du bot (signal de vie MongoDB) pour /admin
├── pool.js         ⭐ pool d'appairages multi-visiteurs (RAM, illimité)
├── server.js       API publique + admin (blacklist, anti-force-brute)
├── stats.js        statistiques persistées
├── session.js      encode/decode SESSION_ID (format WAI~)
├── storage/        KV fichier/MongoDB + état d'auth Baileys
├── whatsapp/       wrapper Baileys
└── web/public/     index.html · admin.html · assets (app.js, admin.js, style.css, scene.js, catalog.json)
scripts/actions-host.mjs   hôte GitHub Actions (tunnel, relais 6 h, garde cron)
.github/workflows/site.yml workflow
test/smoke.js       tests hors ligne
```
