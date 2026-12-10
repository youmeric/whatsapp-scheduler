// Événements du bot WhatsApp (connexion / déconnexion).
// Auth : X-API-Key = N8N_API_KEY. Payload : { type: "connected"|"disconnected", state?, reason? }
//
// Les micro-coupures (WhatsApp ferme la connexion, le bot se reconnecte tout
// seul quelques secondes plus tard) sont fréquentes et sans conséquence : on
// ne prévient que si le bot est TOUJOURS déconnecté après un délai de grâce
// (BOT_ALERT_DELAY_MIN, 3 min par défaut). « Reconnecté » n'est notifié que
// si « déconnecté » l'a été.

import { checkApiKey } from "@/lib/api-key"
import { sendPush } from "@/lib/push"
import { broadcast } from "@/lib/sse-bus"
import { logAudit } from "@/lib/audit"
import { getBotStatus } from "@/lib/bot"

export const runtime = "nodejs"

declare global {
  var __botAlert:
    | { timer: ReturnType<typeof setTimeout> | null; notifiedDown: boolean; reason: string }
    | undefined
}

function graceMs(): number {
  const min = Number(process.env.BOT_ALERT_DELAY_MIN ?? 3)
  return (Number.isFinite(min) && min >= 0 ? min : 3) * 60_000
}

async function confirmDisconnected(): Promise<void> {
  const a = globalThis.__botAlert!
  a.timer = null
  // Vérifie l'état réel : le bot a pu se reconnecter sans que l'événement
  // « connected » nous parvienne.
  const status = await getBotStatus().catch(() => null)
  if (status?.ready) return
  a.notifiedDown = true
  broadcast({ type: "bot", status: "disconnected" })
  const needsQr = !!status?.qr || a.reason === "qr" || a.reason === "loggedOut"
  await sendPush({
    title: "⚠️ WhatsApp déconnecté",
    body: needsQr
      ? "Le téléphone doit être relié à nouveau : ouvre la page WhatsApp pour scanner le QR code."
      : `Le bot ne s'est pas reconnecté depuis ${Math.round(graceMs() / 60_000)} min : les messages programmés attendent.`,
    url: "/whatsapp",
    tag: "bot-status",
  }).catch(() => 0)
}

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
  logAudit({ username: "bot", action: "bot_event", details: { type, state, reason } })

  const a = (globalThis.__botAlert ??= { timer: null, notifiedDown: false, reason: "" })

  if (type === "disconnected") {
    // Déjà signalé, ou déjà en attente de confirmation : rien de plus.
    if (!a.notifiedDown && !a.timer) {
      a.reason = reason
      // Appareil délié : inutile d'attendre, il faut rescanner.
      const delay = reason === "loggedOut" ? 0 : graceMs()
      a.timer = setTimeout(() => void confirmDisconnected(), delay)
    }
    return Response.json({ ok: true, notified: a.notifiedDown })
  }

  // connected
  if (a.timer) {
    // Micro-coupure : reconnecté avant la fin du délai → aucune notification.
    clearTimeout(a.timer)
    a.timer = null
    return Response.json({ ok: true, notified: false })
  }
  if (a.notifiedDown) {
    a.notifiedDown = false
    broadcast({ type: "bot", status: "connected" })
    await sendPush({
      title: "✅ WhatsApp reconnecté",
      body: "Le bot est de nouveau opérationnel ; les messages en attente partent.",
      url: "/whatsapp",
      tag: "bot-status",
    }).catch(() => 0)
  }
  return Response.json({ ok: true })
}
