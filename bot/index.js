// Bot WhatsApp — wppconnect + Express.
//
// Endpoints (tous protégés par X-API-Key si BOT_API_KEY est défini, sauf /health) :
//   GET  /health   → { ok, ready, state }             (public, pour monitoring)
//   GET  /status   → { ready, state, qr, qrAt, queue } (qr = data URL PNG si à scanner)
//   GET  /groups   → [{ id, name, participants }]     (groupes WhatsApp du compte)
//   POST /send     → envoi (texte, pièce jointe, sondage), passe par la file d'attente
//
// Événements renvoyés au site (SITE_URL + SITE_API_KEY) :
//   POST /api/ack        { id, ack }                     accusés de réception
//   POST /api/poll-vote  { id, voter, options }          votes de sondage
//   POST /api/bot-event  { type: "connected"|"disconnected", state, reason }
//
// Variables d'environnement :
//   PORT            (3000)
//   BOT_API_KEY     clé exigée dans X-API-Key. Vide = pas de contrôle (déconseillé).
//   SITE_URL        URL publique du site (ex. https://whatsapp.exemple.fr)
//   SITE_API_KEY    = N8N_API_KEY du site
//   TOKENS_DIR      dossier de session wppconnect (/app/tokens)
//   SEND_DELAY_MIN / SEND_DELAY_MAX  délai aléatoire entre 2 envois, en secondes (3 / 8)
//   TYPING          "1" (défaut) = affiche « en train d'écrire » avant un texte
//   CHROME_PATH     chemin de Chromium (fourni par le Dockerfile)

const wppconnect = require('@wppconnect-team/wppconnect');
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 3000);
const BOT_API_KEY = process.env.BOT_API_KEY || '';
const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '');
const SITE_API_KEY = process.env.SITE_API_KEY || '';
const TOKENS_DIR = process.env.TOKENS_DIR || '/app/tokens';
const DELAY_MIN = Number(process.env.SEND_DELAY_MIN ?? 3);
const DELAY_MAX = Math.max(DELAY_MIN, Number(process.env.SEND_DELAY_MAX ?? 8));
const TYPING = (process.env.TYPING ?? '1') !== '0';
const SESSION = 'whatsapp-bot';

const app = express();
app.use(express.json({ limit: '20mb' }));

let client = null;
let state = 'STARTING'; // dernier état connu (statusFind / onStateChange)
let lastQr = null; // data URL du dernier QR (null une fois connecté)
let lastQrAt = null;
// null = inconnu (démarrage), true/false ensuite. Sert à ne notifier le site
// qu'aux transitions (pas une alerte par QR régénéré).
let connected = null;

// ─────────────────────────── Correspondance id WhatsApp → notre id ──────────
// Persistée sur disque : un redémarrage du bot ne perd plus les accusés des
// messages envoyés juste avant.
const SENT_FILE = path.join(TOKENS_DIR, 'sent-map.json');
const SENT_MAX = 5000;
const sentMap = new Map();
try {
  const raw = JSON.parse(fs.readFileSync(SENT_FILE, 'utf8'));
  for (const [k, v] of raw) sentMap.set(k, v);
  console.log(`[bot] ${sentMap.size} correspondance(s) d'envoi rechargée(s)`);
} catch {
  // pas de fichier au premier lancement
}
let saveTimer = null;
function saveSentMapSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(TOKENS_DIR, { recursive: true });
      const tmp = SENT_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...sentMap]));
      fs.renameSync(tmp, SENT_FILE);
    } catch (err) {
      console.error('[bot] sauvegarde sent-map échouée:', err.message || err);
    }
  }, 2000);
}
function rememberSent(waId, ourId) {
  if (!waId || !ourId) return;
  while (sentMap.size >= SENT_MAX) {
    sentMap.delete(sentMap.keys().next().value);
  }
  sentMap.set(String(waId), String(ourId));
  saveSentMapSoon();
}
function serializeId(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  return String(x._serialized || x.id?._serialized || x.id || '');
}
function extractWaId(result) {
  if (!result) return '';
  return serializeId(result.id ?? result);
}

