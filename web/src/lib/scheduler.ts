// Envoi des messages programmés par le site lui-même (STORAGE=sqlite) —
// remplace le workflow n8n « WhatsApp Web Automatisé » + Google Sheets.
//
// Toutes les 30 s : messages non envoyés, non en pause, sans erreur, dont
// l'heure est passée (rattrapage limité à 7 jours, comme l'ancien workflow)
// → POST /send au bot, un par un (le bot espace lui-même les envois).
//
// Échecs :
//   - bot injoignable / pas prêt (503) → on réessaie au prochain passage,
//     sans compter de tentative (le bot est en cours de reconnexion) ;
//   - autre erreur → tentative comptée ; au bout de MAX_ATTEMPTS le message
//     passe en erreur (visible sur le site, bouton « Réessayer ») + alerte.

import { randomUUID } from "node:crypto"
import { botSendNow, getBotBase, getGroupParticipants } from "./bot"
import { nextOccurrence } from "./recurrence"
import { hasPersonalizationTokens, personalizeMessage } from "./personalize"
import { digitsOnly } from "./phone"
import type { ScheduledMessage } from "./types"
import { fetchSheetMessages, fetchSheetRecipients } from "./data"
import { getPollVotesMap, getSetting, setSetting } from "./db"
import { nowLocalDateTime } from "./datetime"
import { logAudit } from "./audit"
import { sendPush } from "./push"
import { broadcast } from "./sse-bus"
import {
  isSqliteStorage,
  storeCountMessages,
  storeCountRecipients,
  storeDueMessages,
  storeDueReminders,
  storeMarkReminderDone,
  storeInsertMessage,
  storeMarkFailure,
  storeMarkSent,
  storeListRecipients,
  storeSetError,
  storeUpsertRecipient,
} from "./store"

const TICK_MS = 30_000
const MAX_ATTEMPTS = 3
const CATCH_UP_DAYS = 7

declare global {
  var __schedulerTimer: ReturnType<typeof setInterval> | undefined
  var __schedulerRunning: boolean | undefined
}

// ---------------------------------------------------------------- import Sheet

export type ImportReport = {
  messages: number
  messagesSkipped: number
  recipients: number
}

/**
 * Copie le Google Sheet (via les webhooks n8n GET /messages et /recipients)
 * dans SQLite. Idempotent : un message déjà présent (même id) n'est pas
 * modifié ; un contact existant est simplement renommé si besoin.
 */
export async function importFromSheet(): Promise<ImportReport> {
  const [messages, recipients] = await Promise.all([
    fetchSheetMessages(),
    fetchSheetRecipients(),
  ])
  let inserted = 0
  for (const m of messages) {
    if (storeInsertMessage(m)) inserted++
  }
  for (const r of recipients) storeUpsertRecipient(r)
  return {
    messages: inserted,
    messagesSkipped: messages.length - inserted,
    recipients: recipients.length,
  }
}

/** Import automatique au 1er démarrage en mode SQLite (base vide). */
async function autoImportOnce(): Promise<void> {
  if (getSetting("sheet_import_done")) return
  if (!process.env.N8N_WEBHOOK_BASE?.trim()) {
    setSetting("sheet_import_done", "skipped (pas de N8N_WEBHOOK_BASE)")
    return
  }
  if (storeCountMessages() > 0 || storeCountRecipients() > 0) {
    setSetting("sheet_import_done", "skipped (base non vide)")
    return
  }
  const report = await importFromSheet()
  setSetting(
    "sheet_import_done",
    `le ${nowLocalDateTime()} — ${report.messages} message(s), ${report.recipients} contact(s)`
  )
  console.log("[scheduler] import Google Sheets →", report)
  logAudit({ username: "system", action: "import_messages", details: { source: "google_sheet", ...report } })
}

// ---------------------------------------------------------------- envoi

