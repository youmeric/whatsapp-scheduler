// Sauvegarde automatique quotidienne de la base SQLite (utilisateurs, modèles,
// groupes, accusés, votes, journal…) dans <dossier de la base>/backups/.
//
//   BACKUP_KEEP_DAYS  nombre de sauvegardes conservées (30 par défaut, 0 = désactivé)
//
// Utilise l'API de sauvegarde en ligne de SQLite : cohérente même pendant
// que le site écrit dans la base.

import { existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { getDb } from "./db"

declare global {
  var __backupTimer: ReturnType<typeof setInterval> | undefined
}

function backupDir(): string {
  const dbPath = process.env.DATABASE_PATH?.trim()
    ? resolve(process.env.DATABASE_PATH.trim())
    : resolve(process.cwd(), "data", "app.db")
  return join(dirname(dbPath), "backups")
}

function today(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export async function runBackupIfNeeded(): Promise<string | null> {
  const keep = Number(process.env.BACKUP_KEEP_DAYS ?? 30)
  if (!Number.isFinite(keep) || keep <= 0) return null
  const dir = backupDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const file = join(dir, `app-${today()}.db`)
  if (existsSync(file)) return null

  await getDb().backup(file)
  console.log(`[backup] ${file}`)

  const old = readdirSync(dir)
    .filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    .sort()
  for (const f of old.slice(0, Math.max(0, old.length - keep))) {
    try {
      unlinkSync(join(dir, f))
    } catch {
      // ignore
    }
  }
  return file
}

export function startBackupScheduler(): void {
  if (globalThis.__backupTimer) return
  const tick = () =>
    runBackupIfNeeded().catch((err) => console.error("[backup] échec:", err))
  setTimeout(tick, 60_000) // laisse le serveur démarrer
  globalThis.__backupTimer = setInterval(tick, 60 * 60_000) // vérifie toutes les heures
}
