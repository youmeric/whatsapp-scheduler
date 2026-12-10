// Message reçu par le bot (réponse citée à un de nos messages, ou message
// privé) → boîte « Réponses » du site + notification.
// Auth : X-API-Key = N8N_API_KEY.

import { checkApiKey } from "@/lib/api-key"
import { isSqliteStorage, storeInsertIncoming, storeListRecipients } from "@/lib/store"
import { nowLocalDateTime } from "@/lib/datetime"
import { sendPush } from "@/lib/push"
import { broadcast } from "@/lib/sse-bus"
import { digitsOnly } from "@/lib/phone"

export const runtime = "nodejs"

function toLocal(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return nowLocalDateTime()
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export async function POST(request: Request) {
  const denied = checkApiKey(request)
  if (denied) return denied
  if (!isSqliteStorage()) return Response.json({ ok: true, ignored: true })
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const str = (v: unknown) => (typeof v === "string" ? v : "")
  const text = str(b?.text).slice(0, 4000)
  const from = str(b?.from)
  if (!text || !from) return Response.json({ ok: false, error: "Missing text/from" }, { status: 400 })

  const inserted = storeInsertIncoming({
    wa_id: str(b?.wa_id) || `${from}-${Date.now()}`,
    from_addr: from,
    push_name: str(b?.push_name),
    chat: str(b?.chat) || from,
    chat_name: str(b?.chat_name),
    text,
    reply_to: str(b?.reply_to) || null,
    received_at: toLocal(str(b?.at)),
  })
  if (!inserted) return Response.json({ ok: true, duplicate: true })

  const contact = storeListRecipients().find((r) => digitsOnly(r.numero) === digitsOnly(from))
  const who = contact?.nom || str(b?.push_name) || digitsOnly(from)
  const where = str(b?.chat_name) ? ` (${str(b?.chat_name)})` : ""
  broadcast({ type: "incoming", from: who })
  await sendPush({
    title: `💬 ${who}${where}`,
    body: text.slice(0, 200),
    url: "/reponses",
    tag: "incoming",
  }).catch(() => 0)
  return Response.json({ ok: true })
}