function minDate(): string {
  const d = new Date()
  d.setDate(d.getDate() - CATCH_UP_DAYS)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** "33612345678" → "33612345678@c.us" ; les adresses complètes restent telles quelles. */
function toChatId(dest: string): string {
  const t = dest.trim()
  return t.includes("@") ? t : `${t.replace(/\D/g, "")}@c.us`
}

function isTransient(error: string): boolean {
  return /non prêt|HTTP 503|Unauthorized|HTTP 401|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|aborted|timeout|Bot non configuré/i.test(
    error
  )
}

export async function runSchedulerTick(): Promise<void> {
  if (!isSqliteStorage() || !getBotBase()) return
  if (globalThis.__schedulerRunning) return // un passage à la fois
  globalThis.__schedulerRunning = true
  try {
    await watchBot()
    await autoImportOnce()
    const now = nowLocalDateTime().slice(0, 16) // "YYYY-MM-DD HH:MM"
    const due = storeDueMessages(now, minDate())
    for (const m of due) {
      const r = await botSendNow({
        id: m.id,
        to: toChatId(m.destinataire),
        message: m.message,
        ...(m.mention_all ? { mention_all: true } : {}),
        ...(m.type === "poll"
          ? { type: "poll" as const, poll_options: m.poll_options, poll_multi: m.poll_multi }
          : m.type === "contact"
            ? { type: "contact" as const, contact_name: m.contact_name }
          : m.type === "event"
            ? {
                type: "event" as const,
                event_start: m.event_start,
                event_end: m.event_end,
                event_location: m.event_location,
                event_description: m.event_description,
              }
            : {
                ...(m.attachment_url ? { attachment_url: m.attachment_url } : {}),
                ...(m.attachment_filename ? { attachment_filename: m.attachment_filename } : {}),
              }),
      })
      if (r.ok) {
        storeMarkSent(m.id)
        if (m.serie_recur) scheduleNextOccurrence(m)
        broadcast({
          type: "message_sent",
          id: m.id,
          destinataire: m.destinataire,
          date_envoi: m.date_envoi,
        })
        continue
      }
      if (isTransient(r.error)) {
        // Bot indisponible : inutile d'insister sur les suivants ce passage-ci.
        console.warn("[scheduler] bot indisponible, nouvel essai au prochain passage:", r.error)
        break
      }
      const attempts = storeMarkFailure(m.id)
      if (attempts >= MAX_ATTEMPTS) {
        storeSetError(m.id, r.error)
        console.error(`[scheduler] échec définitif ${m.id}:`, r.error)
        await alertFailure(m.destinataire, m.date_envoi, r.error)
      } else {
        console.warn(`[scheduler] échec ${attempts}/${MAX_ATTEMPTS} ${m.id}:`, r.error)
      }
    }
    await runReminders()
  } catch (err) {
    console.error("[scheduler] passage en erreur:", err)
  } finally {
    globalThis.__schedulerRunning = false
  }
}

async function alertFailure(dest: string, date: string, error: string): Promise<void> {
  await sendPush({
    title: "❌ Message WhatsApp non envoyé",
    body: `Destinataire ${dest} (prévu le ${date}) : ${error}`,
    url: "/messages",
    tag: "send-failure",
  }).catch(() => 0)
}

// ---------------------------------------------------------------- surveillance du bot

/**
 * Si le conteneur du bot est arrêté / planté, il ne peut pas prévenir lui-même
 * (pas de /api/bot-event) : le site vérifie son /health à chaque passage et
 * envoie une notification push après ~3 min d'indisponibilité, puis au retour.
 */
declare global {
  var __botWatch: { fails: number; alerted: boolean } | undefined
}

export function botReachableState(): "ok" | "down" | "unknown" {
  const w = globalThis.__botWatch
  if (!w) return "unknown"
  return w.alerted ? "down" : "ok"
}

async function watchBot(): Promise<void> {
  const base = getBotBase()
  if (!base) return
  const w = (globalThis.__botWatch ??= { fails: 0, alerted: false })
  let ok = false
  try {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 5000)
    const res = await fetch(`${base}/health`, { signal: controller.signal, cache: "no-store" })
    clearTimeout(t)
    ok = res.ok
  } catch {
    ok = false
  }
  if (ok) {
    if (w.alerted) {
      await sendPush({
        title: "✅ Bot WhatsApp de nouveau joignable",
        body: "Le conteneur du bot répond à nouveau.",
        url: "/whatsapp",
        tag: "bot-status",
      }).catch(() => 0)
    }
    w.fails = 0
    w.alerted = false
    return
  }
  w.fails++
  // 6 échecs d'affilée (≈ 3 min, un passage toutes les 30 s) : on ignore les
  // redémarrages rapides du conteneur.
  if (w.fails >= 6 && !w.alerted) {
    w.alerted = true
    console.error("[scheduler] bot injoignable depuis ~3 min")
    await sendPush({
      title: "⚠️ Bot WhatsApp injoignable",
      body: "Le conteneur du bot ne répond plus : aucun message ne peut partir. Vérifie-le sur le serveur.",
      url: "/whatsapp",
      tag: "bot-status",
    }).catch(() => 0)
  }
}

// ---------------------------------------------------------------- séries sans fin

