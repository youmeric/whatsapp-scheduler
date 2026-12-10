# Bot WhatsApp

wppconnect + Express. Reçoit les envois de n8n (`POST /send`) et renvoie au
site les accusés de lecture, les votes de sondage et les alertes de connexion.

## Installation (Docker)

```bash
cd bot
cp .env.example .env      # remplir SITE_URL, SITE_API_KEY, N8N_NETWORK (+ BOT_API_KEY)
docker compose up -d --build
```

Le bot n'est pas exposé sur Internet (port lié à 127.0.0.1). Il est joint à
`http://whatsapp-bot:3000` par le site (réseau Docker `whatsapp`, créé par ce
compose) et par n8n (réseau de n8n, `N8N_NETWORK`). À démarrer avant le site.

Le dossier `tokens/` garde la session WhatsApp : pas de re-scan du QR au
redémarrage. **Ne jamais le partager ni le commiter.**

Premier lancement (ou après une déconnexion) : scanne le QR depuis la page
**WhatsApp** du site (admin), ou dans `docker compose logs -f`.

## Sans Docker (pm2)

```bash
cd bot && npm install
TOKENS_DIR=./tokens BOT_API_KEY=… SITE_URL=… SITE_API_KEY=… pm2 start index.js --name whatsapp-bot
```

## Endpoints

| Méthode | Chemin    | Auth        | Rôle |
|---------|-----------|-------------|------|
| GET     | `/health` | aucune      | `{ ok, ready, state }` |
| GET     | `/status` | `X-API-Key` | état + QR (data URL) + taille de la file |
| GET     | `/groups` | `X-API-Key` | groupes WhatsApp du compte |
| POST    | `/send`   | `X-API-Key` | envoi (texte, pièce jointe, sondage) |

`/send` attend le même JSON qu'avant (`to`, `message`, `attachment_url`,
`attachment_filename`, `id`, `type`, `poll_options`, `poll_multi`). `to` peut
être un contact (`336…@c.us`) ou un groupe (`…@g.us`).

## Anti-bannissement

Les envois passent par une file : un seul à la fois, avec un délai aléatoire
de `SEND_DELAY_MIN`–`SEND_DELAY_MAX` secondes (3–8 s par défaut) et
« en train d'écrire… » avant un texte (`TYPING=1`).

## Activer la clé API (recommandé)

1. Générer une clé : `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. Dans **n8n**, sur chaque nœud HTTP Request qui appelle le bot (`/send`) —
   workflow d'envoi « WhatsApp Web Automatisé » et workflow
   « Alerte – Erreurs Automatisation WhatsApp » — ajouter le header
   `X-API-Key: <clé>`.
3. Mettre la même clé dans `BOT_API_KEY` du bot **et** du site, redémarrer les deux.

Tant que `BOT_API_KEY` est vide, le bot accepte tout (comportement d'avant).
