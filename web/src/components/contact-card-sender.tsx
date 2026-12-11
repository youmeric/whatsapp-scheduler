"use client"

import { useState, useTransition } from "react"
import { Contact, Loader2, Send } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { sendContactCardAction } from "@/app/(app)/whatsapp/actions"

export function ContactCardSender({
  defaultName,
  defaultIntro,
  contactsCount,
  siteGroups,
  waGroups,
  botNumber,
}: {
  defaultName: string
  defaultIntro: string
  contactsCount: number
  siteGroups: { id: number; nom: string; n: number }[]
  waGroups: { id: string; name: string }[]
  botNumber: string | null
}) {
  const [name, setName] = useState(defaultName)
  const [intro, setIntro] = useState(defaultIntro)
  const [cible, setCible] = useState("all")
  const [pending, start] = useTransition()

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Contact className="size-4" /> Fiche contact du bot
        </CardTitle>
        <CardDescription>
          Envoie la fiche contact du numéro du bot
          {botNumber ? ` (+${botNumber})` : ""} : un tap sur « Ajouter aux
          contacts » et les destinataires voient ce nom au lieu du numéro.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="cc-name">Nom affiché sur la fiche</Label>
          <Input id="cc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cc-intro">Message d&apos;accompagnement (envoyé juste avant)</Label>
          <Textarea id="cc-intro" rows={3} value={intro} onChange={(e) => setIntro(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cc-cible">Envoyer à</Label>
          <select
            id="cc-cible"
            value={cible}
            onChange={(e) => setCible(e.target.value)}
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          >
            <option value="all">Tous les contacts du carnet ({contactsCount}), en privé</option>
            {siteGroups.map((g) => (
              <option key={g.id} value={`site:${g.id}`}>
                Groupe du site « {g.nom} » ({g.n}), en privé
              </option>
            ))}
            {waGroups.map((g) => (
              <option key={g.id} value={`wa:${g.id}`}>
                Dans le groupe WhatsApp « {g.name} »
              </option>
            ))}
          </select>
        </div>
        <div>
          <Button
            disabled={pending || !name.trim() || !botNumber}
            onClick={() => {
              if (!confirm("Envoyer la fiche contact maintenant ?")) return
              start(async () => {
                const r = await sendContactCardAction({ name, intro, cible })
                if (r.error) toast.error(r.error)
                else
                  toast.success(
                    `${r.count} envoi(s) programmé(s) maintenant — ils partent un par un (onglet Envoyés).`
                  )
              })
            }}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Send />}
            Envoyer la fiche contact
          </Button>
          {!botNumber && (
            <p className="mt-1 text-xs text-muted-foreground">
              Disponible quand le bot est connecté.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
