// Création de messages programmés « en masse » — partagé par l'import
// (page /messages/import) et le connecteur Claude (/api/mcp).
//
// Étapes : resolve (noms/numéros/groupes → adresses WhatsApp) → validate →
// create (un message par destinataire, personnalisé, via n8n).

import { randomUUID } from "node:crypto"
import { getRecipients, postMessage } from "./data"
import { listRecipientGroups } from "./db"
import { getWaGroups, type WaGroup } from "./bot"
import { logAudit } from "./audit"
import { nowLocalDateTime } from "./datetime"
import {
  digitsOnly,
  isGroupAddress,
  normalizePhone,
  toWhatsappAddress,
} from "./phone"
import {
  hasPersonalizationTokens,
  personalizeMessage,
} from "./personalize"
import type { Recipient, ScheduledMessage } from "./types"

// ---------------------------------------------------------------- annuaire

export type Directory = {
  contacts: Recipient[]
  siteGroups: { nom: string; numeros: string[] }[]
  waGroups: WaGroup[]
}

export async function loadDirectory(): Promise<Directory> {
  const [contacts, waGroups] = await Promise.all([
    getRecipients(),
    getWaGroups(),
  ])
  const siteGroups = listRecipientGroups().map((g) => ({
    nom: g.nom,
    numeros: g.numeros ? g.numeros.split(",").filter(Boolean) : [],
  }))
  return { contacts, siteGroups, waGroups }
}

/** Minuscule, sans accents ni emoji ni espaces superflus — pour comparer des noms. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}@.+ -]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** Libellé lisible d'une adresse (nom du contact / du groupe, sinon numéro). */
export function labelFor(address: string, dir: Directory): string {
  if (isGroupAddress(address)) {
    const g = dir.waGroups.find((x) => x.id === address)
    return g ? `👥 ${g.name}` : address
  }
  const d = digitsOnly(address)
  return dir.contacts.find((c) => digitsOnly(c.numero) === d)?.nom ?? d
}

export type Resolved =
  | { ok: true; addresses: string[]; warning?: string }
  | { ok: false; error: string }

/**
 * Transforme ce qu'un humain (ou Claude) écrit en adresses WhatsApp :
 *   - "33612345678@c.us" / "1203…@g.us"  → tel quel
 *   - "06 12 34 56 78", "+33 6…"           → contact (même hors carnet, avec avertissement)
 *   - "Marie Dupont"                       → contact du carnet
 *   - "Équipe B" / "groupe:Équipe B"       → groupe du site (tous ses membres)
 *   - "Garde caserne"                      → groupe WhatsApp
 */
export function resolveDestinataire(input: string, dir: Directory): Resolved {
  const raw = input.trim()
  if (!raw) return { ok: false, error: "destinataire vide" }

  if (/@(c|g)\.us$/i.test(raw)) return { ok: true, addresses: [raw] }

  const looksLikePhone = /^[+\d][\d\s.\-()]{6,}$/.test(raw)
  if (looksLikePhone) {
    const d = normalizePhone(raw)
    if (!d) return { ok: false, error: `numéro invalide « ${raw} »` }
    const known = dir.contacts.some((c) => digitsOnly(c.numero) === d)
    return {
      ok: true,
      addresses: [`${d}@c.us`],
      ...(known ? {} : { warning: `${raw} n'est pas dans le carnet` }),
    }
  }

  const wantGroup = /^(groupe|group)\s*:/i.test(raw)
  const name = fold(raw.replace(/^(groupe|group)\s*:/i, ""))

  if (!wantGroup) {
    const exact = dir.contacts.filter((c) => fold(c.nom) === name)
    if (exact.length === 1) {
      return { ok: true, addresses: [toWhatsappAddress(exact[0].numero)] }
    }
    if (exact.length > 1) {
      return { ok: false, error: `plusieurs contacts s'appellent « ${raw} »` }
    }
  }

  const sg = dir.siteGroups.find((g) => fold(g.nom) === name)
  if (sg) {
    const addresses = sg.numeros.map((n) => toWhatsappAddress(n)).filter(Boolean)
    if (addresses.length === 0) {
      return { ok: false, error: `le groupe « ${sg.nom} » est vide` }
    }
    return { ok: true, addresses }
  }

  const wg = dir.waGroups.find((g) => fold(g.name) === name)
  if (wg) return { ok: true, addresses: [wg.id] }

  if (!wantGroup) {
    // Correspondance partielle unique (« Marie » → « Marie Dupont »).
    const partial = dir.contacts.filter((c) => {
      const f = fold(c.nom)
      return f.startsWith(name + " ") || f.split(" ").includes(name)
    })
    if (partial.length === 1) {
      return { ok: true, addresses: [toWhatsappAddress(partial[0].numero)] }
    }
    if (partial.length > 1) {
      return {
        ok: false,
        error: `« ${raw} » est ambigu (${partial
          .slice(0, 4)
          .map((c) => c.nom)
          .join(", ")}${partial.length > 4 ? "…" : ""})`,
      }
    }
  }

  return { ok: false, error: `destinataire inconnu « ${raw} »` }
}

