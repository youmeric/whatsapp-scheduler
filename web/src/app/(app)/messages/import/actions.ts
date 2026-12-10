"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth"
import {
  createPreparedRows,
  loadDirectory,
  parseImportText,
  prepareRows,
  type PreparedRow,
} from "@/lib/message-service"

export type ImportPreview = {
  rows: PreparedRow[]
  hasHeader: boolean
  /** Nombre de messages qui seront créés (lignes valides × destinataires). */
  total: number
  error?: string
}

export async function previewImportAction(text: string): Promise<ImportPreview> {
  const session = await getSession()
  if (!session) return { rows: [], hasHeader: false, total: 0, error: "Session expirée." }
  if (text.length > 500_000) {
    return { rows: [], hasHeader: false, total: 0, error: "Texte trop long." }
  }
  try {
    const { inputs, parseErrors, hasHeader } = parseImportText(text)
    if (inputs.length > 1000) {
      return { rows: [], hasHeader, total: 0, error: "1000 lignes maximum par import." }
    }
    const dir = await loadDirectory()
    const rows = prepareRows(inputs, dir, parseErrors)
    const total = rows
      .filter((r) => r.errors.length === 0)
      .reduce((n, r) => n + r.addresses.length, 0)
    return { rows, hasHeader, total }
  } catch (err) {
    return {
      rows: [],
      hasHeader: false,
      total: 0,
      error: err instanceof Error ? err.message : "Erreur inconnue",
    }
  }
}

export type ImportResult = {
  created?: number
  skipped?: number
  failures?: { ligne: number; destinataire: string; error: string }[]
  error?: string
}

/** Re-parse et crée côté serveur (on ne fait pas confiance à l'aperçu client). */
export async function runImportAction(text: string): Promise<ImportResult> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }
  try {
    const { inputs, parseErrors } = parseImportText(text)
    if (inputs.length > 1000) return { error: "1000 lignes maximum par import." }
    const dir = await loadDirectory()
    const rows = prepareRows(inputs, dir, parseErrors)
    const res = await createPreparedRows(rows, dir, {
      username: session.username,
      source: "import",
    })
    revalidatePath("/messages")
    return {
      created: res.created,
      skipped: rows.filter((r) => r.errors.length > 0).length,
      failures: res.failures.map((f) => ({
        ligne: f.index + 1,
        destinataire: f.destinataire,
        error: f.error,
      })),
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Erreur inconnue" }
  }
}
