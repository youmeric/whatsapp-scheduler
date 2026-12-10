// Phone-number helpers.
// The two sheets use different formats:
//   - Feuille 1 (messages): "33650601057"            (raw digits, no '+', no '@c.us')
//   - Feuille 2 (recipients): "33780353168@c.us"     (digits + WhatsApp '@c.us' suffix)
// We normalize to digits-only for matching.

export function digitsOnly(phone: string | undefined | null): string {
  if (!phone) return ""
  return String(phone).replace(/\D/g, "")
}

/** Adresse d'un groupe WhatsApp ("<id>@g.us") ? */
export function isGroupAddress(addr: string | undefined | null): boolean {
  return !!addr && /@g\.us$/i.test(String(addr).trim())
}

/**
 * WhatsApp chat-id format expected by wppconnect / by your existing 10am send
 * workflow : "<digits>@c.us" pour un contact. Une adresse de groupe
 * ("<id>@g.us") est conservée telle quelle.
 */
export function toWhatsappAddress(phone: string | undefined | null): string {
  if (isGroupAddress(phone)) return String(phone).trim()
  const d = digitsOnly(phone)
  return d ? `${d}@c.us` : ""
}

/**
 * Normalise un numéro saisi à la main en format international sans "+" :
 *   "06 12 34 56 78" → "33612345678" (numéro français à 10 chiffres)
 *   "+33 6 12…" / "0033 6…" → "336…"
 * Renvoie "" si ça ne ressemble pas à un numéro.
 */
export function normalizePhone(input: string | undefined | null): string {
  const raw = String(input ?? "").trim()
  let d = digitsOnly(raw)
  if (!d) return ""
  if (d.startsWith("00")) d = d.slice(2)
  else if (/^0[1-9]\d{8}$/.test(d)) d = "33" + d.slice(1)
  return d.length >= 8 && d.length <= 15 ? d : ""
}

import type { Recipient } from "./types"

/**
 * Build a lookup `digits -> nom` so we can show recipient names in the
 * messages table even though the sheet stores phone numbers.
 */
export function buildRecipientNameByDigits(
  recipients: Recipient[]
): Map<string, string> {
  const map = new Map<string, string>()
  for (const r of recipients) {
    const key = digitsOnly(r.numero)
    if (key) map.set(key, r.nom)
  }
  return map
}

/**
 * Human label for a stored destinataire ("<digits>@c.us"): the matching
 * recipient's name if it's still in the carnet, otherwise the bare digits.
 * Used to show names instead of raw numbers in the destinataire selects.
 */
export function labelForAddress(
  address: string,
  recipients: Recipient[]
): string {
  const digits = digitsOnly(address)
  const match = recipients.find((r) => digitsOnly(r.numero) === digits)
  return match ? match.nom : digits
}
