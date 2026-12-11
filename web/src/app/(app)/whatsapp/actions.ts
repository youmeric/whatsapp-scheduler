"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth"
import { isAdminOrAbove } from "@/lib/db"
import { botLogout, botRequestPairingCode, getWaGroups } from "@/lib/bot"
import { normalizePhone } from "@/lib/phone"
import { logAudit } from "@/lib/audit"

export async function refreshWaGroupsAction(): Promise<{ count?: number; error?: string }> {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) return { error: "Accès refusé." }
  const groups = await getWaGroups(true)
  revalidatePath("/whatsapp")
  return { count: groups.length }
}

export async function reimportSheetAction(): Promise<{
  messages?: number
  messagesSkipped?: number
  recipients?: number
  error?: string
}> {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) return { error: "Accès refusé." }
  const { isSqliteStorage } = await import("@/lib/store")
  if (!isSqliteStorage()) return { error: "Le site n'est pas en mode STORAGE=sqlite." }
  try {
    const { importFromSheet } = await import("@/lib/scheduler")
    const r = await importFromSheet()
    logAudit({
      username: session.username,
      action: "import_messages",
      details: { source: "google_sheet", ...r },
    })
    revalidatePath("/whatsapp")
    revalidatePath("/messages")
    return r
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Erreur inconnue" }
  }
}

export async function requestPairingCodeAction(
  phone: string
): Promise<{ code?: string; error?: string }> {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) return { error: "Accès refusé." }
  const digits = normalizePhone(phone)
  if (!digits) return { error: "Numéro invalide." }
  const r = await botRequestPairingCode(digits)
  if (!r.ok) return { error: r.error }
  logAudit({ username: session.username, action: "bot_event", details: { pairing_code: true } })
  return { code: r.code }
}

export async function logoutBotAction(): Promise<{ ok?: boolean; error?: string }> {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) return { error: "Accès refusé." }
  const r = await botLogout()
  if (r.ok) logAudit({ username: session.username, action: "bot_event", details: { logout: true } })
  return r
}

/**
 * Envoie la fiche contact du bot (vCard) : à tout le carnet, à un groupe du
 * site, ou dans un groupe WhatsApp. Les envois passent par la liste des
 * messages (onglet Envoyés) et sont espacés par le bot.
 */
export async function sendContactCardAction(input: {
  name: string
  intro: string
  cible: string // "all" | "site:<id>" | "wa:<jid>"
}): Promise<{ count?: number; error?: string }> {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) return { error: "Accès refusé." }
  const { isSqliteStorage, storeInsertMessage, storeListRecipients } = await import("@/lib/store")
  if (!isSqliteStorage()) return { error: "Disponible uniquement en mode STORAGE=sqlite." }
  const name = input.name.trim().slice(0, 80)
  if (!name) return { error: "Indique le nom à afficher." }
  const intro = input.intro.trim().slice(0, 1000)

  const { listRecipientGroups, setSetting } = await import("@/lib/db")
  const { toWhatsappAddress } = await import("@/lib/phone")
  let addresses: string[] = []
  if (input.cible === "all") {
    addresses = storeListRecipients().map((r) => toWhatsappAddress(r.numero))
  } else if (input.cible.startsWith("site:")) {
    const g = listRecipientGroups().find((x) => String(x.id) === input.cible.slice(5))
    if (!g) return { error: "Groupe introuvable." }
    addresses = g.numeros.split(",").filter(Boolean).map((n) => toWhatsappAddress(n))
  } else if (input.cible.startsWith("wa:") && input.cible.endsWith("@g.us")) {
    addresses = [input.cible.slice(3)]
  }
  addresses = Array.from(new Set(addresses.filter(Boolean)))
  if (addresses.length === 0) return { error: "Aucun destinataire." }

  setSetting("contact_card_name", name)
  setSetting("contact_card_intro", intro)

  const { randomUUID } = await import("node:crypto")
  const { nowLocalDateTime } = await import("@/lib/datetime")
  const now = nowLocalDateTime()
  for (const to of addresses) {
    storeInsertMessage({
      id: randomUUID(),
      date_envoi: now.slice(0, 10),
      heure_envoi: now.slice(11, 16),
      destinataire: to,
      message: intro,
      type: "contact",
      contact_name: name,
      cree_par: session.username,
      cree_le: now,
    })
  }
  logAudit({
    username: session.username,
    action: "create_message",
    details: { fiche_contact: name, destinataires: addresses.length },
  })
  revalidatePath("/messages")
  return { count: addresses.length }
}
