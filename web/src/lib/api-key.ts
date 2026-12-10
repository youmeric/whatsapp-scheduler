import crypto from "node:crypto"

/**
 * Vérifie le header X-API-Key (= N8N_API_KEY) des appels machine → site
 * (n8n, bot). Renvoie une Response d'erreur, ou null si OK.
 */
export function checkApiKey(request: Request): Response | null {
  const expected = process.env.N8N_API_KEY
  if (!expected) {
    return Response.json({ ok: false, error: "Server not configured" }, { status: 500 })
  }
  const given = Buffer.from(request.headers.get("x-api-key") ?? "")
  const exp = Buffer.from(expected)
  if (given.length !== exp.length || !crypto.timingSafeEqual(given, exp)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 })
  }
  return null
}
