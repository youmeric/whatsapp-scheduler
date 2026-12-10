// Santé du site — appelée par la surveillance n8n (et tout outil externe,
// ex. UptimeRobot). Publique, sans donnée sensible.
//   200 { ok: true, bot: "ok" | "down" | "unknown" }

import { getDb } from "@/lib/db"
import { botReachableState } from "@/lib/scheduler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  try {
    getDb().prepare("SELECT 1").get() // la base répond
  } catch {
    return Response.json({ ok: false, error: "database" }, { status: 503 })
  }
  return Response.json({ ok: true, bot: botReachableState() })
}
