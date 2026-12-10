// État du bot + QR code à scanner (admins uniquement : scanner le QR lie un
// téléphone au bot).

import { getSession } from "@/lib/auth"
import { isAdminOrAbove } from "@/lib/db"
import { getBotStatus } from "@/lib/bot"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const session = await getSession()
  if (!session || !isAdminOrAbove(session.role)) {
    return Response.json({ error: "Forbidden" }, { status: 403 })
  }
  return Response.json(await getBotStatus())
}
