# Bot WhatsApp

[Baileys](https://github.com/WhiskeySockets/Baileys) (connexion WebSocket
directe, **sans navigateur**) + Express. Reçoit les envois du site
(`POST /send`) et renvoie au site les accusés de lecture, les votes de sondage
et les alertes de connexion.

Session dans `tokens/baileys/`. Liaison : QR code ou **code d'appairage**
(page « WhatsApp » du site → « Lier avec un code »).

## Installation (Docker)

```bash
cd bot
cp .env.production.example .env.production   # remplir SITE_URL, SITE_API_KEY (+ BOT_API_KEY)
docker compose pull && docker compose up -d
```

L'image `ghcr.io/youmeric/whatsapp-scheduler-bot` est construite par GitHub
Actions à chaque push sur `main` (comme celle du site). Mise à jour :
`docker compose pull && docker compose up -d`.

Le bot n'est pas exposé sur Internet (port lié à 127.0.0.1). Le site et n8n
le joignent à `http://whatsapp-bot:3000` via le réseau Docker `proxy`.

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
| POST    | `/pair`   | `X-API-Key` | `{ phone }` → code d'appairage |
| POST    | `/logout` | `X-API-Key` | délie l'appareil (nouveau QR) |
| POST    | `/delete` | `X-API-Key` | `{ id }` → supprime pour tout le monde un message envoyé |
| POST    | `/edit`   | `X-API-Key` | `{ id, message }` → modifie un message texte envoyé |
| GET     | `/groups/:jid/participants` | `X-API-Key` | membres d'un groupe (relances) |

`/send` accepte aussi `type: "event"` (+ `event_start`, `event_end`,
`event_location`, `event_description`), `mention_all` (groupe : notifie tous
les membres) et `mentions` (liste d'adresses à notifier).

Le bot relaie au site les messages reçus (`POST /api/incoming`) : messages
privés et réponses citant un de ses messages dans un groupe.

`/send` attend le même JSON qu'avant (`to`, `message`, `attachment_url`,
`attachment_filename`, `id`, `type`, `poll_options`, `poll_multi`). `to` peut
être un contact (`336…@c.us`) ou un groupe (`…@g.us`).

## Anti-bannissement

Les envois passent par une file : un seul à la fois, avec un délai aléatoire
de `SEND_DELAY_MIN`–`SEND_DELAY_MAX` secondes (3–8 s par défaut) et
« en train d'écrire… » avant un texte (`TYPING=1`).

## Passage wppconnect → Baileys

La session wppconnect (profil Chromium dans `tokens/whatsapp-bot/`) n'est pas
réutilisable : il faut lier le téléphone **une fois** (QR ou code). Ensuite,
sur le téléphone, supprimer l'ancien appareil « WhatsApp Web / Chrome » des
appareils connectés, et sur le serveur `rm -rf tokens/whatsapp-bot`.

## Activer la clé API (recommandé)

1. Générer une clé : `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. Dans **n8n**, sur chaque nœud HTTP Request qui appelle le bot (`/send`) —
   workflow d'envoi « WhatsApp Web Automatisé » et workflow
   « Alerte – Erreurs Automatisation WhatsApp » — ajouter le header
   `X-API-Key: <clé>`.
3. Mettre la même clé dans `BOT_API_KEY` du bot (`.env.production`) **et** du site, redémarrer les deux.

Tant que `BOT_API_KEY` est vide, le bot accepte tout (comportement d'avant).
