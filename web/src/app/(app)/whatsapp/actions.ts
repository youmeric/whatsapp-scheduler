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
