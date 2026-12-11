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
//   GET  /groups/:jid/participants → membres d'un groupe (relances)
//
// /send accepte aussi : type "contact" (fiche contact du bot, contact_name, message = mot d'accompagnement),
// type "event" (event_start, event_end, event_location,
// event_description), mention_all (groupe), mentions (liste d'adresses).
//
// Événements renvoyés au site (SITE_URL + SITE_API_KEY) :
//   POST /api/ack        { id, ack }              1 envoyé · 2 reçu · 3 lu · 4 écouté
//   POST /api/poll-vote  { id, voter, options }   votes de sondage
//   POST /api/bot-event  { type: "connected"|"disconnected", state, reason }
//   POST /api/incoming   messages reçus (réponses citées, messages privés)
//   POST /api/receipt    { id, participant, read, delivered } accusés par membre (groupes)
//
// Variables : PORT, BOT_API_KEY, SITE_URL, SITE_API_KEY, TOKENS_DIR,
//             SEND_DELAY_MIN, SEND_DELAY_MAX, TYPING (voir .env.production.example)

import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  fetchLatestBaileysVersion,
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
          const options = decodePollVote(pollMessage, pu.vote);
          const voterJid = pu.pollUpdateMessageKey?.participant || pu.pollUpdateMessageKey?.remoteJid;
          postToSite('/api/poll-vote', { id: ourId, voter: await toSiteAddress(voterJid), options });
        }
      }
      // Réponses à un événement : GOING / NOT_GOING / MAYBE (relayées comme
      // des « votes » pour réutiliser l'affichage des résultats du site).
      if (update.eventResponses?.length) {
        for (const er of update.eventResponses) {
          const raw = er.response?.response ?? er.eventResponse;
          const code =
            typeof raw === 'number' ? ['UNKNOWN', 'GOING', 'NOT_GOING', 'MAYBE'][raw] : String(raw || '');
          const label = EVENT_LABELS[code];
          const k = er.eventResponseMessageKey || {};
          const voterJid = k.participant || k.remoteJid;
          postToSite('/api/poll-vote', {
            id: ourId,
            voter: await toSiteAddress(voterJid),
            options: label ? [label] : [],
          });
        }
      }
    }
  });

  // Accusés par participant (groupes surtout) : qui a reçu / lu nos messages.
  sock.ev.on('message-receipt.update', async (updates) => {
    for (const { key, receipt } of updates) {
      try {
        const ourId = sentIds.get(key.id);
        if (!ourId || !receipt?.userJid) continue;
        postToSite('/api/receipt', {
          id: ourId,
          participant: await toSiteAddress(receipt.userJid),
          read: !!(receipt.readTimestamp || receipt.playedTimestamp),
          delivered: !!receipt.receiptTimestamp,
        });
      } catch (err) {
        console.error('[bot] accusé illisible:', err.message || err);
      }
    }
  });

  // Messages reçus : réponses aux messages du bot (citation) et messages
  // privés → boîte de réception du site.
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        if (!m.message || m.key.fromMe) continue;
        const chat = m.key.remoteJid || '';
        if (chat === 'status@broadcast' || chat.endsWith('@newsletter')) continue;
        const c = m.message;
        const inner = c.ephemeralMessage?.message || c.viewOnceMessage?.message || c;
        const text =
          inner.conversation ||
          inner.extendedTextMessage?.text ||
          inner.imageMessage?.caption ||
          inner.videoMessage?.caption ||
          inner.documentMessage?.caption ||
          (inner.imageMessage ? '📷 Photo' : '') ||
          (inner.videoMessage ? '🎥 Vidéo' : '') ||
          (inner.audioMessage ? '🎤 Message vocal' : '') ||
          (inner.documentMessage ? `📎 ${inner.documentMessage.fileName || 'Document'}` : '') ||
          (inner.stickerMessage ? 'Autocollant' : '') ||
          (inner.locationMessage ? '📍 Position' : '') ||
          (inner.contactMessage ? '👤 Contact' : '');
        if (!text) continue; // votes, réactions, messages techniques…
        const ctx =
          inner.extendedTextMessage?.contextInfo ||
          inner.imageMessage?.contextInfo ||
          inner.videoMessage?.contextInfo ||
          inner.audioMessage?.contextInfo ||
          inner.documentMessage?.contextInfo;
        const replyTo = ctx?.stanzaId ? sentIds.get(ctx.stanzaId) : undefined;
        const isGroup = isJidGroup(chat);
        // Dans un groupe, on ne garde que les réponses (citations) à nos messages.
        if (isGroup && !replyTo) continue;
        let chatName = '';
        if (isGroup) {
          try {
            chatName = (await sock.groupMetadata(chat)).subject || '';
          } catch {
            // ignore
          }
        }
        postToSite('/api/incoming', {
          wa_id: m.key.id,
          from: await toSiteAddress(m.key.participant || chat),
          push_name: m.pushName || '',
          chat: isGroup ? chat : await toSiteAddress(chat),
          chat_name: chatName,
          text,
          reply_to: replyTo || null,
          at: new Date(Number(m.messageTimestamp || Date.now() / 1000) * 1000).toISOString(),
        });
      } catch (err) {
        console.error('[bot] message reçu illisible:', err.message || err);
      }
    }
  });
}

/**
 * Choix cochés d'un vote → noms des options. WhatsApp envoie le SHA-256 de
 * chaque option ; on compare en hexadécimal (les octets peuvent arriver en
 * Uint8Array, que getAggregateVotesInPollMessage de Baileys ne reconnaît pas
 * et classe en « Unknown »).
 */
