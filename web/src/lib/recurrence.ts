// Règles de répétition des messages programmés.

export type RecurRule = "daily" | "weekdays" | "weekly" | "monthly"

export const RECUR_RULES: RecurRule[] = ["daily", "weekdays", "weekly", "monthly"]

export function isRecurRule(v: unknown): v is RecurRule {
  return typeof v === "string" && (RECUR_RULES as string[]).includes(v)
}

function parse(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(y, m - 1, d)
}
function fmt(dt: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`
}

/** n-ième occurrence (0 = départ) — calculée depuis le départ, sans dérive (31 → 30/28…). */
export function occurrence(start: string, rule: RecurRule, n: number): string {
  const base = parse(start)
  if (rule === "monthly") {
    const day = base.getDate()
    const dt = new Date(base.getFullYear(), base.getMonth() + n, 1)
    const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate()
    dt.setDate(Math.min(day, last))
    return fmt(dt)
  }
  if (rule === "weekly") {
    base.setDate(base.getDate() + 7 * n)
    return fmt(base)
  }
  if (rule === "daily") {
    base.setDate(base.getDate() + n)
    return fmt(base)
  }
  // weekdays : n jours ouvrés (lun-ven) après le départ
  let left = n
  while (left > 0) {
    base.setDate(base.getDate() + 1)
    const wd = base.getDay()
    if (wd !== 0 && wd !== 6) left--
  }
  return fmt(base)
}

/** Occurrence suivant `date` (pour une série sans fin). */
export function nextOccurrence(date: string, rule: RecurRule): string {
  return occurrence(date, rule, 1)
}

export const MAX_OCCURRENCES = 366

/** Dates d'une série bornée : `count` occurrences, ou jusqu'à `until` inclus. */
export function seriesDates(
  start: string,
  rule: RecurRule,
  end: { count: number } | { until: string }
): string[] {
  const out: string[] = []
  for (let i = 0; i < MAX_OCCURRENCES; i++) {
    const d = occurrence(start, rule, i)
    if ("count" in end ? i >= end.count : d > end.until) break
    out.push(d)
  }
  return out
}

export const RECUR_LABEL: Record<RecurRule, string> = {
  daily: "tous les jours",
  weekdays: "en semaine (lun-ven)",
  weekly: "toutes les semaines",
  monthly: "tous les mois",
}
