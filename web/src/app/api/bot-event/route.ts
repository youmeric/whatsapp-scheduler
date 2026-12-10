// Événements du bot WhatsApp (connexion / déconnexion).
// Auth : X-API-Key = N8N_API_KEY. Payload : { type: "connected"|"disconnected", state?, reason? }
//
// → bandeau temps réel sur le site (SSE)
// → notification push sur les appareils abonnés

import { checkApiKey } from "@/lib/api-key"
import { sendPush } from "@/lib/push"
import { broadcast } from "@/lib/sse-bus"
import { logAudit } from "@/lib/audit"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const denied = checkApiKey(request)
  if (denied) return denied
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const type = body?.type
  if (type !== "connected" && type !== "disconnected") {
    return Response.json({ ok: false, error: "Unknown type" }, { status: 400 })
  }
  const state = typeof body?.state === "string" ? body.state : ""
  const reason = typeof body?.reason === "string" ? body.reason : ""

  broadcast({ type: "bot", status: type })
  logAudit({ username: "bot", action: "bot_event", details: { type, state, reason } })

  const payload =
    type === "disconnected"
      ? {
          title: "⚠️ WhatsApp déconnecté",
          body: "Les messages programmés ne partiront pas. Ouvre la page WhatsApp pour rescanner le QR code.",
          url: "/whatsapp",
          tag: "bot-status",
        }
      : {
          title: "✅ WhatsApp reconnecté",
          body: "Le bot est de nouveau opérationnel.",
          url: "/whatsapp",
          tag: "bot-status",
        }

  // Notification push uniquement : les e-mails sont réservés à la panne du
  // site lui-même (surveillance n8n), pour éviter les doublons.
  await sendPush(payload).catch(() => 0)
  return Response.json({ ok: true })
}
