// Récap des « Questions rapides » : tous les envois d'une même question
// (même groupe_envoi) regroupés, réponses comptées par choix.

import { digitsOnly } from "./phone"
import type { ScheduledMessage } from "./types"

export type QuickAnswer = { who: string; address: string; option: string; at?: string }

export type QuickRecap = {
  id: string // groupe_envoi
  question: string
  options: string[]
  date: string
  heure: string
  cree_par: string
  envois: number
  envoyes: number
  programmes: number
  erreurs: number
  /** Réponse par personne (dernier vote) */
  answers: QuickAnswer[]
  counts: { option: string; count: number; who: string[] }[]
  sansReponse: string[]
  /** Membres de groupes WhatsApp sans réponse (nombre seulement) */
  sansReponseGroupes: number
}

export function buildQuickRecaps(
  messages: ScheduledMessage[],
  votes: Record<string, { voter: string; options: string[]; updated_at?: string }[]>,
  nameOf: (address: string) => string,
  groupSize: (groupId: string) => number | null
): QuickRecap[] {
  const byGroup = new Map<string, ScheduledMessage[]>()
  for (const m of messages) {
    if (!m.question_rapide || !m.groupe_envoi) continue
    const list = byGroup.get(m.groupe_envoi) ?? []
    list.push(m)
    byGroup.set(m.groupe_envoi, list)
  }

  const recaps: QuickRecap[] = []
  for (const [id, rows] of byGroup) {
    const first = rows[0]
    const options = first.poll_options ?? []
    const answers: QuickAnswer[] = []
    const sansReponse: string[] = []
    let sansReponseGroupes = 0
    for (const r of rows) {
      const v = votes[r.id] ?? []
      if (r.destinataire.endsWith("@g.us")) {
        for (const x of v) {
          if (x.options[0]) {
            answers.push({ who: nameOf(x.voter), address: x.voter, option: x.options[0], at: x.updated_at })
          }
        }
        const size = groupSize(r.destinataire)
        if (r.envoye && size != null) sansReponseGroupes += Math.max(0, size - v.length)
      } else {
        // Contact : son propre vote (le dernier).
        const mine = v.filter((x) => digitsOnly(x.voter) === digitsOnly(r.destinataire)).pop() ?? v[v.length - 1]
        if (mine?.options[0]) {
          answers.push({ who: nameOf(r.destinataire), address: r.destinataire, option: mine.options[0], at: mine.updated_at })
        } else if (r.envoye) {
          sansReponse.push(nameOf(r.destinataire))
        }
      }
    }
    const counts = options.map((o) => {
      const who = answers.filter((a) => a.option === o).map((a) => a.who)
      return { option: o, count: who.length, who }
    })
    // Réponses à un choix inconnu (option renommée…) : regroupées à part.
    for (const a of answers) {
      if (!options.includes(a.option) && !counts.some((c) => c.option === a.option)) {
        const who = answers.filter((x) => x.option === a.option).map((x) => x.who)
        counts.push({ option: a.option, count: who.length, who })
      }
    }
    recaps.push({
      id,
      question: first.message,
      options,
      date: first.date_envoi,
      heure: first.heure_envoi ?? "10:00",
      cree_par: first.cree_par,
      envois: rows.length,
      envoyes: rows.filter((r) => r.envoye).length,
      programmes: rows.filter((r) => !r.envoye && !r.erreur).length,
      erreurs: rows.filter((r) => r.erreur).length,
      answers,
      counts,
      sansReponse,
      sansReponseGroupes,
    })
  }
  return recaps.sort((a, b) => `${b.date} ${b.heure}`.localeCompare(`${a.date} ${a.heure}`))
}
