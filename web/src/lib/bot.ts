// Accès direct au bot WhatsApp (wppconnect) depuis le serveur du site.
//
//   BOT_URL      URL de base du bot, joignable depuis le conteneur du site
//                (ex. http://192.168.1.125:3000). À défaut, déduite de
//                BOT_HEALTH_URL (on retire "/health").
//   BOT_API_KEY  clé X-API-Key exigée par le bot (même valeur que côté bot).
//
// Utilisé pour : état + QR (page WhatsApp), liste des groupes WhatsApp,
// envoi de test immédiat.

import type { Recipient } from "./types"

export function getBotBase(): string | null {
  const explicit = process.env.BOT_URL?.trim()
  if (explicit) return explicit.replace(/\/+$/, "")
  const health = process.env.BOT_HEALTH_URL?.trim()
  if (health) return health.replace(/\/health\/?$/, "").replace(/\/+$/, "")
  return null
}

async function botFetch(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const base = getBotBase()
  if (!base) throw new Error("Bot non configuré (BOT_URL).")
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), init.timeoutMs ?? 5000)
  try {
    return await fetch(`${base}${path}`, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      headers: {
        ...(init.headers ?? {}),
        ...(process.env.BOT_API_KEY
          ? { "X-API-Key": process.env.BOT_API_KEY }
          : {}),
      },
    })
  } finally {
    clearTimeout(timeout)
  }
}

export type BotStatus = {
  me?: { number: string; name: string }
  pairingCode?: string | null
  configured: boolean
  reachable: boolean
  ready: boolean
  state?: string
  qr?: string | null
  qrAt?: string | null
  queue?: number
  error?: string
}

export async function getBotStatus(): Promise<BotStatus> {
  if (!getBotBase()) return { configured: false, reachable: false, ready: false }
  try {
    const res = await botFetch("/status")
    if (res.status === 404) {
      // Ancienne version du bot : seulement /health.
      const h = await botFetch("/health")
      const data = (await h.json().catch(() => ({}))) as { ready?: boolean }
      return {
        configured: true,
        reachable: true,
        ready: data.ready === true,
        error: "Bot à mettre à jour (pas d'endpoint /status).",
      }
    }
    if (res.status === 401) {
      return {
        configured: true,
        reachable: true,
        ready: false,
        error: "Clé refusée par le bot : vérifie BOT_API_KEY.",
      }
    }
    const data = (await res.json()) as Omit<BotStatus, "configured" | "reachable">
    return { configured: true, reachable: true, ...data }
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      ready: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export type WaGroup = { id: string; name: string; participants: number | null }

declare global {
  var __waGroupsCache: { at: number; groups: WaGroup[] } | undefined
}

/** Groupes WhatsApp du compte, cache 5 min. [] si le bot est injoignable. */
export async function getWaGroups(force = false): Promise<WaGroup[]> {
  const cached = globalThis.__waGroupsCache
  if (!force && cached && Date.now() - cached.at < 5 * 60_000) {
    return cached.groups
  }
  if (!getBotBase()) return []
  try {
    const res = await botFetch("/groups", { timeoutMs: 8000 })
    if (!res.ok) return cached?.groups ?? []
    const data = (await res.json()) as unknown
    const groups = Array.isArray(data)
      ? (data as WaGroup[]).filter(
          (g) => g && typeof g.id === "string" && g.id.endsWith("@g.us")
        )
      : []
    globalThis.__waGroupsCache = { at: Date.now(), groups }
    return groups
  } catch {
    return cached?.groups ?? []
  }
}

/** Groupes WhatsApp présentés comme des « destinataires » (pickers, libellés). */
export function waGroupsAsRecipients(groups: WaGroup[]): Recipient[] {
  return groups.map((g) => ({ nom: `👥 ${g.name}`, numero: g.id }))
}

/** Envoi immédiat : « M'envoyer un test » et planificateur (STORAGE=sqlite). */
export async function botSendNow(payload: {
  /** Notre id de message : le bot s'en sert pour relayer accusés et votes. */
  id?: string
  to: string
  message?: string
  attachment_url?: string
  attachment_filename?: string
  type?: "text" | "poll" | "event" | "contact"
  contact_name?: string
  poll_options?: string[]
  poll_multi?: boolean
  event_start?: string
  event_end?: string
  event_location?: string
  event_description?: string
  mention_all?: boolean
  /** Adresses à mentionner (notification), ex. relance des non-répondants. */
  mentions?: string[]
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await botFetch("/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        poll_options: payload.poll_options?.join("|"),
      }),
      timeoutMs: 60_000,
    })
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      error?: string
    }
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Code d'appairage (alternative au QR) pour le numéro donné. */
export async function botRequestPairingCode(
  phone: string
): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  try {
    const res = await botFetch("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
      timeoutMs: 20_000,
    })
    const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string }
    if (!res.ok || !data.code) return { ok: false, error: data.error || `HTTP ${res.status}` }
    return { ok: true, code: data.code }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Délie l'appareil (le bot repart sur un nouveau QR). */
export async function botLogout(): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await botFetch("/logout", { method: "POST", timeoutMs: 15_000 })
    return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function botPost(
  path: string,
  body: unknown
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await botFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: 30_000,
    })
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
    if (res.status === 404 && !data.error) {
      return { ok: false, error: "Bot à mettre à jour (fonction indisponible)." }
    }
    if (!res.ok || data.ok === false) return { ok: false, error: data.error || `HTTP ${res.status}` }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Supprime « pour tout le monde » un message déjà envoyé (notre id). */
export function botDeleteSent(id: string) {
  return botPost("/delete", { id })
}

/** Modifie le texte d'un message déjà envoyé (notre id). */
export function botEditSent(id: string, message: string) {
  return botPost("/edit", { id, message })
}

/** Membres d'un groupe WhatsApp (sans le bot) : jid à mentionner + adresse "<n>@c.us". */
export async function getGroupParticipants(
  groupId: string
): Promise<{ jid: string; address: string }[] | null> {
  try {
    const res = await botFetch(`/groups/${encodeURIComponent(groupId)}/participants`, {
      timeoutMs: 15_000,
    })
    if (!res.ok) return null
    const data = (await res.json()) as unknown
    return Array.isArray(data) ? (data as { jid: string; address: string }[]) : null
  } catch {
    return null
  }
}
