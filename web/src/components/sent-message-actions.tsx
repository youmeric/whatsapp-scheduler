"use client"

import { useState, useTransition } from "react"
import { Ban, Loader2, PencilLine } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  editSentMessageAction,
  revokeSentMessageAction,
} from "@/app/(app)/messages/actions"
import type { ScheduledMessage } from "@/lib/types"

const REVOKE_WINDOW_MS = 48 * 3600_000
const EDIT_WINDOW_MS = 15 * 60_000

function ageMs(envoyeLe?: string): number | null {
  if (!envoyeLe) return null
  const t = new Date(envoyeLe.replace(" ", "T")).getTime()
  return Number.isFinite(t) ? Date.now() - t : null
}

/**
 * Actions sur un message DÉJÀ ENVOYÉ : modifier (15 min, texte seul) et
 * supprimer pour tout le monde (~2 jours). Rien ne s'affiche hors délai.
 */
export function SentMessageActions({ message }: { message: ScheduledMessage }) {
  const [pending, start] = useTransition()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(message.message)
  // Instant d'affichage figé au montage (règle de pureté du rendu React).
  const [age] = useState(() => ageMs(message.envoye_le))

  if (!message.envoye || message.supprime || age === null) return null
  const canRevoke = age <= REVOKE_WINDOW_MS
  const canEdit =
    age <= EDIT_WINDOW_MS && (message.type ?? "text") === "text" && !message.attachment_url
  if (!canRevoke && !canEdit) return null

  return (
    <>
      {canEdit && (
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o)
            if (o) setText(message.message)
          }}
        >
          <DialogTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground size-9 md:size-7"
                aria-label="Modifier le message envoyé"
                title="Modifier le message envoyé (15 min après l'envoi)"
              >
                <PencilLine />
              </Button>
            }
          />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Modifier le message envoyé</DialogTitle>
              <DialogDescription>
                Le destinataire verra le nouveau texte avec la mention « Modifié ».
                Possible pendant 15 minutes après l&apos;envoi.
              </DialogDescription>
            </DialogHeader>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} />
            <DialogFooter>
              <DialogClose
                render={
                  <Button type="button" variant="ghost">
                    Annuler
                  </Button>
                }
              />
              <Button
                disabled={pending || !text.trim() || text.trim() === message.message}
                onClick={() =>
                  start(async () => {
                    const r = await editSentMessageAction(message.id, text)
                    if (r.error) toast.error(r.error)
                    else {
                      toast.success("Message modifié sur WhatsApp")
                      setOpen(false)
                    }
                  })
                }
              >
                {pending ? <Loader2 className="animate-spin" /> : null}
                Modifier
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {canRevoke && (
        <Button
          variant="ghost"
          size="icon"
          disabled={pending}
          className="text-muted-foreground hover:text-destructive size-9 md:size-7"
          aria-label="Supprimer pour tout le monde"
          title="Supprimer pour tout le monde sur WhatsApp (~2 jours après l'envoi)"
          onClick={() => {
            if (
              !confirm(
                "Supprimer ce message pour tout le monde sur WhatsApp ? Le destinataire verra « Ce message a été supprimé »."
              )
            )
              return
            start(async () => {
              const r = await revokeSentMessageAction(message.id)
              if (r.error) toast.error(r.error)
              else toast.success("Message supprimé sur WhatsApp")
            })
          }}
        >
          {pending ? <Loader2 className="animate-spin" /> : <Ban />}
        </Button>
      )}
    </>
  )
}
