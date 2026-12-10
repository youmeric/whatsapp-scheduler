"use client"

import { useState, useTransition } from "react"
import { CornerUpLeft, Loader2, Send, Users } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { replyAction } from "@/app/(app)/reponses/actions"

export type ConvMessage = {
  id: number
  direction: "in" | "out"
  who: string
  text: string
  at: string
  isNew: boolean
  quoted?: string | null
  sentBy?: string | null
}

export type ConversationView = {
  key: string
  title: string
  isGroup: boolean
  /** Cibles possibles de la réponse : le groupe et/ou des personnes en privé. */
  targets: { to: string; label: string }[]
  messages: ConvMessage[]
  hasNew: boolean
}

function fmt(dt: string): string {
  const [d, t] = dt.split(" ")
  const [, m, day] = d.split("-")
  return `${day}/${m} ${t?.slice(0, 5) ?? ""}`
}

export function ConversationCard({ conv }: { conv: ConversationView }) {
  const [text, setText] = useState("")
  const [to, setTo] = useState(conv.targets[0]?.to ?? "")
  const [pending, start] = useTransition()
  const [showAll, setShowAll] = useState(false)
  const msgs = showAll ? conv.messages : conv.messages.slice(-6)

  function send() {
    start(async () => {
      const r = await replyAction({ to, conversation: conv.key, chatName: conv.title, text })
      if (r.error) toast.error(r.error)
      else {
        toast.success("Réponse envoyée")
        setText("")
      }
    })
  }

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{conv.title}</span>
        {conv.isGroup && (
          <Badge variant="secondary" className="gap-1">
            <Users className="size-3" /> Groupe
          </Badge>
        )}
        {conv.hasNew && <Badge>Nouveau</Badge>}
      </div>

      {conv.messages.length > msgs.length && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="self-start text-xs text-muted-foreground underline"
        >
          Voir les {conv.messages.length - msgs.length} messages précédents
        </button>
      )}

      <div className="flex flex-col gap-2">
        {msgs.map((m) => (
          <div
            key={m.id}
            className={cn(
              "max-w-[85%] rounded-lg px-3 py-2 text-sm",
              m.direction === "out"
                ? "self-end bg-primary text-primary-foreground"
                : "self-start bg-muted"
            )}
          >
            {m.direction === "in" && conv.isGroup && (
              <p className="text-xs font-medium opacity-80">{m.who}</p>
            )}
            {m.quoted && (
              <p className="mb-1 flex items-start gap-1 border-l-2 pl-2 text-xs opacity-70">
                <CornerUpLeft className="mt-0.5 size-3 shrink-0" />
                <span className="line-clamp-2">{m.quoted}</span>
              </p>
            )}
            <p className="whitespace-pre-wrap">{m.text}</p>
            <p className="mt-1 text-right text-[10px] opacity-70">
              {m.direction === "out" && m.sentBy ? `${m.sentBy} · ` : ""}
              {m.direction === "out" && conv.isGroup && m.who ? `${m.who} · ` : ""}
              {fmt(m.at)}
              {m.isNew ? " · nouveau" : ""}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        {conv.targets.length > 1 && (
          <select
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-9 rounded-md border bg-background px-2 text-sm"
            aria-label="Répondre à"
          >
            {conv.targets.map((t) => (
              <option key={t.to} value={t.to}>
                {t.label}
              </option>
            ))}
          </select>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder="Écrire une réponse…"
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim()) send()
            }}
          />
          <Button onClick={send} disabled={pending || !text.trim() || !to} aria-label="Envoyer">
            {pending ? <Loader2 className="animate-spin" /> : <Send />}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Envoi immédiat depuis le numéro du bot · Ctrl+Entrée pour envoyer
        </p>
      </div>
    </Card>
  )
}
