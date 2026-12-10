// Bot WhatsApp — Baileys (WebSocket, sans navigateur) + Express.
//
// Même interface HTTP que l'ancienne version wppconnect : le site et n8n
// n'ont rien à changer.
//
// Endpoints (protégés par X-API-Key si BOT_API_KEY est défini, sauf /health) :
//   GET  /health   → { ok, ready, state }
//   GET  /status   → { ready, state, qr, qrAt, pairingCode, queue }
//   GET  /groups   → [{ id, name, participants }]
//   POST /send     → envoi (texte, pièce jointe, sondage), via la file d'attente
//   POST /pair     → { phone } : code d'appairage (alternative au QR)
//   POST /logout   → délie l'appareil et repart sur un nouveau QR
//   POST /delete   → { id } : supprime pour tout le monde un message envoyé
//   POST /edit     → { id, message } : modifie le texte d'un message envoyé
//
// Événements renvoyés au site (SITE_URL + SITE_API_KEY) :
//   POST /api/ack        { id, ack }              1 envoyé · 2 reçu · 3 lu · 4 écouté
//   POST /api/poll-vote  { id, voter, options }   votes de sondage
//   POST /api/bot-event  { type: "connected"|"disconnected", state, reason }
//
// Variables : PORT, BOT_API_KEY, SITE_URL, SITE_API_KEY, TOKENS_DIR,
//             SEND_DELAY_MIN, SEND_DELAY_MAX, TYPING (voir .env.production.example)

import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  fetchLatestBaileysVersion,
  getAggregateVotesInPollMessage,
  isJidGroup,
  isLidUser,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from 'baileys';
import express from 'express';
import pino from 'pino';
import QRCode from 'qrcode';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const BOT_API_KEY = process.env.BOT_API_KEY || '';
const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '');
const SITE_API_KEY = process.env.SITE_API_KEY || '';
const TOKENS_DIR = process.env.TOKENS_DIR || '/app/tokens';
const AUTH_DIR = path.join(TOKENS_DIR, 'baileys');
const DELAY_MIN = Number(process.env.SEND_DELAY_MIN ?? 3);
const DELAY_MAX = Math.max(DELAY_MIN, Number(process.env.SEND_DELAY_MAX ?? 8));
const TYPING = (process.env.TYPING ?? '1') !== '0';

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

let sock = null;
let state = 'STARTING';
let connected = null; // null = inconnu ; sert à ne notifier que les transitions
let lastQr = null; // data URL PNG
let lastQrAt = null;
let pairingCode = null;

// ─────────────────────────── Persistance légère ─────────────────────────────
// 1) notre id de message ↔ id WhatsApp (accusés / votes après redémarrage)
// 2) contenu des messages envoyés (indispensable à Baileys pour déchiffrer
//    les votes de sondage et renvoyer un message si le destinataire le redemande)
function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'), BufferJSON.reviver);
  } catch {
    return fallback;
  }
}
function makeStore(file, max) {
  const map = new Map(loadJson(file, []));
  let timer = null;
  const save = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        fs.mkdirSync(TOKENS_DIR, { recursive: true });
        fs.writeFileSync(file + '.tmp', JSON.stringify([...map], BufferJSON.replacer));
        fs.renameSync(file + '.tmp', file);
      } catch (err) {
        console.error('[bot] sauvegarde', path.basename(file), 'échouée:', err.message);
      }
    }, 2000);
  };
  return {
    get: (k) => map.get(k),
    set(k, v) {
      while (map.size >= max) map.delete(map.keys().next().value);
      map.set(k, v);
      save();
    },
  };
}
const sentIds = makeStore(path.join(TOKENS_DIR, 'sent-map.json'), 5000); // waId → notre id
const sentMsgs = makeStore(path.join(TOKENS_DIR, 'sent-messages.json'), 1000); // waId → proto.Message
const sentKeys = makeStore(path.join(TOKENS_DIR, 'sent-keys.json'), 5000); // notre id → clé WhatsApp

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
  pairingCode = null;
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

// ─────────────────────────── Adresses ───────────────────────────────────────
/** "336…@c.us" (format wppconnect, stocké par le site) → "336…@s.whatsapp.net". */
function toJid(to) {
  const t = String(to).trim();
  if (t.endsWith('@g.us') || t.endsWith('@s.whatsapp.net') || t.endsWith('@lid')) return t;
  const digits = t.replace(/@c\.us$/, '').replace(/\D/g, '');
  return `${digits}@s.whatsapp.net`;
}
/** jid → "<chiffres>@c.us" (format attendu par le site), LID résolu si possible. */
async function toSiteAddress(jid) {
  let j = jidNormalizedUser(jid || '');
  if (isLidUser(j)) {
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID(j);
      if (pn) j = jidNormalizedUser(pn);
    } catch {
      // on garde le LID
    }
  }
  return j.replace(/@s\.whatsapp\.net$/, '@c.us');
}

