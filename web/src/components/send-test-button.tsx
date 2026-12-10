"use client"

import { useTransition } from "react"
import { Loader2, Send } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { sendTestAction } from "@/app/(app)/messages/actions"

/**
 * « M'envoyer un test » : à placer DANS un <form> de message. Envoie le
 * contenu actuel du formulaire, tout de suite, au numéro du profil.
 */
export function SendTestButton({ disabled }: { disabled?: boolean }) {
  const [pending, start] = useTransition()
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      disabled={disabled || pending}
      title="Envoie ce message maintenant sur ton propre WhatsApp pour vérifier le rendu"
      onClick={(e) => {
        const form = e.currentTarget.closest("form")
        if (!form) return
        const fd = new FormData(form)
        start(async () => {
          const r = await sendTestAction(fd)
          if (r?.error) toast.error(r.error)
          else toast.success("Test envoyé sur ton WhatsApp 📱")
        })
      }}
    >
      {pending ? <Loader2 className="animate-spin" /> : <Send />}
      M&apos;envoyer un test
    </Button>
  )
}
