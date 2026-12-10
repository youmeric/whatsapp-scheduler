"use client"

import { useActionState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { setPhoneAction, type PhoneState } from "@/app/(app)/profile/actions"

export function PhoneForm({ initial }: { initial: string }) {
  const [state, action, pending] = useActionState<PhoneState, FormData>(setPhoneAction, null)
  return (
    <form action={action} className="flex flex-col gap-2">
      <Label htmlFor="phone">Mon numéro WhatsApp</Label>
      <div className="flex gap-2">
        <Input
          id="phone"
          name="phone"
          defaultValue={initial}
          placeholder="06 12 34 56 78"
          inputMode="tel"
        />
        <Button type="submit" disabled={pending}>
          Enregistrer
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Utilisé par le bouton « M&apos;envoyer un test » du formulaire de message.
      </p>
      {state?.error && <p className="text-sm text-destructive">{state.error}</p>}
      {state?.ok && <p className="text-sm text-green-600">Enregistré.</p>}
    </form>
  )
}