// ─────────────────────────── Connexion WhatsApp ─────────────────────────────
async function start() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch {
    // version intégrée à la bibliothèque
  }

  sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, logger) },
    logger,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false, // le téléphone continue de recevoir les notifications
    syncFullHistory: false,
    getMessage: async (key) => sentMsgs.get(key.id),
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    if (u.qr) {
      lastQr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
      lastQrAt = new Date().toISOString();
      state = 'QR';
      console.log('QR CODE (scanner avec WhatsApp, ou depuis la page « WhatsApp » du site) :');
      console.log(await QRCode.toString(u.qr, { type: 'terminal', small: true }));
      markDisconnected('qr');
    }
    if (u.connection === 'open') {
      state = 'CONNECTED';
      console.log('WhatsApp prêt');
      markConnected();
    } else if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      state = `CLOSED_${code ?? 'UNKNOWN'}`;
      if (code === DisconnectReason.loggedOut) {
        // Appareil délié depuis le téléphone : on efface la session et on
        // repart sur un nouveau QR.
        console.log('Appareil délié → nouvelle session (QR à scanner)');
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        markDisconnected('loggedOut');
        setTimeout(start, 2000);
      } else if (code === DisconnectReason.connectionReplaced) {
        console.log('Session ouverte ailleurs (même identifiants) : arrêt des reconnexions.');
        markDisconnected('replaced');
      } else {
        // Coupure réseau, redémarrage demandé par WhatsApp (515), etc.
        console.log(`Connexion fermée (${code ?? '?'}) → reconnexion`);
        if (code !== DisconnectReason.restartRequired) markDisconnected(String(code ?? 'close'));
        setTimeout(start, code === DisconnectReason.restartRequired ? 500 : 5000);
      }
    }
  });

  // Accusés : status 2 serveur → 3 reçu → 4 lu → 5 écouté (= ack 1..4 côté site).
  sock.ev.on('messages.update', async (updates) => {
    for (const { key, update } of updates) {
      const ourId = sentIds.get(key.id);
      if (!ourId) continue;
      if (typeof update.status === 'number' && update.status >= 2) {
        postToSite('/api/ack', { id: ourId, ack: update.status - 1 });
      }
      if (update.pollUpdates?.length) {
        const pollMessage = sentMsgs.get(key.id);
        if (!pollMessage) continue;
        for (const pu of update.pollUpdates) {
          const agg = getAggregateVotesInPollMessage({ message: pollMessage, pollUpdates: [pu] });
          const options = agg.filter((o) => o.voters.length > 0).map((o) => o.name);
          const voterJid = pu.pollUpdateMessageKey?.participant || pu.pollUpdateMessageKey?.remoteJid;
          postToSite('/api/poll-vote', { id: ourId, voter: await toSiteAddress(voterJid), options });
        }
      }
    }
  });
}

start().catch((err) => {
  console.error('Erreur WhatsApp:', err);
  state = 'ERROR';
});

// ─────────────────────────── Auth HTTP ──────────────────────────────────────
if (!BOT_API_KEY) {
  console.warn('[bot] ⚠️  BOT_API_KEY non défini : /send est ouvert à quiconque atteint le port.');
}
function requireKey(req, res, next) {
  if (!BOT_API_KEY) return next();
  const given = Buffer.from(String(req.get('x-api-key') || ''));
  const expected = Buffer.from(BOT_API_KEY);
  if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return next();
  return res.status(401).json({ ok: false, error: 'Unauthorized' });
}
const isReady = () => sock !== null && connected === true;

// ─────────────────────────── File d'envoi ───────────────────────────────────
// Un envoi à la fois + délai aléatoire entre deux envois (anti-bannissement).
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
  chain = run.catch(() => {});
  return run;
}

