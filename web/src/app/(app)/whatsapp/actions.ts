"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth"
import { isAdminOrAbove } from "@/lib/db"
import { getWaGroups } from "@/lib/bot"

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
    const { logAudit } = await import("@/lib/audit")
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
