// Web Push (notifications sur téléphone / ordinateur, même site fermé).
//
// Les clés VAPID sont générées automatiquement au 1er usage et stockées en
// SQLite (table settings) : aucune configuration nécessaire. On peut les
// imposer avec VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.

import webpush from "web-push"
import {
  deletePushSubscription,
  getSetting,
  listPushSubscriptions,
  setSetting,
} from "./db"

let configured = false

export function getVapidPublicKey(): string {
  ensureConfigured()
  return (
    process.env.VAPID_PUBLIC_KEY?.trim() || getSetting("vapid_public_key") || ""
  )
}

function ensureConfigured(): void {
  if (configured) return
  let pub = process.env.VAPID_PUBLIC_KEY?.trim()
  let priv = process.env.VAPID_PRIVATE_KEY?.trim()
  if (!pub || !priv) {
    pub = getSetting("vapid_public_key") ?? undefined
    priv = getSetting("vapid_private_key") ?? undefined
    if (!pub || !priv) {
      const keys = webpush.generateVAPIDKeys()
      pub = keys.publicKey
      priv = keys.privateKey
      setSetting("vapid_public_key", pub)
      setSetting("vapid_private_key", priv)
      console.log("[push] clés VAPID générées")
    }
  }
  const contact = process.env.SITE_BASE_URL?.trim() || "mailto:admin@localhost"
  webpush.setVapidDetails(
    contact.startsWith("http") || contact.startsWith("mailto:")
      ? contact
      : `mailto:${contact}`,
    pub,
    priv
  )
  configured = true
}

export type PushPayload = {
  title: string
  body: string
  url?: string
  tag?: string
}

/**
 * Envoie une notification à tous les appareils abonnés (ou seulement à ceux
 * d'un utilisateur). Les abonnements expirés (404/410) sont nettoyés.
 */
export async function sendPush(
  payload: PushPayload,
  opts: { username?: string } = {}
): Promise<number> {
  ensureConfigured()
  const subs = listPushSubscriptions().filter(
    (s) => !opts.username || s.username.toLowerCase() === opts.username.toLowerCase()
  )
  let sent = 0
  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          JSON.parse(s.subscription),
          JSON.stringify(payload),
          { TTL: 60 * 60 * 12 }
        )
        sent++
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode
        if (code === 404 || code === 410) deletePushSubscription(s.endpoint)
        else console.error("[push] échec:", code ?? err)
      }
    })
  )
  return sent
}