// ─────────────────────────── Appels vers le site ────────────────────────────
async function postToSite(pathname, body) {
  if (!SITE_URL) return;
  try {
    const res = await fetch(`${SITE_URL}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': SITE_API_KEY },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.error(`[bot] ${pathname} → HTTP ${res.status}`);
  } catch (err) {
    console.error(`[bot] ${pathname} échoué:`, err.message || err);
  }
}

function markConnected() {
  lastQr = null;
  lastQrAt = null;
  const wasDown = connected === false;
  connected = true;
  if (wasDown) postToSite('/api/bot-event', { type: 'connected', state });
}
function markDisconnected(reason) {
  if (connected !== false) {
    connected = false;
    postToSite('/api/bot-event', { type: 'disconnected', state, reason });
  }
}

// ─────────────────────────── Démarrage WhatsApp ─────────────────────────────
// Un conteneur arrêté brutalement (ou l'ancien conteneur) laisse des verrous
// Chromium dans le profil ; le nouveau conteneur ayant un autre hostname,
// Chromium croit le profil utilisé « sur un autre ordinateur » et refuse de
// démarrer. Un seul bot utilise ce dossier : on peut les supprimer sans risque.
for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
  try {
    fs.rmSync(path.join(TOKENS_DIR, SESSION, f), { force: true });
  } catch {
    // ignore
  }
}

wppconnect
  .create({
    session: SESSION,
    // Session persistée : pas de re-scan au redémarrage (monter /app/tokens).
    folderNameToken: TOKENS_DIR,
    autoClose: 0, // ne jamais fermer automatiquement

    catchQR: (base64Qr, asciiQR) => {
      // Le QR est affiché sur le site (page « WhatsApp ») et en ASCII dans les logs.
      lastQr = base64Qr;
      lastQrAt = new Date().toISOString();
      console.log('QR CODE (scanner avec WhatsApp Business, ou depuis le site) :');
      if (asciiQR) console.log(asciiQR);
      // Un QR = il faut (re)scanner → alerte (une seule fois par déconnexion).
      markDisconnected('qr');
    },

    statusFind: (status) => {
      console.log('Status WhatsApp:', status);
      state = String(status);
      if (status === 'inChat' || status === 'isLogged' || status === 'qrReadSuccess') {
        markConnected();
      } else if (
        status === 'desconnectedMobile' ||
        status === 'disconnectedMobile' ||
        status === 'browserClose' ||
        status === 'serverClose' ||
        status === 'deleteToken'
      ) {
        markDisconnected(status);
      }
    },

    puppeteerOptions: {
      headless: true,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    },
  })
  .then((wpp) => {
    client = wpp;
    state = 'CONNECTED';
    console.log('WhatsApp prêt');
    markConnected();

    client.onStateChange((s) => {
      console.log('State changed:', s);
      state = String(s);
      // useHere() uniquement en cas de CONFLICT (une autre session WhatsApp Web
      // a pris la main). Sur UNPAIRED il faut re-scanner : useHere() bouclerait.
      if (s === 'CONFLICT') {
        console.log('Conflit détecté → reprise de la session...');
        client.useHere();
      } else if (s === 'CONNECTED') {
        markConnected();
      } else if (s === 'UNPAIRED' || s === 'UNPAIRED_IDLE' || s === 'UNLAUNCHED') {
        markDisconnected(s);
      }
    });

    // Accusés : envoyé (1) → reçu (2) → lu (3) → écouté (4).
    client.onAck((ack) => {
      const ourId = sentMap.get(extractWaId(ack));
      if (ourId) postToSite('/api/ack', { id: ourId, ack: ack.ack });
    });

    // Votes de sondage → résultats affichés sur le site.
    client.onPollResponse((data) => {
      try {
        const ourId = sentMap.get(serializeId(data.msgId));
        if (!ourId) return;
        const options = (Array.isArray(data.selectedOptions) ? data.selectedOptions : [])
          .map((o) => (typeof o === 'string' ? o : o?.name))
          .filter(Boolean);
        postToSite('/api/poll-vote', {
          id: ourId,
          voter: serializeId(data.sender),
          options,
        });
      } catch (err) {
        console.error('[bot] vote de sondage illisible:', err.message || err);
      }
    });
  })
  .catch((err) => {
    console.error('Erreur WhatsApp:', err);
    state = 'ERROR';
  });

// ─────────────────────────── Auth ───────────────────────────────────────────
if (!BOT_API_KEY) {
  console.warn('[bot] ⚠️  BOT_API_KEY non défini : /send est ouvert à quiconque atteint le port.');
}
function requireKey(req, res, next) {
  if (!BOT_API_KEY) return next();
  const given = Buffer.from(String(req.get('x-api-key') || ''));
  const expected = Buffer.from(BOT_API_KEY);
  if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
    return next();
  }
  return res.status(401).json({ ok: false, error: 'Unauthorized' });
}

// ─────────────────────────── File d'envoi ───────────────────────────────────
// Un seul envoi à la fois, avec un délai aléatoire entre deux envois : des
// rafales d'envois identiques sont le 1er motif de bannissement WhatsApp.
let chain = Promise.resolve();
let lastSendAt = 0;
let queued = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function enqueue(task) {
  queued++;
  const run = chain.then(async () => {
    const wait = (DELAY_MIN + Math.random() * (DELAY_MAX - DELAY_MIN)) * 1000;
    const elapsed = Date.now() - lastSendAt;
    if (elapsed < wait) await sleep(wait - elapsed);
    try {
      return await task();
    } finally {
      lastSendAt = Date.now();
      queued--;
    }
  });
  chain = run.catch(() => {}); // une erreur ne bloque pas la file
  return run;
}

/** Récupère une pièce jointe depuis le site (X-API-Key). */
async function fetchAttachment(url, fallbackFilename) {
  const response = await fetch(url, { headers: { 'X-API-Key': SITE_API_KEY } });
  if (!response.ok) throw new Error(`fetch ${response.status} ${response.statusText}`);
  const buf = Buffer.from(await response.arrayBuffer());
  const mime = response.headers.get('content-type') || 'application/octet-stream';
  const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
  const filename =
    fallbackFilename || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'fichier');
  return { dataUrl, mime, filename };
}

const truthy = (v) => v === true || v === 1 || ['TRUE', 'true', '1', 'on'].includes(v);

async function doSend(body) {
  const { to, message, attachment_url, attachment_filename, type, poll_options, poll_multi } = body;

  if (type === 'poll') {
    const options = (Array.isArray(poll_options) ? poll_options : String(poll_options || '').split('|'))
      .map((o) => String(o).trim())
      .filter(Boolean);
    if (!message || options.length < 2) {
      const e = new Error('Sondage invalide (question + 2 choix minimum)');
      e.status = 400;
      throw e;
    }
    return client.sendPollMessage(to, message, options, {
      selectableCount: truthy(poll_multi) ? options.length : 1,
    });
  }

  if (attachment_url) {
    const { dataUrl, mime, filename } = await fetchAttachment(attachment_url, attachment_filename);
    const caption = message || '';
    if (mime.startsWith('image/')) {
      return client.sendImageFromBase64(to, dataUrl, filename, caption);
    }
    if (mime.startsWith('audio/')) {
      const r = await client.sendVoiceBase64(to, dataUrl);
      if (caption) await client.sendText(to, caption);
      return r;
    }
    return client.sendFileFromBase64(to, dataUrl, filename, caption);
  }

  if (!message) {
    const e = new Error('Ni "message" ni "attachment_url" fourni');
    e.status = 400;
    throw e;
  }
  if (TYPING) {
    // « en train d'écrire… » pendant 1 à 3 s : comportement plus humain.
    try {
      await client.startTyping(to);
      await sleep(1000 + Math.random() * 2000);
      await client.stopTyping(to);
    } catch {
      // non bloquant
    }
  }
  return client.sendText(to, message);
}

// ─────────────────────────── Routes ─────────────────────────────────────────
app.post('/send', requireKey, async (req, res) => {
  if (!client) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  if (!req.body?.to) return res.status(400).json({ ok: false, error: 'Champ "to" manquant' });

  try {
    const result = await enqueue(() => doSend(req.body));
    rememberSent(extractWaId(result), req.body.id);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Erreur envoi:', err);
    res.status(err.status || 500).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/status', requireKey, (_req, res) => {
  res.json({ ready: client !== null && connected === true, state, qr: lastQr, qrAt: lastQrAt, queue: queued });
});

app.get('/groups', requireKey, async (_req, res) => {
  if (!client) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  try {
    // listChats({ onlyGroups }) peut renvoyer [] tant que WhatsApp Web n'a pas
    // fini de charger les discussions : on retombe sur la liste complète,
    // puis sur getAllGroups().
    let chats = await client.listChats({ onlyGroups: true }).catch(() => []);
    if (!chats.length) {
      chats = (await client.listChats().catch(() => [])).filter(
        (c) => c.isGroup || serializeId(c.id).endsWith('@g.us')
      );
    }
    if (!chats.length && typeof client.getAllGroups === 'function') {
      chats = await client.getAllGroups(false).catch(() => []);
    }
    console.log(`[bot] /groups → ${chats.length} groupe(s)`);
    res.json(
      chats
        .map((c) => ({
          id: serializeId(c.id),
          name: c.name || c.contact?.name || c.formattedTitle || serializeId(c.id),
          participants: c.groupMetadata?.participants?.length ?? null,
        }))
        .filter((g) => g.id.endsWith('@g.us'))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
    );
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

// Healthcheck public (pas de données sensibles).
app.get('/health', (_req, res) => {
  res.json({ ok: true, ready: client !== null && connected === true, state });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Webhook actif sur le port ${PORT}`);
});
