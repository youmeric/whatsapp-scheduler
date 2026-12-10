"use client"

import { useEffect, useState } from "react"
import { CheckCircle2, Loader2, QrCode, TriangleAlert } from "lucide-react"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"

type Status = {
  configured: boolean
  reachable: boolean
  ready: boolean
  state?: string
  qr?: string | null
  qrAt?: string | null
  queue?: number
  error?: string
}

/** Interroge /api/bot/status toutes les 4 s (QR renouvelé ~ toutes les 20 s). */
export function WhatsappStatusPanel() {
  const [status, setStatus] = useState<Status | null>(null)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const res = await fetch("/api/bot/status", { cache: "no-store" })
        const data = (await res.json()) as Status
        if (active) setStatus(data)
      } catch {
        if (active) setStatus({ configured: true, reachable: false, ready: false })
      }
    }
    load()
    const id = setInterval(load, 4000)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          Connexion
          {status === null ? (
            <Loader2 className="size-4 animate-spin" />
          ) : status.ready ? (
            <Badge className="bg-green-600 text-white hover:bg-green-600">Connecté</Badge>
          ) : (
            <Badge variant="destructive">Déconnecté</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {status?.state ? <>État WhatsApp : <code>{status.state}</code></> : "—"}
          {typeof status?.queue === "number" && status.queue > 0 && (
            <> · {status.queue} envoi(s) dans la file</>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status && !status.reachable && (
          <p className="flex items-start gap-2 text-sm text-destructive">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            Bot injoignable ({status.error ?? "pas de réponse"}). Vérifie que le
            conteneur tourne et que BOT_URL est correct.
          </p>
        )}
        {status?.error && status.reachable && (
          <p className="flex items-start gap-2 text-sm text-amber-600 dark:text-amber-400">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" /> {status.error}
          </p>
        )}
        {status?.ready && (
          <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 className="size-4" /> Tout va bien : les messages
            programmés partiront normalement.
          </p>
        )}
        {status && !status.ready && status.qr && (
          <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={status.qr}
              alt="QR code WhatsApp"
              className="size-64 rounded-md border bg-white p-2"
            />
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>Ouvre WhatsApp (Business) sur le téléphone du bot.</li>
              <li>
                Menu ⋮ → <b>Appareils connectés</b> → <b>Connecter un appareil</b>.
              </li>
              <li>Scanne ce QR code. La page se met à jour toute seule.</li>
              <li className="text-muted-foreground">
                <QrCode className="mr-1 inline size-3.5" />
                Le QR se renouvelle automatiquement toutes les ~20 secondes.
              </li>
            </ol>
          </div>
        )}
        {status && !status.ready && status.reachable && !status.qr && (
          <p className="text-sm text-muted-foreground">
            Pas de QR disponible pour l&apos;instant (démarrage en cours ?). Si
            ça dure, redémarre le conteneur du bot.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
