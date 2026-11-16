# 🔗 whatsapp-pairing-site (privé)

Site d'appairage **public** du bot [WhatsApp-ai-bot](https://github.com/Chevalier577pro/WhatsApp-ai-bot) :
n'importe qui génère son **SESSION_ID** ici (code à 8 caractères ou QR code), puis héberge **son propre bot**
sur son propre Render avec sa propre clé NVIDIA. Ce dépôt ne contient **que le site**, pas le bot.

## Fonctionnement

- **Pool multi-visiteurs illimité** (`src/pool.js`) : chaque appairage a son socket WhatsApp éphémère et ses identifiants **isolés en RAM** (`MemoryKV`). Aucune limite d'appairages ni de sessions simultanées.
- **Vie privée** : les creds ne sont jamais écrits sur disque ni en base. Le socket est fermé ~45 s après l'appairage (`SOCKET_GRACE_MS`), le SESSION_ID reste copiable 10 min (`SESSION_TTL_MS`) puis tout est effacé — ou immédiatement quand le visiteur clique « J'ai copié, effacer du serveur ». Le site ignore tous les messages WhatsApp.
- **Captcha** : Cloudflare Turnstile (gratuit) vérifié côté serveur à chaque `/api/pair` et `/api/qr`.
- **Garde-fou RAM** : au-delà de `MEMORY_GUARD_MB` (défaut 430 Mo sur les 512 Mo de Render), les nouveaux appairages reçoivent un 503 « réessaie dans une minute ». Ce n'est PAS une limite de sessions (0 = désactivé).
- **Admin** (`/admin`, protégé par `ADMIN_PASSWORD`) : sessions en direct (numéros masqués), kill, blacklist IP/numéros, stats persistées (compteurs, 14 jours, évènements), logs récents.
- **Stockage** (`MONGODB_URI` ou fichier local) : uniquement stats + blacklist. `MONGODB_DB=whatsapp_pairing_site` pour ne pas mélanger avec la base du bot.

## Routes

| Route | Accès | Rôle |
| --- | --- | --- |
| `GET /` | public | page d'appairage + tuto + catalogue des commandes |
| `POST /api/pair` | public + captcha | appairage par code → id, token, code |
| `POST /api/qr` | public + captcha | appairage QR → id, token, qr |
| `GET /api/session/:id` | token visiteur | statut → code/QR → SESSION_ID |
| `POST /api/session/:id/cancel` | token visiteur | efface la session du serveur |
| `GET /admin` | page publique, login requis | interface admin |
| `GET /api/admin/overview` | ADMIN_PASSWORD | stats + sessions + blacklist + logs |
| `POST /api/admin/kill` · `/api/admin/blacklist` | ADMIN_PASSWORD | modération |
| `GET /health` | public | sonde de vie |

## Déploiement (Render)

1. Crée un widget **Turnstile** (dash.cloudflare.com, type Managed, domaine `whatsapp-ai-bot-tenm.onrender.com`) → site key + secret key.
2. Sur le service Render existant : Settings → repository = ce dépôt, puis Environment : `ADMIN_PASSWORD`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `MONGODB_URI` (même cluster que le bot, `MONGODB_DB=whatsapp_pairing_site`). Retire `NVIDIA_API_KEY` / `SESSION_ID` (plus utilisés ici).
3. Redéploie. Le bot, lui, tourne sur un **autre service** déployé depuis le repo public.

⚠️ Render gratuit = 750 h/mois **par compte** : le bot reste éveillé 24 h/24 (auto-ping), le site dort entre les visites (pas de keep-alive volontaire, première visite ~1 min de réveil).

## Local

```
npm install
cp .env.example .env   # ADMIN_PASSWORD au minimum ; sans clés Turnstile, le captcha est sauté en local
npm start              # http://localhost:3000
npm test               # tests hors ligne (socket WhatsApp simulé)
```

## Structure

```
src/
├── index.js        démarrage
├── config.js       variables d'environnement
├── pool.js         ⭐ pool d'appairages multi-visiteurs (RAM, illimité)
├── server.js       API publique + admin (captcha, blacklist, anti-force-brute)
├── turnstile.js    vérification captcha
├── stats.js        statistiques persistées
├── session.js      encode/decode SESSION_ID (format WAI~)
├── storage/        KV fichier/MongoDB + état d'auth Baileys
├── whatsapp/       wrapper Baileys
└── web/public/     index.html · admin.html · assets (app.js, admin.js, style.css, scene.js, catalog.json)
test/smoke.js       tests hors ligne
```