// ---------------------------------------------------------------- dates

function pad(n: number): string {
  return String(n).padStart(2, "0")
}

function todayIso(): string {
  const now = nowLocalDateTime() // "YYYY-MM-DD HH:MM:SS" Europe/Paris
  return now.slice(0, 10)
}

/** "2026-12-24", "24/12/2026", "24/12/26", "24-12-2026", "24/12" → "YYYY-MM-DD". */
export function parseDate(input: string): string | null {
  const s = input.trim()
  let y: number, m: number, d: number
  let mt = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (mt) {
    y = +mt[1]
    m = +mt[2]
    d = +mt[3]
  } else if ((mt = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/))) {
    d = +mt[1]
    m = +mt[2]
    y = mt[3].length === 2 ? 2000 + +mt[3] : +mt[3]
  } else if ((mt = s.match(/^(\d{1,2})[/.](\d{1,2})$/))) {
    d = +mt[1]
    m = +mt[2]
    const today = todayIso()
    y = +today.slice(0, 4)
    if (`${y}-${pad(m)}-${pad(d)}` < today) y++ // « 05/01 » en décembre → l'an prochain
  } else {
    return null
  }
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return null
  }
  return `${y}-${pad(m)}-${pad(d)}`
}

/** "9h", "09:00", "9h30", "9:30", "18H" → "HH:MM". */
export function parseTime(input: string): string | null {
  const mt = input.trim().match(/^(\d{1,2})\s*(?:[:hH]\s*(\d{2})?)?$/)
  if (!mt) return null
  const h = +mt[1]
  const min = mt[2] ? +mt[2] : 0
  if (h > 23 || min > 59) return null
  return `${pad(h)}:${pad(min)}`
}

// ---------------------------------------------------------------- planification

export type ScheduleInput = {
  date: string
  heure?: string
  destinataires: string[]
  message: string
  sondage?: { choix: string[]; multiple?: boolean }
  attachment_url?: string
  attachment_filename?: string
}

export type PreparedRow = {
  index: number
  date: string
  heure?: string
  addresses: string[]
  labels: string[]
  message: string
  type: "text" | "poll"
  poll_options?: string[]
  poll_multi?: boolean
  attachment_url?: string
  attachment_filename?: string
  errors: string[]
  warnings: string[]
}

