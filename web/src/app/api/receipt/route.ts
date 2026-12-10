// Accusé de lecture par membre (groupes) — appelé par le bot
// (message-receipt.update). Auth : X-API-Key = N8N_API_KEY.
// Payload : { id, participant: "<n>@c.us", read: bool, delivered: bool }

import { checkApiKey } from "@/lib/api-key"
import { setMessageReceipt } from "@/lib/db"
import { broadcast } from "@/lib/sse-bus"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const denied = checkApiKey(request)
  if (denied) return denied
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const id = typeof b?.id === "string" ? b.id : ""
  const participant = typeof b?.participant === "string" ? b.participant : ""
  if (!id || !participant) {
    return Response.json({ ok: false, error: "Missing id/participant" }, { status: 400 })
  }
  setMessageReceipt(id, participant, { read: b?.read === true, delivered: b?.delivered === true })
  broadcast({ type: "ack", id, ack: b?.read === true ? 3 : 2 })
  return Response.json({ ok: true })
}
