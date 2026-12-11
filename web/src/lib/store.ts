// Stockage local (SQLite) des messages programmés et des destinataires —
// remplace Google Sheets quand STORAGE=sqlite.
//
// Les fonctions publiques de lib/data.ts aiguillent vers ce module ou vers
// les webhooks n8n selon le mode. Le reste du site ne voit pas la différence.

import { getDb } from "./db"
import { nowLocalDateTime } from "./datetime"
import { isRecurRule } from "./recurrence"
import { digitsOnly } from "./phone"
import type { IncomingMessage, Recipient, ScheduledMessage } from "./types"

export function isSqliteStorage(): boolean {
  return (process.env.STORAGE ?? "").trim().toLowerCase() === "sqlite"
}

let migrated = false
function db() {
  const d = getDb()
  if (!migrated) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        date_envoi TEXT NOT NULL,
        heure_envoi TEXT NOT NULL DEFAULT '10:00',
        destinataire TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        envoye INTEGER NOT NULL DEFAULT 0,
        envoye_le TEXT,
        cree_par TEXT NOT NULL DEFAULT '',
        cree_le TEXT NOT NULL DEFAULT '',
        attachment_url TEXT,
        attachment_filename TEXT,
        erreur TEXT,
        pause INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'text',
        poll_options TEXT,
        poll_multi INTEGER NOT NULL DEFAULT 0,
        tentatives INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_messages_due
        ON messages(envoye, date_envoi, heure_envoi);

      CREATE TABLE IF NOT EXISTS recipients (
        numero TEXT PRIMARY KEY,
        nom TEXT NOT NULL
      );
    `)
    const cols = (d.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map(
      (c) => c.name
    )
    if (!cols.includes("supprime")) {
      d.exec("ALTER TABLE messages ADD COLUMN supprime INTEGER NOT NULL DEFAULT 0")
    }
    for (const [col, ddl] of [
      ["event_start", "TEXT"],
      ["event_end", "TEXT"],
      ["event_location", "TEXT"],
      ["event_description", "TEXT"],
      ["mention_all", "INTEGER NOT NULL DEFAULT 0"],
      ["relance_heures", "INTEGER"],
      ["relance_faite", "INTEGER NOT NULL DEFAULT 0"],
      ["serie_recur", "TEXT"],
      ["serie_source", "TEXT"],
      ["groupe_envoi", "TEXT"],
      ["question_rapide", "INTEGER NOT NULL DEFAULT 0"],
      ["notify_votes", "INTEGER NOT NULL DEFAULT 0"],
      ["contact_name", "TEXT"],
    ] as const) {
      if (!cols.includes(col)) d.exec(`ALTER TABLE messages ADD COLUMN ${col} ${ddl}`)
    }
    d.exec(`
      CREATE TABLE IF NOT EXISTS incoming_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wa_id TEXT UNIQUE,
        from_addr TEXT NOT NULL,
        push_name TEXT NOT NULL DEFAULT '',
        chat TEXT NOT NULL,
        chat_name TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        reply_to TEXT,
        received_at TEXT NOT NULL,
        lu INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_incoming_received ON incoming_messages(received_at DESC);
    `)
    const inCols = (
      d.prepare("PRAGMA table_info(incoming_messages)").all() as { name: string }[]
    ).map((c) => c.name)
    if (!inCols.includes("direction")) {
      // 'in' = reçu, 'out' = réponse envoyée depuis le site
      d.exec("ALTER TABLE incoming_messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'in'")
    }
    if (!inCols.includes("sent_by")) {
      d.exec("ALTER TABLE incoming_messages ADD COLUMN sent_by TEXT")
    }
    if (!cols.includes("test")) {
      d.exec("ALTER TABLE messages ADD COLUMN test INTEGER NOT NULL DEFAULT 0")
    }
    if (!cols.includes("modifie")) {
      d.exec("ALTER TABLE messages ADD COLUMN modifie INTEGER NOT NULL DEFAULT 0")
    }
    migrated = true
  }
  return d
}

// ---------------------------------------------------------------- messages

type MessageRow = {
  id: string
  date_envoi: string
  heure_envoi: string
  destinataire: string
  message: string
  envoye: number
  envoye_le: string | null
  cree_par: string
  cree_le: string
  attachment_url: string | null
  attachment_filename: string | null
  erreur: string | null
  pause: number
  type: string
  poll_options: string | null
  poll_multi: number
  tentatives: number
  supprime: number
  modifie: number
  test: number
  event_start: string | null
  event_end: string | null
  event_location: string | null
  event_description: string | null
  mention_all: number
  relance_heures: number | null
  relance_faite: number
  serie_recur: string | null
  serie_source: string | null
  groupe_envoi: string | null
  question_rapide: number
  notify_votes: number
  contact_name: string | null
}

function msgType(t: unknown): "text" | "poll" | "event" | "contact" {
  return t === "poll" ? "poll" : t === "event" ? "event" : t === "contact" ? "contact" : "text"
}

function rowToMessage(r: MessageRow): ScheduledMessage {
  return {
    id: r.id,
    date_envoi: r.date_envoi,
    heure_envoi: r.heure_envoi || "10:00",
    destinataire: r.destinataire,
    message: r.message,
    envoye: r.envoye === 1,
    cree_par: r.cree_par,
    cree_le: r.cree_le,
    ...(r.attachment_url ? { attachment_url: r.attachment_url } : {}),
    ...(r.attachment_filename ? { attachment_filename: r.attachment_filename } : {}),
    ...(r.erreur ? { erreur: r.erreur } : {}),
    pause: r.pause === 1,
    type: msgType(r.type),
    ...(r.poll_options
      ? { poll_options: r.poll_options.split("|").map((o) => o.trim()).filter(Boolean) }
      : {}),
    poll_multi: r.poll_multi === 1,
    ...(r.envoye_le ? { envoye_le: r.envoye_le } : {}),
    ...(r.supprime === 1 ? { supprime: true } : {}),
    ...(r.modifie === 1 ? { modifie: true } : {}),
    ...(r.test === 1 ? { test: true } : {}),
    ...(r.event_start ? { event_start: r.event_start } : {}),
    ...(r.event_end ? { event_end: r.event_end } : {}),
    ...(r.event_location ? { event_location: r.event_location } : {}),
    ...(r.event_description ? { event_description: r.event_description } : {}),
    ...(r.mention_all === 1 ? { mention_all: true } : {}),
    ...(r.relance_heures ? { relance_heures: r.relance_heures } : {}),
    ...(r.relance_faite === 1 ? { relance_faite: true } : {}),
    ...(isRecurRule(r.serie_recur) ? { serie_recur: r.serie_recur } : {}),
    ...(r.serie_source ? { serie_source: r.serie_source } : {}),
    ...(r.groupe_envoi ? { groupe_envoi: r.groupe_envoi } : {}),
    ...(r.question_rapide === 1 ? { question_rapide: true } : {}),
    ...(r.notify_votes === 1 ? { notify_votes: true } : {}),
    ...(r.contact_name ? { contact_name: r.contact_name } : {}),
  }
}

export function storeListMessages(): ScheduledMessage[] {
  return (
    db()
      .prepare("SELECT * FROM messages ORDER BY date_envoi, heure_envoi")
      .all() as MessageRow[]
  ).map(rowToMessage)
}

export function storeGetMessage(id: string): ScheduledMessage | null {
  const r = db().prepare("SELECT * FROM messages WHERE id = ?").get(id) as
    | MessageRow
    | undefined
  return r ? rowToMessage(r) : null
}

/** Insère un message. Renvoie false si l'id existe déjà (rien n'est écrasé). */
export function storeInsertMessage(
  m: Omit<ScheduledMessage, "envoye"> & { envoye?: boolean }
): boolean {
  const res = db()
    .prepare(
      `INSERT OR IGNORE INTO messages
        (id, date_envoi, heure_envoi, destinataire, message, envoye, cree_par, cree_le,
         attachment_url, attachment_filename, erreur, pause, type, poll_options, poll_multi,
         envoye_le, test, event_start, event_end, event_location, event_description,
         mention_all, relance_heures, serie_recur, serie_source,
         groupe_envoi, question_rapide, notify_votes, contact_name)
       VALUES (@id, @date_envoi, @heure_envoi, @destinataire, @message, @envoye, @cree_par, @cree_le,
         @attachment_url, @attachment_filename, @erreur, @pause, @type, @poll_options, @poll_multi,
         @envoye_le, @test, @event_start, @event_end, @event_location, @event_description,
         @mention_all, @relance_heures, @serie_recur, @serie_source,
         @groupe_envoi, @question_rapide, @notify_votes, @contact_name)`
    )
    .run({
      id: m.id,
      date_envoi: m.date_envoi,
      heure_envoi: m.heure_envoi || "10:00",
      destinataire: m.destinataire,
      message: m.message ?? "",
      envoye: m.envoye ? 1 : 0,
      cree_par: m.cree_par ?? "",
      cree_le: m.cree_le ?? nowLocalDateTime(),
      attachment_url: m.attachment_url || null,
      attachment_filename: m.attachment_filename || null,
      erreur: m.erreur || null,
      pause: m.pause ? 1 : 0,
      type: msgType(m.type),
      poll_options: m.poll_options?.length ? m.poll_options.join("|") : null,
      poll_multi: m.poll_multi ? 1 : 0,
      envoye_le: m.envoye_le || null,
      test: m.test ? 1 : 0,
      event_start: m.event_start || null,
      event_end: m.event_end || null,
      event_location: m.event_location || null,
      event_description: m.event_description || null,
      mention_all: m.mention_all ? 1 : 0,
      relance_heures: m.relance_heures && m.relance_heures > 0 ? Math.trunc(m.relance_heures) : null,
      serie_recur: m.serie_recur ?? null,
      serie_source: m.serie_recur ? (m.serie_source ?? m.message ?? null) : null,
      groupe_envoi: m.groupe_envoi ?? null,
      question_rapide: m.question_rapide ? 1 : 0,
      notify_votes: m.notify_votes ? 1 : 0,
      contact_name: m.contact_name ?? null,
    })
  return res.changes > 0
}

export function storeUpdateMessage(
  id: string,
  partial: Partial<ScheduledMessage>
): boolean {
  const sets: string[] = []
  const values: Record<string, unknown> = { id }
  const put = (col: string, v: unknown) => {
    sets.push(`${col} = @${col}`)
    values[col] = v
  }
  if (partial.date_envoi !== undefined) put("date_envoi", partial.date_envoi)
  if (partial.heure_envoi !== undefined) put("heure_envoi", partial.heure_envoi || "10:00")
  if (partial.destinataire !== undefined) put("destinataire", partial.destinataire)
  if (partial.message !== undefined) put("message", partial.message)
  if (partial.envoye !== undefined) put("envoye", partial.envoye ? 1 : 0)
  if (partial.attachment_url !== undefined) put("attachment_url", partial.attachment_url || null)
  if (partial.attachment_filename !== undefined)
    put("attachment_filename", partial.attachment_filename || null)
  if (partial.erreur !== undefined) put("erreur", partial.erreur || null)
  if (partial.pause !== undefined) put("pause", partial.pause ? 1 : 0)
  if (partial.type !== undefined) put("type", msgType(partial.type))
  if (partial.mention_all !== undefined) put("mention_all", partial.mention_all ? 1 : 0)
  if (partial.serie_source !== undefined) put("serie_source", partial.serie_source || null)
  if (partial.poll_options !== undefined)
    put("poll_options", partial.poll_options?.length ? partial.poll_options.join("|") : null)
  if (partial.poll_multi !== undefined) put("poll_multi", partial.poll_multi ? 1 : 0)
  // Un message ré-armé (erreur effacée / non envoyé) repart à zéro tentative.
  if (partial.erreur === "" || partial.envoye === false) put("tentatives", 0)
  if (sets.length === 0) return true
  const res = db()
    .prepare(`UPDATE messages SET ${sets.join(", ")} WHERE id = @id`)
    .run(values)
  return res.changes > 0
}

export function storeDeleteMessage(id: string): boolean {
  return db().prepare("DELETE FROM messages WHERE id = ?").run(id).changes > 0
}

export function storeCountMessages(): number {
  return (db().prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n
}

// ---------------------------------------------------------------- planificateur

/**
 * Messages à envoyer maintenant : non envoyés, non en pause, sans erreur,
 * dont la date+heure est passée, et pas plus vieux que `maxAgeDays` (même
 * règle que l'ancien workflow n8n : on ne rattrape pas au-delà de 7 jours).
 */
export function storeDueMessages(now: string, minDate: string): ScheduledMessage[] {
  return (
    db()
      .prepare(
        `SELECT * FROM messages
         WHERE envoye = 0 AND pause = 0 AND (erreur IS NULL OR erreur = '')
           AND date_envoi >= ?
           AND (date_envoi || ' ' || heure_envoi) <= ?
         ORDER BY date_envoi, heure_envoi
         LIMIT 50`
      )
      .all(minDate, now) as MessageRow[]
  ).map(rowToMessage)
}

export function storeMarkSent(id: string): void {
  db()
    .prepare(
      "UPDATE messages SET envoye = 1, envoye_le = ?, erreur = NULL WHERE id = ?"
    )
    .run(nowLocalDateTime(), id)
}

/** Échec d'envoi : incrémente les tentatives et renvoie le nouveau total. */
export function storeMarkFailure(id: string): number {
  const d = db()
  d.prepare("UPDATE messages SET tentatives = tentatives + 1 WHERE id = ?").run(id)
  const r = d.prepare("SELECT tentatives FROM messages WHERE id = ?").get(id) as
    | { tentatives: number }
    | undefined
  return r?.tentatives ?? 0
}

/** Échec définitif : l'erreur devient visible sur le site (bouton « Réessayer »). */
export function storeSetError(id: string, error: string): void {
  db().prepare("UPDATE messages SET erreur = ? WHERE id = ?").run(error.slice(0, 500), id)
}


// ---------------------------------------------------------------- destinataires

export function storeListRecipients(): Recipient[] {
  return db()
    .prepare("SELECT nom, numero FROM recipients ORDER BY nom COLLATE NOCASE")
    .all() as Recipient[]
}

/** Ajoute ou renomme un contact (clé = numéro). */
export function storeUpsertRecipient(r: Recipient): void {
  db()
    .prepare(
      `INSERT INTO recipients (numero, nom) VALUES (?, ?)
       ON CONFLICT(numero) DO UPDATE SET nom = excluded.nom`
    )
    .run(r.numero, r.nom)
}

export function storeDeleteRecipient(nom: string, numero: string): boolean {
  const d = digitsOnly(numero)
  const rows = storeListRecipients().filter(
    (r) => digitsOnly(r.numero) === d && (!nom || r.nom === nom)
  )
  const del = db().prepare("DELETE FROM recipients WHERE numero = ?")
  for (const r of rows) del.run(r.numero)
  return rows.length > 0
}

export function storeCountRecipients(): number {
  return (db().prepare("SELECT COUNT(*) AS n FROM recipients").get() as { n: number }).n
}

// ---------------------------------------------------------------- après envoi

/** Message supprimé « pour tout le monde » sur WhatsApp. */
export function storeMarkRevoked(id: string): void {
  db().prepare("UPDATE messages SET supprime = 1 WHERE id = ?").run(id)
}

/** Message modifié sur WhatsApp après envoi. */
export function storeMarkEdited(id: string, message: string): void {
  db().prepare("UPDATE messages SET message = ?, modifie = 1 WHERE id = ?").run(message, id)
}

// ---------------------------------------------------------------- relances

/** Sondages / événements envoyés dont la relance est due. */
export function storeDueReminders(now: string): ScheduledMessage[] {
  return (
    db()
      .prepare(
        `SELECT * FROM messages
         WHERE envoye = 1 AND supprime = 0 AND relance_faite = 0
           AND relance_heures IS NOT NULL AND relance_heures > 0
           AND type IN ('poll', 'event') AND envoye_le IS NOT NULL
           AND datetime(envoye_le, '+' || relance_heures || ' hours') <= ?
         LIMIT 20`
      )
      .all(now) as MessageRow[]
  ).map(rowToMessage)
}

export function storeMarkReminderDone(id: string): void {
  db().prepare("UPDATE messages SET relance_faite = 1 WHERE id = ?").run(id)
}

// ---------------------------------------------------------------- réponses reçues

export function storeInsertIncoming(m: {
  wa_id: string
  from_addr: string
  push_name: string
  chat: string
  chat_name: string
  text: string
  reply_to: string | null
  received_at: string
  direction?: "in" | "out"
  sent_by?: string | null
}): boolean {
  return (
    db()
      .prepare(
        `INSERT OR IGNORE INTO incoming_messages
          (wa_id, from_addr, push_name, chat, chat_name, text, reply_to, received_at, direction, sent_by, lu)
         VALUES (@wa_id, @from_addr, @push_name, @chat, @chat_name, @text, @reply_to, @received_at,
                 @direction, @sent_by, @lu)`
      )
      .run({
        ...m,
        direction: m.direction ?? "in",
        sent_by: m.sent_by ?? null,
        lu: m.direction === "out" ? 1 : 0,
      }).changes > 0
  )
}

export function storeListIncoming(limit = 300): IncomingMessage[] {
  return (
    db()
      .prepare("SELECT * FROM incoming_messages ORDER BY received_at DESC, id DESC LIMIT ?")
      .all(limit) as (Omit<IncomingMessage, "lu"> & { lu: number })[]
  ).map((r) => ({ ...r, lu: r.lu === 1 }))
}

export function storeCountUnreadIncoming(): number {
  return (
    db().prepare("SELECT COUNT(*) AS n FROM incoming_messages WHERE lu = 0").get() as { n: number }
  ).n
}

export function storeMarkAllIncomingRead(): void {
  db().prepare("UPDATE incoming_messages SET lu = 1 WHERE lu = 0").run()
}
