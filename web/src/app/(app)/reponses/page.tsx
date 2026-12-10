import { redirect } from "next/navigation"
import { getSession } from "@/lib/auth"
import {
  isSqliteStorage,
  storeGetMessage,
  storeListIncoming,
  storeListRecipients,
  storeMarkAllIncomingRead,
} from "@/lib/store"
import { digitsOnly } from "@/lib/phone"
import {
  ConversationCard,
  type ConversationView,
} from "@/components/conversation-card"

export const dynamic = "force-dynamic"

export default async function ReponsesPage() {
  const session = await getSession()
  if (!session) redirect("/login")

  if (!isSqliteStorage()) {
    return (
      <p className="text-sm text-muted-foreground">
        Disponible uniquement en mode STORAGE=sqlite.
      </p>
    )
  }

  const items = storeListIncoming(1000)
  // Marque tout comme lu APRÈS lecture : les nouveaux gardent leur badge à l'affichage.
  storeMarkAllIncomingRead()
  const names = new Map(storeListRecipients().map((r) => [digitsOnly(r.numero), r.nom]))
  const nameOf = (addr: string, push = "") =>
    names.get(digitsOnly(addr)) || push || digitsOnly(addr)

  // Regroupe par conversation : un groupe WhatsApp, ou une personne en privé.
  const convs = new Map<string, ConversationView & { last: string }>()
  for (const m of [...items].reverse()) {
    const isGroup = m.chat.endsWith("@g.us")
    const key = isGroup ? m.chat : `${digitsOnly(m.chat)}@c.us`
    let c = convs.get(key)
    if (!c) {
      c = {
        key,
        title: isGroup ? m.chat_name || "Groupe" : nameOf(key, m.direction === "in" ? m.push_name : ""),
        isGroup,
        targets: isGroup ? [{ to: key, label: "Dans le groupe" }] : [{ to: key, label: "En privé" }],
        messages: [],
        hasNew: false,
        last: "",
      }
      convs.set(key, c)
    }
    if (isGroup && m.chat_name) c.title = m.chat_name
    if (isGroup && m.direction === "in") {
      const from = `${digitsOnly(m.from_addr)}@c.us`
      if (!c.targets.some((t) => t.to === from)) {
        c.targets.push({ to: from, label: `En privé à ${nameOf(from, m.push_name)}` })
      }
    }
    const original = m.reply_to ? storeGetMessage(m.reply_to) : null
    c.messages.push({
      id: m.id,
      direction: m.direction,
      // Réponse envoyée en privé depuis une conversation de groupe : on note à qui.
      who:
        m.direction === "in"
          ? nameOf(m.from_addr, m.push_name)
          : isGroup && !m.from_addr.endsWith("@g.us")
            ? `en privé à ${nameOf(m.from_addr)}`
            : "",
      text: m.text,
      at: m.received_at,
      isNew: m.direction === "in" && !m.lu,
      quoted: original?.message ?? null,
      sentBy: m.sent_by,
    })
    if (m.direction === "in" && !m.lu) c.hasNew = true
    c.last = m.received_at
  }
  const list = [...convs.values()].sort((a, b) => b.last.localeCompare(a.last))

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Réponses</h1>
        <p className="text-sm text-muted-foreground">
          Messages privés reçus par le bot et réponses (citations) à ses messages
          dans les groupes. Tu peux répondre directement d&apos;ici.
        </p>
      </div>

      {list.length === 0 ? (
        <p className="rounded-md border bg-muted/40 p-6 text-center text-sm text-muted-foreground">
          Aucune réponse pour l&apos;instant.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {list.map((c) => (
            <ConversationCard key={c.key} conv={c} />
          ))}
        </div>
      )}
    </div>
  )
}
