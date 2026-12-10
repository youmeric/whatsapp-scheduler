"use server"

import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth"
import { botSendNow } from "@/lib/bot"
import { logAudit } from "@/lib/audit"
import { nowLocalDateTime } from "@/lib/datetime"
import { isSqliteStorage, storeInsertIncoming } from "@/lib/store"

/**
 * Répond depuis le site : envoie tout de suite au destinataire choisi (le
 * groupe, ou une personne en privé) et ajoute la réponse à la conversation.
 */
export async function replyAction(input: {
  to: string // "<n>@c.us" ou "<id>@g.us"
  conversation: string // clé de la conversation où afficher la réponse
  chatName: string
  text: string
}): Promise<{ ok?: boolean; error?: string }> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }
  if (!isSqliteStorage()) return { error: "Disponible uniquement en mode STORAGE=sqlite." }
  const text = input.text.trim()
  if (!text) return { error: "Message vide." }
  if (text.length > 4000) return { error: "Message trop long." }
  if (!/@(c|g)\.us$/.test(input.to)) return { error: "Destinataire invalide." }

  const id = randomUUID()
  const r = await botSendNow({ id, to: input.to, message: text })
  if (!r.ok) return { error: `Échec de l'envoi : ${r.error}` }

  storeInsertIncoming({
    wa_id: `out-${id}`,
    from_addr: input.to,
    push_name: "",
    // Affichée dans la conversation d'où l'on répond (groupe ou privé).
    chat: input.conversation,
    chat_name: input.conversation.endsWith("@g.us") ? input.chatName : "",
    text,
    reply_to: null,
    received_at: nowLocalDateTime(),
    direction: "out",
    sent_by: session.username,
  })
  logAudit({
    username: session.username,
    action: "test_message",
    target: input.to,
    details: { reponse: true },
  })
  revalidatePath("/reponses")
  return { ok: true }
}
