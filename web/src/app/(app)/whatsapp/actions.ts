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
