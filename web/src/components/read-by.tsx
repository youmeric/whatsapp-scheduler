"use client"

import { Eye } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { digitsOnly } from "@/lib/phone"

/** « Lu par X/N » pour un message envoyé dans un groupe WhatsApp. */
export function ReadByButton({
  read,
  delivered,
  total,
  nameByDigits,
}: {
  read: string[]
  delivered: string[]
  total: number | null
  nameByDigits: Map<string, string>
}) {
  const name = (a: string) => nameByDigits.get(digitsOnly(a)) ?? digitsOnly(a)
  const label = total ? `Lu ${read.length}/${total}` : `Lu par ${read.length}`
  return (
    <Popover>
      <PopoverTrigger
        render={(props) => (
          <Button
            {...props}
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-xs"
            title="Qui a lu ce message dans le groupe"
          >
            <Eye className="size-3.5" />
            {label}
          </Button>
        )}
      />
      <PopoverContent className="w-72" align="start">
        <div className="flex flex-col gap-3 text-sm">
          <div>
            <p className="font-medium">Lu ({read.length})</p>
            <p className="text-xs text-muted-foreground">
              {read.length ? read.map(name).join(", ") : "Personne pour l'instant"}
            </p>
          </div>
          {delivered.length > 0 && (
            <div>
              <p className="font-medium">Reçu, pas encore lu ({delivered.length})</p>
              <p className="text-xs text-muted-foreground">{delivered.map(name).join(", ")}</p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Les membres qui ont désactivé les confirmations de lecture n&apos;apparaissent pas.
          </p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
