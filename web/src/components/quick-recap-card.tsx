"use client"

import { useState } from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card } from "@/components/ui/card"
import type { QuickRecap } from "@/lib/quick"

function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-")
  return `${d}/${m}/${y}`
}

export function QuickRecapCard({ recap }: { recap: QuickRecap }) {
  const [open, setOpen] = useState(false)
  const repondu = recap.answers.length
  const attendus = repondu + recap.sansReponse.length + recap.sansReponseGroupes
  const max = Math.max(1, ...recap.counts.map((c) => c.count))

  return (
    <Card id={recap.id} className="gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium whitespace-pre-wrap">{recap.question}</p>
          <p className="text-xs text-muted-foreground">
            {fmtDate(recap.date)} à {recap.heure} · par {recap.cree_par} · {recap.envois}{" "}
            destinataire{recap.envois > 1 ? "s" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {recap.programmes > 0 && <Badge variant="outline">{recap.programmes} programmé(s)</Badge>}
          {recap.erreurs > 0 && <Badge variant="destructive">{recap.erreurs} échec(s)</Badge>}
          <Badge variant="secondary">
            {repondu}/{attendus || recap.envoyes} réponse{repondu > 1 ? "s" : ""}
          </Badge>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {recap.counts.map((c) => (
          <div key={c.option} className="flex flex-col gap-1">
            <div className="flex justify-between text-sm">
              <span className="font-medium">{c.option}</span>
              <span className="tabular-nums">{c.count}</span>
            </div>
            <div className="h-2 rounded bg-muted">
              <div className="h-2 rounded bg-primary" style={{ width: `${(c.count / max) * 100}%` }} />
            </div>
          </div>
        ))}
        {(recap.sansReponse.length > 0 || recap.sansReponseGroupes > 0) && (
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Sans réponse</span>
            <span className="tabular-nums">{recap.sansReponse.length + recap.sansReponseGroupes}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        {open ? "Masquer le détail" : "Voir qui a répondu quoi"}
      </button>
      {open && (
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          {recap.counts.map((c) => (
            <div key={c.option}>
              <p className="font-medium">
                {c.option} ({c.count})
              </p>
              <p className="text-muted-foreground">{c.who.length ? c.who.join(", ") : "—"}</p>
            </div>
          ))}
          {recap.sansReponse.length > 0 && (
            <div>
              <p className="font-medium">Sans réponse ({recap.sansReponse.length})</p>
              <p className="text-muted-foreground">{recap.sansReponse.join(", ")}</p>
            </div>
          )}
          {recap.sansReponseGroupes > 0 && (
            <p className="text-muted-foreground sm:col-span-2">
              + {recap.sansReponseGroupes} membre(s) de groupe sans réponse.
            </p>
          )}
        </div>
      )}
    </Card>
  )
}