async function fetchAttachment(url, fallbackFilename) {
  const response = await fetch(url, { headers: { 'X-API-Key': SITE_API_KEY } });
  if (!response.ok) throw new Error(`fetch ${response.status} ${response.statusText}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const mimetype = (response.headers.get('content-type') || 'application/octet-stream').split(';')[0];
  const fileName =
    fallbackFilename || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'fichier');
  return { buffer, mimetype, fileName };
}

const truthy = (v) => v === true || v === 1 || ['TRUE', 'true', '1', 'on'].includes(v);
const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

async function doSend(body) {
  const jid = toJid(body.to);
  const { message, attachment_url, attachment_filename, type, poll_options, poll_multi } = body;

  if (type === 'poll') {
    const values = (Array.isArray(poll_options) ? poll_options : String(poll_options || '').split('|'))
      .map((o) => String(o).trim())
      .filter(Boolean);
    if (!message || values.length < 2) throw badRequest('Sondage invalide (question + 2 choix minimum)');
    // selectableCount 0 = plusieurs réponses possibles, 1 = une seule.
    return sock.sendMessage(jid, {
      poll: { name: message, values, selectableCount: truthy(poll_multi) ? 0 : 1 },
    });
  }

  if (attachment_url) {
    const { buffer, mimetype, fileName } = await fetchAttachment(attachment_url, attachment_filename);
    const caption = message || undefined;
    if (mimetype.startsWith('image/') && !/heic|heif/.test(mimetype)) {
      return sock.sendMessage(jid, { image: buffer, mimetype, caption });
    }
    if (mimetype.startsWith('video/')) {
      return sock.sendMessage(jid, { video: buffer, mimetype, caption });
    }
    if (mimetype.startsWith('audio/')) {
      // Note vocale si OGG/Opus, sinon fichier audio classique.
      const r = await sock.sendMessage(jid, { audio: buffer, mimetype, ptt: /ogg|opus/.test(mimetype) });
      if (caption) await sock.sendMessage(jid, { text: caption });
      return r;
    }
    return sock.sendMessage(jid, { document: buffer, mimetype, fileName, caption });
  }

  if (!message) throw badRequest('Ni "message" ni "attachment_url" fourni');
  if (TYPING) {
    try {
      await sock.sendPresenceUpdate('composing', jid);
      await sleep(1000 + Math.random() * 2000);
      await sock.sendPresenceUpdate('paused', jid);
    } catch {
      // non bloquant
    }
  }
  return sock.sendMessage(jid, { text: message });
}

// ─────────────────────────── Routes ─────────────────────────────────────────
const app = express();
app.use(express.json({ limit: '20mb' }));

app.post('/send', requireKey, async (req, res) => {
  if (!isReady()) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  if (!req.body?.to) return res.status(400).json({ ok: false, error: 'Champ "to" manquant' });
  try {
    const sent = await enqueue(() => doSend(req.body));
    const waId = sent?.key?.id;
    if (waId) {
      if (req.body.id) {
        sentIds.set(waId, String(req.body.id));
        sentKeys.set(String(req.body.id), {
          remoteJid: sent.key.remoteJid,
          id: waId,
          fromMe: true,
        });
      }
      if (sent.message) sentMsgs.set(waId, sent.message);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Erreur envoi:', err);
    res.status(err.status || 500).json({ ok: false, error: err.message || String(err) });
  }
});

// Supprimer « pour tout le monde » un message envoyé (WhatsApp l'autorise ~2 jours).
app.post('/delete', requireKey, async (req, res) => {
  if (!isReady()) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  const key = sentKeys.get(String(req.body?.id || ''));
  if (!key) return res.status(404).json({ ok: false, error: 'Message inconnu du bot (envoyé avant la mise à jour ?)' });
  try {
    await sock.sendMessage(key.remoteJid, { delete: key });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

// Modifier le texte d'un message envoyé (WhatsApp l'autorise 15 minutes).
app.post('/edit', requireKey, async (req, res) => {
  if (!isReady()) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  const key = sentKeys.get(String(req.body?.id || ''));
  const text = String(req.body?.message || '').trim();
  if (!key) return res.status(404).json({ ok: false, error: 'Message inconnu du bot (envoyé avant la mise à jour ?)' });
  if (!text) return res.status(400).json({ ok: false, error: 'Texte vide' });
  try {
    await sock.sendMessage(key.remoteJid, { text, edit: key });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.get('/status', requireKey, (_req, res) => {
  res.json({ ready: isReady(), state, qr: lastQr, qrAt: lastQrAt, pairingCode, queue: queued });
});

app.get('/groups', requireKey, async (_req, res) => {
  if (!isReady()) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  try {
    const all = await sock.groupFetchAllParticipating();
    res.json(
      Object.values(all)
        .filter((g) => isJidGroup(g.id))
        .map((g) => ({ id: g.id, name: g.subject || g.id, participants: g.participants?.length ?? null }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
    );
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

// Code d'appairage : sur le téléphone, Appareils connectés → Connecter un
// appareil → « Connecter avec un numéro de téléphone », puis saisir le code.
app.post('/pair', requireKey, async (req, res) => {
  if (!sock) return res.status(503).json({ ok: false, error: 'Bot en cours de démarrage' });
  if (isReady()) return res.status(400).json({ ok: false, error: 'Déjà connecté' });
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  if (phone.length < 8) return res.status(400).json({ ok: false, error: 'Numéro invalide' });
  try {
    pairingCode = await sock.requestPairingCode(phone);
    res.json({ ok: true, code: pairingCode });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || String(err) });
  }
});

app.post('/logout', requireKey, async (_req, res) => {
  try {
    await sock?.logout();
  } catch {
    // la fermeture déclenche une nouvelle session (QR) via connection.update
  }
  res.json({ ok: true });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, ready: isReady(), state });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Webhook actif sur le port ${PORT}`);
});