export function prepareRows(
  inputs: ScheduleInput[],
  dir: Directory,
  parseErrors: string[][] = []
): PreparedRow[] {
  const today = todayIso()
  const nowHm = nowLocalDateTime().slice(11, 16)
  return inputs.map((inp, index) => {
    const errors = [...(parseErrors[index] ?? [])]
    const warnings: string[] = []

    const date = parseDate(inp.date ?? "") ?? ""
    if (!date) {
      if (!errors.some((e) => e.startsWith("date"))) {
        errors.push(`date invalide « ${inp.date ?? ""} »`)
      }
    } else if (date < today) {
      errors.push(`date passée (${date})`)
    }

    let heure: string | undefined
    if (inp.heure && inp.heure.trim()) {
      heure = parseTime(inp.heure) ?? undefined
      if (!heure) errors.push(`heure invalide « ${inp.heure} »`)
    }
    if (date && date === today && (heure ?? "10:00") < nowHm) {
      warnings.push("heure déjà passée : partira au prochain passage du robot")
    }

    const addresses: string[] = []
    for (const token of inp.destinataires ?? []) {
      const r = resolveDestinataire(token, dir)
      if (r.ok) {
        addresses.push(...r.addresses)
        if (r.warning) warnings.push(r.warning)
      } else {
        errors.push(r.error)
      }
    }
    const unique = Array.from(new Set(addresses))
    if ((inp.destinataires ?? []).length === 0) errors.push("aucun destinataire")

    const message = (inp.message ?? "").replace(/\\n/g, "\n").trim()
    const isPoll = !!inp.sondage
    if (!message && !(inp.attachment_url && !isPoll)) {
      errors.push(isPoll ? "question vide" : "message vide")
    }
    if (message.length > 1500) errors.push("message trop long (max 1500)")

    let poll_options: string[] | undefined
    if (isPoll) {
      poll_options = (inp.sondage?.choix ?? []).map((c) => c.trim()).filter(Boolean)
      if (poll_options.length < 2 || poll_options.length > 12) {
        errors.push("un sondage demande entre 2 et 12 choix")
      }
    }

    return {
      index,
      date,
      heure,
      addresses: unique,
      labels: unique.map((a) => labelFor(a, dir)),
      message,
      type: isPoll ? "poll" : "text",
      ...(isPoll
        ? { poll_options, poll_multi: !!inp.sondage?.multiple }
        : {
            attachment_url: inp.attachment_url || undefined,
            attachment_filename: inp.attachment_filename || undefined,
          }),
      errors,
      warnings,
    }
  })
}

export type CreateResult = {
  created: number
  ids: string[]
  failures: { index: number; destinataire: string; error: string }[]
}

/** Crée les lignes valides (une par destinataire). Les lignes en erreur sont ignorées. */
export async function createPreparedRows(
  rows: PreparedRow[],
  dir: Directory,
  opts: { username: string; source: "import" | "claude" }
): Promise<CreateResult> {
  const cree_le = nowLocalDateTime()
  const result: CreateResult = { created: 0, ids: [], failures: [] }
  const nomByDigits = new Map(dir.contacts.map((c) => [digitsOnly(c.numero), c.nom]))

  for (const row of rows) {
    if (row.errors.length > 0) continue
    const perso = hasPersonalizationTokens(row.message)
    for (const address of row.addresses) {
      const id = randomUUID()
      const message = perso
        ? personalizeMessage(row.message, {
            // Groupe WhatsApp : pas de {nom}/{prenom} individuel.
            nom: isGroupAddress(address) ? "" : nomByDigits.get(digitsOnly(address)) ?? "",
            numero: address,
            date: row.date,
          })
        : row.message
      const r = await postMessage({
        id,
        date_envoi: row.date,
        ...(row.heure ? { heure_envoi: row.heure } : {}),
        destinataire: address,
        message,
        cree_par: opts.username,
        cree_le,
        ...(row.type === "poll"
          ? {
              type: "poll" as const,
              poll_options: row.poll_options,
              poll_multi: row.poll_multi,
            }
          : {
              ...(row.attachment_url ? { attachment_url: row.attachment_url } : {}),
              ...(row.attachment_filename
                ? { attachment_filename: row.attachment_filename }
                : {}),
            }),
      })
      if (!r.ok) {
        result.failures.push({ index: row.index, destinataire: address, error: r.error })
        continue
      }
      result.created++
      result.ids.push(id)
      logAudit({
        username: opts.username,
        action: "create_message",
        target: id,
        details: {
          date_envoi: row.date,
          destinataire: address,
          ...(row.heure ? { heure_envoi: row.heure } : {}),
          source: opts.source,
        },
      })
    }
  }
  return result
}

// ---------------------------------------------------------------- import texte

