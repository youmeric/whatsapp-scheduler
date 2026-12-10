import Link from "next/link"
import { redirect } from "next/navigation"
import { CornerUpLeft, MessageSquareReply, Users } from "lucide-react"
import { getSession } from "@/lib/auth"
import {
  isSqliteStorage,
  storeGetMessage,
  storeListIncoming,
  storeListRecipients,
  storeMarkAllIncomingRead,
} from "@/lib/store"
import { digitsOnly } from "@/lib/phone"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"

export const dynamic = "force-dynamic"

function fmt(dt: string): string {
  const [d, t] = dt.split(" ")
  const [y, m, day] = d.split("-")
  return `${day}/${m}/${y} ${t?.slice(0, 5) ?? ""}`
}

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

  const items = storeListIncoming()
  // Marque tout comme lu APRÈS lecture : les nouveaux gardent leur badge à l'affichage.
  storeMarkAllIncomingRead()
  const names = new Map(storeListRecipients().map((r) => [digitsOnly(r.numero), r.nom]))

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Réponses reçues</h1>
        <p className="text-sm text-muted-foreground">
          Messages privés envoyés au numéro du bot, et réponses (citations) à ses
          messages dans les groupes.
        </p>
      </div>

      {items.length === 0 ? (
        <p className="rounded-md border bg-muted/40 p-6 text-center text-sm text-muted-foreground">
          Aucune réponse pour l&apos;instant.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((m) => {
            const who = names.get(digitsOnly(m.from_addr)) || m.push_name || digitsOnly(m.from_addr)
            const original = m.reply_to ? storeGetMessage(m.reply_to) : null
            const isGroup = m.chat.endsWith("@g.us")
            return (
              <Card key={m.id} className="gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{who}</span>
                  {isGroup && (
                    <Badge variant="secondary" className="gap-1">
                      <Users className="size-3" /> {m.chat_name || "Groupe"}
                    </Badge>
                  )}
                  {!m.lu && <Badge>Nouveau</Badge>}
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                    {fmt(m.received_at)}
                  </span>
                </div>
                {original && (
                  <p className="flex items-start gap-1 border-l-2 pl-2 text-xs text-muted-foreground">
                    <CornerUpLeft className="mt-0.5 size-3 shrink-0" />
                    <span className="line-clamp-2">
                      En réponse à : {original.message}
                    </span>
                  </p>
                )}
                <p className="whitespace-pre-wrap text-sm">{m.text}</p>
                <div>
                  <Button
                    nativeButton={false}
                    render={
                      <Link
                        href={`/messages/new?destinataire=${encodeURIComponent(
                          isGroup ? m.chat : `${digitsOnly(m.from_addr)}@c.us`
                        )}`}
                      />
                    }
                    variant="outline"
                    size="sm"
                  >
                    <MessageSquareReply /> Répondre
                  </Button>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
