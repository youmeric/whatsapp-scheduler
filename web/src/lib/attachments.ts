// Bibliothèque des pièces jointes : enregistrement (site, connecteur Claude),
// liste avec le nom d'origine, et résolution d'une référence (id, nom, URL).

import { randomUUID } from "node:crypto"
import { existsSync, readdirSync, statSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { getDb, listTemplates } from "./db"
import { nowLocalDateTime } from "./datetime"
import {
  MAX_UPLOAD_BYTES,
  extToMime,
  getUploadsDir,
  isSafeFilename,
  resolveUploadExt,
} from "./uploads"

let migrated = false
function db() {
  const d = getDb()
  if (!migrated) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS uploads_meta (
        filename TEXT PRIMARY KEY,
        original_name TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `)
    migrated = true
  }
  return d
}

export function siteBaseUrl(): string {
  return (process.env.SITE_BASE_URL ?? "").trim().replace(/\/+$/, "")
}

export function fileUrl(filename: string): string {
  return `${siteBaseUrl()}/api/files/${filename}`
}

/** Nom du fichier stocké ("<uuid>.<ext>") à partir d'une URL /api/files/… */
export function storedNameFromUrl(url: string): string | null {
  const m = url.match(/\/api\/files\/([^/?#]+)/)
  return m && isSafeFilename(m[1]) ? m[1] : null
}

export function rememberUpload(filename: string, originalName: string, size: number): void {
  db()
    .prepare(
      `INSERT INTO uploads_meta (filename, original_name, size, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(filename) DO UPDATE SET original_name = excluded.original_name`
    )
    .run(filename, originalName, size, nowLocalDateTime())
}

/** Enregistre un fichier dans uploads/ et renvoie sa référence. */
export async function saveAttachment(
  buffer: Buffer,
  originalName: string,
  mime = ""
): Promise<{ filename: string; url: string; original_name: string; size: number }> {
  if (buffer.length === 0) throw new Error("Fichier vide")
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`Fichier trop volumineux (max ${MAX_UPLOAD_BYTES / 1024 / 1024} Mo)`)
  }
  const ext = resolveUploadExt({ mime, filename: originalName })
  if (!ext) throw new Error(`Type de fichier non autorisé (${originalName})`)
  const dir = getUploadsDir()
  if (!existsSync(dir)) await mkdir(dir, { recursive: true })
  const filename = `${randomUUID()}.${ext}`
  await writeFile(join(dir, filename), buffer)
  const name = /\.[a-z0-9]+$/i.test(originalName) ? originalName : `${originalName}.${ext}`
  rememberUpload(filename, name, buffer.length)
  return { filename, url: fileUrl(filename), original_name: name, size: buffer.length }
}

/** Lien de partage Google Drive / Dropbox → lien de téléchargement direct. */
function directDownloadUrl(url: string): string {
  const drive = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?.*id=)([\w-]+)/)
  if (drive) return `https://drive.google.com/uc?export=download&id=${drive[1]}`
  if (/dropbox\.com\//.test(url)) return url.replace(/[?&]dl=0/, "").replace(/(\?|$)/, "?dl=1&")
  return url
}

/** Télécharge un fichier depuis une URL publique (https) et l'enregistre. */
export async function saveAttachmentFromUrl(url: string, name?: string) {
  let u: URL
  try {
    u = new URL(directDownloadUrl(url.trim()))
  } catch {
    throw new Error("URL invalide")
  }
  if (u.protocol !== "https:") throw new Error("Seules les URL https sont acceptées")
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(u.hostname)) {
    throw new Error("Adresse non autorisée")
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 30_000)
  try {
    const res = await fetch(u, { signal: controller.signal, redirect: "follow" })
    if (!res.ok) throw new Error(`Téléchargement impossible (HTTP ${res.status})`)
    const len = Number(res.headers.get("content-length") || 0)
    if (len > MAX_UPLOAD_BYTES) throw new Error("Fichier trop volumineux (max 16 Mo)")
    const buffer = Buffer.from(await res.arrayBuffer())
    const mime = (res.headers.get("content-type") || "").split(";")[0]
    const fromHeader = res.headers
      .get("content-disposition")
      ?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1]
    const fromPath = decodeURIComponent(u.pathname.split("/").pop() || "")
    const original =
      name?.trim() || (fromHeader ? decodeURIComponent(fromHeader) : "") || fromPath || "fichier"
    return await saveAttachment(buffer, original, mime)
  } finally {
    clearTimeout(timeout)
  }
}

export type LibraryItem = {
  id: string // nom stocké "<uuid>.<ext>"
  nom: string // nom d'origine
  type: string
  taille_ko: number
  ajoute_le: string
  url: string
  utilise_par: string[]
}

/**
 * Toutes les pièces jointes du serveur, avec leur nom d'origine (table
 * uploads_meta, sinon nom trouvé dans les messages / modèles qui les utilisent).
 */
export function listAttachments(): LibraryItem[] {
  const dir = getUploadsDir()
  if (!existsSync(dir)) return []
  const meta = new Map(
    (
      db().prepare("SELECT filename, original_name, created_at FROM uploads_meta").all() as {
        filename: string
        original_name: string
        created_at: string
      }[]
    ).map((r) => [r.filename, r])
  )
  const usedBy = new Map<string, Set<string>>()
  const nameFromUse = new Map<string, string>()
  const note = (url: string | null | undefined, label: string, name?: string | null) => {
    const f = url ? storedNameFromUrl(url) : null
    if (!f) return
    if (!usedBy.has(f)) usedBy.set(f, new Set())
    usedBy.get(f)!.add(label)
    if (name && !nameFromUse.has(f)) nameFromUse.set(f, name)
  }
  for (const t of listTemplates()) note(t.attachment_url, `modèle « ${t.nom} »`, t.attachment_filename)
  try {
    const rows = getDb()
      .prepare(
        "SELECT attachment_url, attachment_filename, COUNT(*) AS n FROM messages WHERE attachment_url IS NOT NULL GROUP BY attachment_url"
      )
      .all() as { attachment_url: string; attachment_filename: string | null; n: number }[]
    for (const r of rows) note(r.attachment_url, `${r.n} message(s)`, r.attachment_filename)
  } catch {
    // table messages absente (mode Google Sheets)
  }

  return readdirSync(dir)
    .filter((f) => isSafeFilename(f))
    .map((f) => {
      const st = statSync(join(dir, f))
      const m = meta.get(f)
      const ext = f.split(".").pop()
      return {
        id: f,
        nom: m?.original_name || nameFromUse.get(f) || f,
        type: extToMime(ext) ?? ext ?? "",
        taille_ko: Math.round(st.size / 1024),
        ajoute_le: m?.created_at ?? st.mtime.toISOString().slice(0, 16).replace("T", " "),
        url: fileUrl(f),
        utilise_par: [...(usedBy.get(f) ?? [])],
      }
    })
    .sort((a, b) => b.ajoute_le.localeCompare(a.ajoute_le))
}

/**
 * Retrouve une pièce jointe à partir de ce que Claude (ou un humain) donne :
 * id stocké, URL /api/files/…, ou nom d'origine (insensible à la casse).
 */
export function resolveAttachment(
  ref: string
): { url: string; filename: string } | { error: string } {
  const r = ref.trim()
  if (!r) return { error: "pièce jointe vide" }
  const all = listAttachments()
  const stored = storedNameFromUrl(r) ?? (isSafeFilename(r) ? r : null)
  const byId = stored ? all.find((a) => a.id === stored) : undefined
  if (byId) return { url: byId.url, filename: byId.nom }
  const lower = r.toLowerCase()
  const byName = all.filter((a) => a.nom.toLowerCase() === lower)
  if (byName.length >= 1) return { url: byName[0].url, filename: byName[0].nom } // le plus récent
  const partial = all.filter((a) => a.nom.toLowerCase().includes(lower))
  if (partial.length === 1) return { url: partial[0].url, filename: partial[0].nom }
  if (partial.length > 1) {
    return {
      error: `pièce jointe « ${r} » ambiguë (${partial
        .slice(0, 4)
        .map((a) => a.nom)
        .join(", ")})`,
    }
  }
  return { error: `pièce jointe inconnue « ${r} » (voir lister_pieces_jointes)` }
}
