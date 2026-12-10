// Sauvegarde à la demande de la base (messages, contacts, utilisateurs,
// modèles, journal…) — appelée chaque nuit par n8n pour une copie hors du
// serveur (Google Drive). Auth : X-API-Key = N8N_API_KEY.

import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkApiKey } from "@/lib/api-key"
import { getDb } from "@/lib/db"
import { nowLocalDateTime } from "@/lib/datetime"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const denied = checkApiKey(request)
  if (denied) return denied
  const stamp = nowLocalDateTime().replace(/[: ]/g, "-")
  const tmp = join(tmpdir(), `wa-backup-${stamp}-${process.pid}.db`)
  try {
    await getDb().backup(tmp) // copie cohérente, même pendant les écritures
    const buf = readFileSync(tmp)
    return new Response(buf, {
      headers: {
        "Content-Type": "application/vnd.sqlite3",
        "Content-Disposition": `attachment; filename="whatsapp-scheduler-${stamp}.db"`,
        "Content-Length": String(buf.length),
      },
    })
  } finally {
    rmSync(tmp, { force: true })
  }
}