/**
 * Série « sans fin » : quand une occurrence part, on crée la suivante (même
 * destinataire, même contenu, variables recalculées pour la nouvelle date).
 * Supprimer ou mettre en pause l'occurrence à venir arrête la série.
 */
function scheduleNextOccurrence(m: ScheduledMessage): void {
  const rule = m.serie_recur!
  const today = nowLocalDateTime().slice(0, 10)
  // Après une longue coupure, on saute directement à la prochaine date future.
  let next = nextOccurrence(m.date_envoi, rule)
  for (let i = 0; next < today && i < 400; i++) next = nextOccurrence(next, rule)
  const source = m.serie_source ?? m.message
  let text = source
  if (hasPersonalizationTokens(source)) {
    const nom = m.destinataire.endsWith("@g.us")
      ? ""
      : storeListRecipients().find((c) => digitsOnly(c.numero) === digitsOnly(m.destinataire))?.nom ?? ""
    text = personalizeMessage(source, { nom, numero: m.destinataire, date: next })
  }
  const id = randomUUID()
  storeInsertMessage({
    id,
    date_envoi: next,
    heure_envoi: m.heure_envoi,
    destinataire: m.destinataire,
    message: text,
    cree_par: m.cree_par,
    cree_le: nowLocalDateTime(),
    ...(m.attachment_url ? { attachment_url: m.attachment_url } : {}),
    ...(m.attachment_filename ? { attachment_filename: m.attachment_filename } : {}),
    type: m.type,
    ...(m.poll_options ? { poll_options: m.poll_options, poll_multi: m.poll_multi } : {}),
    ...(m.mention_all ? { mention_all: true } : {}),
    ...(m.relance_heures ? { relance_heures: m.relance_heures } : {}),
    serie_recur: rule,
    serie_source: source,
    ...(m.question_rapide
      ? { question_rapide: true, groupe_envoi: randomUUID(), notify_votes: m.notify_votes }
      : {}),
  })
  logAudit({
    username: "system",
    action: "create_message",
    target: id,
    details: { serie: rule, date_envoi: next, destinataire: m.destinataire },
  })
}

// ---------------------------------------------------------------- relances

/**
 * Relance des non-répondants d'un sondage / événement, N heures après l'envoi :
 *   - groupe : UN message dans le groupe qui notifie (mention invisible)
 *     uniquement ceux qui n'ont pas répondu ;
 *   - contact : un petit rappel en privé s'il n'a pas répondu.
 */
async function runReminders(): Promise<void> {
  const due = storeDueReminders(nowLocalDateTime())
  if (due.length === 0) return
  const votes = getPollVotesMap()
  for (const m of due) {
    const voters = new Set((votes[m.id] ?? []).map((v) => v.voter.replace(/\D/g, "")))
    const what = m.type === "event" ? "l'événement" : "le sondage"
    let r: { ok: true } | { ok: false; error: string }
    if (m.destinataire.endsWith("@g.us")) {
      const members = await getGroupParticipants(m.destinataire)
      if (!members) continue // bot indisponible : on réessaiera
      const missing = members.filter((p) => !voters.has(p.address.replace(/\D/g, "")))
      if (missing.length === 0) {
        storeMarkReminderDone(m.id)
        continue
      }
      r = await botSendNow({
        to: m.destinataire,
        message: `🔔 Rappel : ${missing.length} personne${missing.length > 1 ? "s n'ont" : " n'a"} pas encore répondu à ${what} « ${m.message} ». Merci de répondre 🙏`,
        mentions: missing.map((p) => p.jid),
      })
    } else {
      if (voters.has(m.destinataire.replace(/\D/g, ""))) {
        storeMarkReminderDone(m.id)
        continue
      }
      r = await botSendNow({
        to: toChatId(m.destinataire),
        message: `🔔 Petit rappel : peux-tu répondre à ${what} « ${m.message} » ? Merci 🙏`,
      })
    }
    if (r.ok || !isTransient(r.error)) {
      storeMarkReminderDone(m.id)
      logAudit({
        username: "system",
        action: "update_message",
        target: m.id,
        details: { relance: r.ok ? "envoyée" : `échec : ${r.error}` },
      })
    }
  }
}

export function startScheduler(): void {
  if (globalThis.__schedulerTimer) return
  if (!isSqliteStorage()) {
    console.log("[scheduler] STORAGE≠sqlite : envoi assuré par n8n / Google Sheets")
    return
  }
  console.log("[scheduler] envoi des messages par le site (STORAGE=sqlite)")
  setTimeout(() => void runSchedulerTick(), 10_000)
  globalThis.__schedulerTimer = setInterval(() => void runSchedulerTick(), TICK_MS)
}
