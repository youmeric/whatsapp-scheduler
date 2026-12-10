// Vote de sondage WhatsApp — appelé par le bot (onPollResponse).
// Auth : X-API-Key = N8N_API_KEY. Payload : { id, voter, options: string[] }
// `id` = notre id de message ; `voter` = "<digits>@c.us" ; options vide = vote retiré.

import { checkApiKey } from "@/lib/api-key"
import { setPollVote } from "@/lib/db"
import { broadcast } from "@/lib/sse-bus"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const denied = checkApiKey(request)
  if (denied) return denied
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const id = typeof body?.id === "string" ? body.id.trim() : ""
  const voter = typeof body?.voter === "string" ? body.voter.trim() : ""
  const options = Array.isArray(body?.options)
    ? (body.options as unknown[]).map(String).slice(0, 12)
    : []
  if (!id || !voter) {
    return Response.json({ ok: false, error: "Missing id or voter" }, { status: 400 })
  }
  setPollVote(id, voter, options)
  broadcast({ type: "poll_vote", id })
  return Response.json({ ok: true })
}