function decodePollVote(pollMessage, vote) {
  const m = pollMessage || {};
  const opts =
    m.pollCreationMessage?.options ||
    m.pollCreationMessageV2?.options ||
    m.pollCreationMessageV3?.options ||
    m.pollCreationMessageV5?.options ||
    [];
  const toHex = (x) => {
    if (!x) return '';
    if (typeof x === 'string') return /^[0-9a-f]{64}$/i.test(x) ? x.toLowerCase() : Buffer.from(x, 'base64').toString('hex');
    if (x.type === 'Buffer' && Array.isArray(x.data)) return Buffer.from(x.data).toString('hex');
    if (Array.isArray(x)) return Buffer.from(x).toString('hex');
    return Buffer.from(x.buffer ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : x).toString('hex');
  };
  const selected = new Set((vote?.selectedOptions || []).map(toHex));
  return opts
    .map((o) => o.optionName || '')
    .filter((name) => selected.has(crypto.createHash('sha256').update(Buffer.from(name)).digest('hex')));
}

const EVENT_LABELS = { GOING: "J'y vais", NOT_GOING: "Je n'y vais pas", MAYBE: 'Peut-être' };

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

/** Numéro (chiffres) et nom de profil du compte du bot. */
function botIdentity() {
  const id = jidNormalizedUser(sock?.user?.id || '');
  return { number: id.split('@')[0].split(':')[0].replace(/\D/g, ''), name: sock?.user?.name || sock?.user?.verifiedName || '' };
}

/** Participants d'un groupe (jid tel que vu par WhatsApp, souvent un LID). */
async function groupParticipants(jid) {
  const meta = await sock.groupMetadata(jid);
  return (meta.participants || []).map((p) => p.id);
}

/** Date locale "YYYY-MM-DDTHH:MM" (heure de Paris, TZ du conteneur). */
function parseLocalDate(v) {
  if (!v) return undefined;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
}

async function doSend(body) {
  const jid = toJid(body.to);
  const { message, attachment_url, attachment_filename, type, poll_options, poll_multi } = body;

  // Mentions : « tout le monde » (groupe) ou liste explicite (relances).
  // Mentions invisibles : chacun reçoit une notification, sans @… dans le texte.
  let mentions;
  if (isJidGroup(jid) && truthy(body.mention_all)) {
    mentions = await groupParticipants(jid);
  } else if (Array.isArray(body.mentions) && body.mentions.length) {
    mentions = body.mentions.map((m) => toJid(m));
  }
  const withMentions = (content) => (mentions ? { ...content, mentions } : content);

  if (type === 'contact') {
    // Fiche contact du bot (vCard) : un tap sur « Ajouter aux contacts » et
    // le destinataire voit le nom au lieu du numéro.
    const me = botIdentity();
    if (!me.number) throw badRequest('Numéro du bot inconnu (WhatsApp non connecté ?)');
    const name = String(body.contact_name || me.name || 'Bot').replace(/[\r\n;]/g, ' ').trim();
    const vcard = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${name}`,
      `ORG:${name};`,
      `TEL;type=CELL;type=VOICE;waid=${me.number}:+${me.number}`,
      'END:VCARD',
    ].join('\n');
    if (message) {
      await sock.sendMessage(jid, withMentions({ text: message }));
      await sleep(800 + Math.random() * 1200);
    }
    return sock.sendMessage(jid, { contacts: { displayName: name, contacts: [{ vcard }] } });
  }

  if (type === 'event') {
    const startDate = parseLocalDate(body.event_start);
    if (!message || !startDate) throw badRequest('Événement invalide (titre + date de début)');
    const endDate = parseLocalDate(body.event_end);
    return sock.sendMessage(jid, {
      event: {
        name: message,
        ...(body.event_description ? { description: String(body.event_description) } : {}),
        startDate,
        ...(endDate ? { endDate } : {}),
        ...(body.event_location ? { location: { name: String(body.event_location) } } : {}),
        extraGuestsAllowed: false,
      },
    });
  }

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
      return sock.sendMessage(jid, withMentions({ image: buffer, mimetype, caption }));
    }
    if (mimetype.startsWith('video/')) {
      return sock.sendMessage(jid, withMentions({ video: buffer, mimetype, caption }));
    }
    if (mimetype.startsWith('audio/')) {
      // Note vocale si OGG/Opus, sinon fichier audio classique.
      const r = await sock.sendMessage(jid, { audio: buffer, mimetype, ptt: /ogg|opus/.test(mimetype) });
      if (caption) await sock.sendMessage(jid, withMentions({ text: caption }));
      return r;
    }
    return sock.sendMessage(jid, withMentions({ document: buffer, mimetype, fileName, caption }));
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
  return sock.sendMessage(jid, withMentions({ text: message }));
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
  res.json({
    ready: isReady(),
    state,
    qr: lastQr,
    qrAt: lastQrAt,
    pairingCode,
    queue: queued,
    ...(isReady() ? { me: botIdentity() } : {}),
  });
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

// Participants d'un groupe → { jid, address } (address = "<numéro>@c.us" si connu).
app.get('/groups/:jid/participants', requireKey, async (req, res) => {
  if (!isReady()) return res.status(503).json({ ok: false, error: 'WhatsApp non prêt' });
  try {
    const ids = await groupParticipants(req.params.jid);
    const me = jidNormalizedUser(sock.user?.id || '');
    const meLid = jidNormalizedUser(sock.user?.lid || '');
    const out = [];
    for (const id of ids) {
      const n = jidNormalizedUser(id);
      if (n === me || n === meLid) continue; // pas le bot lui-même
      out.push({ jid: id, address: await toSiteAddress(id) });
    }
    res.json(out);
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
