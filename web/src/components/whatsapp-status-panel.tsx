"use client"

import { useEffect, useState, useTransition } from "react"
import { CheckCircle2, KeyRound, Loader2, LogOut, QrCode, TriangleAlert } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  logoutBotAction,
  requestPairingCodeAction,
} from "@/app/(app)/whatsapp/actions"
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
  pairingCode?: string | null
  queue?: number
  error?: string
}

/** Interroge /api/bot/status toutes les 4 s (QR renouvelé ~ toutes les 20 s). */
export function WhatsappStatusPanel() {
  const [status, setStatus] = useState<Status | null>(null)
  const [phone, setPhone] = useState("")
  const [code, setCode] = useState<string | null>(null)
  const [pending, start] = useTransition()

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
        {status && !status.ready && status.reachable && (
          <div className="flex flex-col gap-2 rounded-md border p-3">
            <p className="flex items-center gap-2 text-sm font-medium">
              <KeyRound className="size-4" /> Ou lier avec un code (sans scanner)
            </p>
            <p className="text-xs text-muted-foreground">
              Numéro du téléphone du bot, puis sur ce téléphone : Appareils connectés →
              Connecter un appareil → « Connecter avec un numéro de téléphone » → saisir le code.
            </p>
            <div className="flex gap-2">
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="06 12 34 56 78"
                inputMode="tel"
              />
              <Button
                disabled={pending || !phone.trim()}
                onClick={() =>
                  start(async () => {
                    const r = await requestPairingCodeAction(phone)
                    if (r.error) toast.error(r.error)
                    else setCode(r.code ?? null)
                  })
                }
              >
                {pending ? <Loader2 className="animate-spin" /> : null}
                Obtenir le code
              </Button>
            </div>
            {(code || status.pairingCode) && (
              <p className="font-mono text-2xl tracking-[0.3em]">
                {code || status.pairingCode}
              </p>
            )}
          </div>
        )}
        {status?.ready && (
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => {
                if (
                  !confirm(
                    "Délier ce numéro ? Plus aucun message ne partira jusqu'à ce qu'un téléphone soit de nouveau lié (QR ou code)."
                  )
                )
                  return
                start(async () => {
                  const r = await logoutBotAction()
                  if (r.error) toast.error(r.error)
                  else toast.success("Numéro délié : un nouveau QR va s'afficher")
                })
              }}
            >
              <LogOut /> Délier / changer de numéro
            </Button>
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
