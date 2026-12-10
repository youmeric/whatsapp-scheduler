"use client"

import { useTransition } from "react"
import { Database, Loader2, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { reimportSheetAction } from "@/app/(app)/whatsapp/actions"

export function StorageCard({
  sqlite,
  messages,
  pending,
  recipients,
  importInfo,
  canReimport,
}: {
  sqlite: boolean
  messages: number
  pending: number
  recipients: number
  importInfo: string | null
  canReimport: boolean
}) {
  const [busy, start] = useTransition()
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Database className="size-4" /> Stockage et envoi
          </CardTitle>
          <CardDescription>
            {sqlite
              ? "Messages et contacts stockés sur le serveur ; le site envoie lui-même les messages à l'heure prévue (vérification toutes les 30 s)."
              : "Mode historique : messages dans Google Sheets, envoi par le workflow n8n."}
          </CardDescription>
        </div>
        {sqlite && canReimport && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            title="Recopie les lignes du Google Sheet absentes du site (ne modifie ni ne duplique rien)"
            onClick={() =>
              start(async () => {
                const r = await reimportSheetAction()
                if (r.error) toast.error(r.error)
                else
                  toast.success(
                    `${r.messages} message(s) ajouté(s), ${r.messagesSkipped} déjà présent(s), ${r.recipients} contact(s)`
                  )
              })
            }
          >
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Réimporter le Sheet
          </Button>
        )}
      </CardHeader>
      {sqlite && (
        <CardContent className="grid gap-1 text-sm">
          <p>
            {messages} message(s) dont <b>{pending}</b> à venir · {recipients} contact(s)
          </p>
          {importInfo && (
            <p className="text-xs text-muted-foreground">Import Google Sheets : {importInfo}</p>
          )}
        </CardContent>
      )}
    </Card>
  )
}