/** Parse CSV/TSV avec guillemets (cellules multi-lignes OK). Séparateur auto. */
export function parseDelimited(text: string): string[][] {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n")
  const firstLine = src.split("\n").find((l) => l.trim()) ?? ""
  const counts: [string, number][] = (["\t", ";", ","] as const).map((c) => [
    c,
    firstLine.split(c).length - 1,
  ])
  counts.sort((a, b) => b[1] - a[1])
  const sep = counts[0][1] > 0 ? counts[0][0] : "\t"

  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else inQuotes = false
      } else cell += ch
    } else if (ch === '"' && cell === "") {
      inQuotes = true
    } else if (ch === sep) {
      row.push(cell)
      cell = ""
    } else if (ch === "\n") {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
    } else cell += ch
  }
  row.push(cell)
  rows.push(row)
  return rows.filter((r) => r.some((c) => c.trim() !== ""))
}

type Col = "date" | "heure" | "destinataire" | "message" | "choix" | "multiple"

const HEADER_ALIASES: Record<string, Col> = {
  date: "date",
  jour: "date",
  date_envoi: "date",
  heure: "heure",
  heure_envoi: "heure",
  horaire: "heure",
  destinataire: "destinataire",
  destinataires: "destinataire",
  a: "destinataire",
  pour: "destinataire",
  contact: "destinataire",
  contacts: "destinataire",
  message: "message",
  texte: "message",
  question: "message",
  choix: "choix",
  options: "choix",
  poll_options: "choix",
  multiple: "multiple",
  multi: "multiple",
  poll_multi: "multiple",
}

const POSITIONAL: Col[] = ["date", "heure", "destinataire", "message", "choix", "multiple"]

/**
 * Transforme un tableau collé en lignes à planifier.
 * Colonnes : date ; heure ; destinataire(s) ; message ; [choix] ; [multiple]
 * (en-tête facultatif, dans n'importe quel ordre s'il est présent).
 * Plusieurs destinataires dans une cellule : séparés par « | ».
 * Sondage : remplir « choix » avec les options séparées par « | ».
 */
export function parseImportText(text: string): {
  inputs: ScheduleInput[]
  parseErrors: string[][]
  hasHeader: boolean
} {
  const table = parseDelimited(text)
  if (table.length === 0) return { inputs: [], parseErrors: [], hasHeader: false }

  const headerCells = table[0].map((c) => fold(c).replace(/\s+/g, "_"))
  const mapped = headerCells.map((h) => HEADER_ALIASES[h])
  const hasHeader = mapped.filter(Boolean).length >= 2
  const cols: (Col | undefined)[] = hasHeader ? mapped : POSITIONAL
  const body = hasHeader ? table.slice(1) : table

  const inputs: ScheduleInput[] = []
  const parseErrors: string[][] = []
  for (const cells of body) {
    const get = (c: Col) => {
      const i = cols.indexOf(c)
      return i >= 0 ? (cells[i] ?? "").trim() : ""
    }
    const choix = get("choix")
    const multi = fold(get("multiple"))
    inputs.push({
      date: get("date"),
      heure: get("heure") || undefined,
      destinataires: get("destinataire")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean),
      message: get("message"),
      ...(choix
        ? {
            sondage: {
              choix: choix.split("|"),
              multiple: ["oui", "o", "x", "1", "true", "vrai", "yes"].includes(multi),
            },
          }
        : {}),
    })
    parseErrors.push([])
  }
  return { inputs, parseErrors, hasHeader }
}

// ---------------------------------------------------------------- mise à jour


/**
 * Ligne complète d'un message pour un PUT n8n (le nœud « Update row » écrase
 * toute colonne non fournie). Même logique que fullRow() dans messages/actions.
 */
export function fullRow(m: ScheduledMessage) {
  return {
    date_envoi: m.date_envoi,
    heure_envoi: m.heure_envoi ?? "10:00",
    destinataire: m.destinataire,
    message: m.message,
    attachment_url: m.attachment_url ?? "",
    attachment_filename: m.attachment_filename ?? "",
    type: m.type ?? "text",
    poll_options: m.poll_options ?? [],
    poll_multi: m.poll_multi ?? false,
    pause: m.pause ?? false,
    erreur: m.erreur ?? "",
    envoye: m.envoye ?? false,
  }
}
