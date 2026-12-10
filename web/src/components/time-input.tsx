"use client"

import { Input } from "@/components/ui/input"

/**
 * Heure d'envoi libre (HH:MM, n'importe quelle minute de 00:00 à 23:59).
 * Champ natif : roue sur mobile, saisie clavier sur ordinateur.
 */
export function TimeInput({
  value,
  onChange,
  id,
}: {
  value: string
  onChange: (v: string) => void
  id?: string
}) {
  return (
    <Input
      id={id}
      type="time"
      step={60}
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => {
        // Champ vidé → on revient à 10:00 (valeur par défaut historique).
        if (!e.target.value) onChange("10:00")
      }}
      className="w-full tabular-nums"
    />
  )
}
