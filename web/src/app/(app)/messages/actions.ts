"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { randomUUID } from "node:crypto"
import { getSession } from "@/lib/auth"
import { getUserPhone, isAdminOrAbove } from "@/lib/db"
import { MAX_OCCURRENCES, isRecurRule, seriesDates } from "@/lib/recurrence"
import { logAudit } from "@/lib/audit"
import { nowLocalDateTime } from "@/lib/datetime"
import { digitsOnly, toWhatsappAddress } from "@/lib/phone"
import { botSendNow } from "@/lib/bot"
import {
  hasContactTokens,
  hasPersonalizationTokens,
  personalizeMessage,
} from "@/lib/personalize"
import {
  deleteMessage,
  getMessages,
  getRecipients,
  postMessage,
  putMessage,
} from "@/lib/data"
import type { ScheduledMessage } from "@/lib/types"

const DT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

function readEventFields(formData: FormData) {
  const start = String(formData.get("event_start") ?? "").trim()
  const end = String(formData.get("event_end") ?? "").trim()
  const location = String(formData.get("event_location") ?? "").trim().slice(0, 200)
  const description = String(formData.get("event_description") ?? "").trim().slice(0, 1000)
  return {
    ...(DT_RE.test(start) ? { event_start: start } : {}),
    ...(DT_RE.test(end) && end > start ? { event_end: end } : {}),
    ...(location ? { event_location: location } : {}),
    ...(description ? { event_description: description } : {}),
  }
}

export type CreateMessageState = { error?: string; created?: number } | null

const TIME_RE = /^([0-1]\d|2[0-3]):([0-5]\d)$/



export async function createMessageAction(
  _prev: CreateMessageState,
  formData: FormData
): Promise<CreateMessageState> {
  const session = await getSession()
  if (!session) {
    return { error: "Session expirée." }
  }

  const date_envoi = String(formData.get("date_envoi") ?? "")
  const heure_envoi_raw = String(formData.get("heure_envoi") ?? "").trim()
  // Multiple recipients: "destinataires" is a comma-separated list of
  // "<digits>@c.us" addresses. Fall back to the legacy single "destinataire"
  // field for backward compatibility (e.g. during a rolling deploy).
  const destinataires = Array.from(
    new Set(
      String(formData.get("destinataires") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
  )
  if (destinataires.length === 0) {
    const single = String(formData.get("destinataire") ?? "").trim()
    if (single) destinataires.push(single)
  }
  const message = String(formData.get("message") ?? "").trim()
  const attachment_url_raw = String(formData.get("attachment_url") ?? "").trim()
  const attachment_filename_raw = String(
    formData.get("attachment_filename") ?? ""
  ).trim()

  // Sondage. type="poll" → message = question, poll_options = choix ("a|b|c").
  const isPoll = String(formData.get("type") ?? "text") === "poll"
  const pollOptions = String(formData.get("poll_options") ?? "")
    .split("|")
    .map((o) => o.trim())
    .filter(Boolean)
  const pollMulti = String(formData.get("poll_multi") ?? "") === "on"

  // Événement WhatsApp : message = titre ; dates "YYYY-MM-DDTHH:MM".
  const isEvent = String(formData.get("type") ?? "text") === "event"
  const eventFields = readEventFields(formData)
  const mentionAll = String(formData.get("mention_all") ?? "") === "on"
  // Question rapide : sondage à choix unique, un récap commun par date d'envoi.
  const isQuick = isPoll && String(formData.get("question_rapide") ?? "") === "on"
  const notifyVotes = isQuick && String(formData.get("notify_votes") ?? "") === "on"
  const groupeByDate = new Map<string, string>()
  const relanceHeures = Number(formData.get("relance_heures") ?? "") || undefined

  // Répétition : "none" ou une règle (daily / weekdays / weekly / monthly),
  // bornée par un nombre d'envois, une date de fin, ou sans fin.
  const recurRaw = String(formData.get("recur") ?? "none")
  const recur = isRecurRule(recurRaw) ? recurRaw : "none"
  const recurEnd = String(formData.get("recur_end") ?? "count")
  const recurUntil = String(formData.get("recur_until") ?? "")
  const recurCountRaw = Number(formData.get("recur_count") ?? "1")
  const recurCount = Math.min(
    Math.max(Number.isFinite(recurCountRaw) ? recurCountRaw : 1, 1),
    MAX_OCCURRENCES
  )
  const forever = recur !== "none" && recurEnd === "forever"

  // Validation
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date_envoi)) {
    return { error: "Date invalide." }
  }
  let heure_envoi: string | undefined
  if (heure_envoi_raw) {
    if (!TIME_RE.test(heure_envoi_raw)) {
      return { error: "Heure invalide (format HH:MM attendu)." }
    }
    heure_envoi = heure_envoi_raw
  }
  if (destinataires.length === 0) {
    return { error: "Sélectionnez au moins un destinataire." }
  }
  if (!message) {
    return {
      error: isPoll
        ? "La question du sondage ne peut pas être vide."
        : "Le message ne peut pas être vide.",
    }
  }
  if (message.length > 1500) {
    return { error: "Message trop long (max 1500 caractères)." }
  }
  if (isEvent && !eventFields.event_start) {
    return { error: "Indique la date et l'heure de début de l'événement." }
  }
  if (isPoll) {
    if (pollOptions.length < 2) {
      return { error: "Un sondage nécessite au moins 2 choix." }
    }
    if (pollOptions.length > 12) {
      return { error: "Un sondage accepte 12 choix maximum." }
    }
  }

  // Dates à créer. Série sans fin : seule la 1re occurrence est créée, la
  // suivante l'est automatiquement à chaque envoi.
  let dates: string[] = [date_envoi]
  if (recur !== "none" && !forever) {
    if (recurEnd === "until") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(recurUntil) || recurUntil < date_envoi) {
        return { error: "Date de fin de répétition invalide." }
      }
      dates = seriesDates(date_envoi, recur, { until: recurUntil })
    } else {
      dates = seriesDates(date_envoi, recur, { count: recurCount })
    }
  }

  const attachment_url = attachment_url_raw || undefined
  const attachment_filename = attachment_filename_raw || undefined

  // Rotation mode: only meaningful when there's a recurrence. Instead of the
  // cross-product, each successive send goes to the next recipient in the
  // roster (cycling), e.g. week 1 → A, week 2 → B, week 3 → A…
  const rotation =
    String(formData.get("rotation") ?? "") === "on" && recur !== "none" && !forever

  // Build the (destinataire, date) jobs to create.
  const jobs: { destinataire: string; date: string }[] = []
  if (rotation) {
    dates.forEach((d, i) => {
      jobs.push({ destinataire: destinataires[i % destinataires.length], date: d })
    })
  } else {
    // One message per (recipient × date): N recipients × M dates rows.
    for (const destinataire of destinataires) {
      for (const d of dates) jobs.push({ destinataire, date: d })
    }
  }

  // Personnalisation. Les tokens de date ({date}, {semaine}…) utilisent la
  // date de chaque ligne ; les tokens contact ({nom}/{prenom}/{numero})
  // nécessitent le carnet, qu'on ne récupère que si besoin.
  const needsPerso = hasPersonalizationTokens(message)
  let nomByDigits: Map<string, string> | null = null
  if (hasContactTokens(message)) {
    try {
      const carnet = await getRecipients()
      nomByDigits = new Map(carnet.map((r) => [digitsOnly(r.numero), r.nom]))
    } catch {
      nomByDigits = new Map() // en cas d'échec, tokens contact → vide
    }
  }

  const total = jobs.length
  let createdCount = 0
  const cree_le = nowLocalDateTime()
  for (const job of jobs) {
    const id = randomUUID()
    const finalMessage = needsPerso
      ? personalizeMessage(message, {
          nom: nomByDigits?.get(digitsOnly(job.destinataire)) ?? "",
          numero: job.destinataire,
          date: job.date,
        })
      : message
    const result = await postMessage({
      id,
      date_envoi: job.date,
      ...(heure_envoi ? { heure_envoi } : {}),
      destinataire: job.destinataire,
      message: finalMessage,
      cree_par: session.username,
      cree_le,
      // Un sondage / événement n'a pas de pièce jointe.
      ...(!isPoll && !isEvent && attachment_url ? { attachment_url } : {}),
      ...(!isPoll && !isEvent && attachment_filename ? { attachment_filename } : {}),
      ...(isPoll
        ? { type: "poll", poll_options: pollOptions, poll_multi: pollMulti }
        : {}),
      ...(isEvent ? { type: "event" as const, ...eventFields } : {}),
      ...(mentionAll && job.destinataire.endsWith("@g.us") ? { mention_all: true } : {}),
      ...((isPoll || isEvent) && relanceHeures ? { relance_heures: relanceHeures } : {}),
      ...(forever ? { serie_recur: recur, serie_source: message } : {}),
      ...(isQuick
        ? {
            question_rapide: true,
            poll_multi: false,
            groupe_envoi:
              groupeByDate.get(job.date) ??
              (groupeByDate.set(job.date, randomUUID()), groupeByDate.get(job.date)!),
            ...(notifyVotes ? { notify_votes: true } : {}),
          }
        : {}),
    })
    if (!result.ok) {
      // Stop on first error; report partial success if any.
      if (createdCount === 0) {
        return { error: `Erreur lors de l'enregistrement : ${result.error}` }
      }
      return {
        error: `Enregistré ${createdCount}/${total}, puis erreur : ${result.error}`,
      }
    }
    logAudit({
      username: session.username,
      action: "create_message",
      target: id,
      details: {
        date_envoi: job.date,
        destinataire: job.destinataire,
        ...(heure_envoi ? { heure_envoi } : {}),
        recurring: recur !== "none",
        ...(forever ? { serie: "sans fin" } : {}),
        ...(rotation ? { rotation: true } : {}),
      },
    })
    createdCount++
  }

  revalidatePath("/messages")
  redirect(`/messages?created=${createdCount}`)
}

export type DeleteMessageState = { ok?: boolean; error?: string } | null

export async function deleteMessageAction(
  formData: FormData
): Promise<DeleteMessageState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const id = String(formData.get("id") ?? "").trim()
  if (!id) return { error: "ID manquant." }

  // Permission check.
  if (!isAdminOrAbove(session.role)) {
    const messages = await getMessages()
    const target = messages.find((m) => m.id === id)
    if (!target) return { error: "Message introuvable." }
    if (target.cree_par !== session.username) {
      return {
        error: "Tu ne peux supprimer que les messages que tu as créés.",
      }
    }
  }

  const result = await deleteMessage(id)
  if (!result.ok) {
    return { error: `Erreur : ${result.error}` }
  }

  logAudit({
    username: session.username,
    action: "delete_message",
    target: id,
  })
  revalidatePath("/messages")
  return { ok: true }
}

// ---------- Bulk delete ----------

export type BulkDeleteState = {
  ok?: boolean
  error?: string
  deleted?: number
  failed?: number
} | null

export async function bulkDeleteMessagesAction(
  formData: FormData
): Promise<BulkDeleteState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const idsRaw = String(formData.get("ids") ?? "")
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  if (ids.length === 0) return { error: "Aucun message sélectionné." }

  // For non-admins, refetch and filter to owned messages only.
  let allowedIds = ids
  if (!isAdminOrAbove(session.role)) {
    const messages = await getMessages()
    const ownedIdSet = new Set(
      messages.filter((m) => m.cree_par === session.username).map((m) => m.id)
    )
    allowedIds = ids.filter((id) => ownedIdSet.has(id))
    if (allowedIds.length === 0) {
      return { error: "Tu ne peux supprimer que les messages que tu as créés." }
    }
  }

  let deleted = 0
  let failed = 0
  for (const id of allowedIds) {
    const r = await deleteMessage(id)
    if (r.ok) {
      deleted++
    } else {
      failed++
    }
  }

  logAudit({
    username: session.username,
    action: "bulk_delete_message",
    details: { requested: ids.length, deleted, failed },
  })
  revalidatePath("/messages")
  return { ok: failed === 0, deleted, failed }
}

// Reconstruit TOUTES les colonnes modifiables à partir du message existant.
// Indispensable car le nœud n8n "Update row" est en mapping manuel : toute
// colonne non fournie serait écrasée par du vide. Chaque PUT renvoie donc la
// ligne complète, puis on écrase seulement les champs voulus.
function fullRow(m: ScheduledMessage) {
  return {
    date_envoi: m.date_envoi,
    heure_envoi: m.heure_envoi ?? "10:00",
    destinataire: m.destinataire,
    message: m.message,
    attachment_url: m.attachment_url ?? "",
    attachment_filename: m.attachment_filename ?? "",
    type: m.type ?? "text",
    poll_options: m.poll_options ?? [],
    poll_multi: m.poll_multi ?? false,
    pause: m.pause ?? false,
    erreur: m.erreur ?? "",
    envoye: m.envoye ?? false,
  }
}

// ---------- Retry (échec d'envoi) ----------

export type RetryMessageState = { ok?: boolean; error?: string } | null

/**
 * "Réessayer" un message en échec : on efface le champ `erreur` et on s'assure
 * que envoye=false. Le message redevient un simple "à venir en retard" que le
 * workflow n8n de rattrapage (heure passée + envoye != TRUE) renverra au
 * prochain passage.
 */
export async function retryMessageAction(
  formData: FormData
): Promise<RetryMessageState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const id = String(formData.get("id") ?? "").trim()
  if (!id) return { error: "ID manquant." }

  const messages = await getMessages()
  const target = messages.find((m) => m.id === id)
  if (!target) return { error: "Message introuvable." }
  if (
    !isAdminOrAbove(session.role) &&
    target.cree_par !== session.username
  ) {
    return { error: "Tu ne peux réessayer que les messages que tu as créés." }
  }

  const result = await putMessage(id, {
    ...fullRow(target),
    erreur: "",
    envoye: false,
  })
  if (!result.ok) return { error: `Erreur : ${result.error}` }

  logAudit({
    username: session.username,
    action: "update_message",
    target: id,
    details: { retry: true },
  })
  revalidatePath("/messages")
  return { ok: true }
}

// ---------- Pause / reprise ----------

export type PauseMessageState = { ok?: boolean; error?: string } | null

export async function setPauseMessageAction(
  formData: FormData
): Promise<PauseMessageState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const id = String(formData.get("id") ?? "").trim()
  if (!id) return { error: "ID manquant." }
  const pause = String(formData.get("pause") ?? "") === "on"

  const messages = await getMessages()
  const target = messages.find((m) => m.id === id)
  if (!target) return { error: "Message introuvable." }
  if (target.envoye) {
    return { error: "Ce message a déjà été envoyé." }
  }
  if (
    !isAdminOrAbove(session.role) &&
    target.cree_par !== session.username
  ) {
    return { error: "Tu ne peux gérer que les messages que tu as créés." }
  }

  const result = await putMessage(id, {
    ...fullRow(target),
    pause,
  })
  if (!result.ok) return { error: `Erreur : ${result.error}` }

  logAudit({
    username: session.username,
    action: "update_message",
    target: id,
    details: { pause },
  })
  revalidatePath("/messages")
  return { ok: true }
}

// ---------- Message update ----------

export type UpdateMessageState = { ok?: boolean; error?: string } | null

export async function updateMessageAction(
  _prev: UpdateMessageState,
  formData: FormData
): Promise<UpdateMessageState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const id = String(formData.get("id") ?? "").trim()
  if (!id) return { error: "ID manquant." }

  const date_envoi = String(formData.get("date_envoi") ?? "")
  const heure_envoi_raw = String(formData.get("heure_envoi") ?? "").trim()
  const destinataire = String(formData.get("destinataire") ?? "")
  const message = String(formData.get("message") ?? "").trim()
  const attachment_url = String(formData.get("attachment_url") ?? "").trim()
  const attachment_filename = String(
    formData.get("attachment_filename") ?? ""
  ).trim()
  const isPoll = String(formData.get("type") ?? "text") === "poll"
  const pollOptions = String(formData.get("poll_options") ?? "")
    .split("|")
    .map((o) => o.trim())
    .filter(Boolean)
  const pollMulti = String(formData.get("poll_multi") ?? "") === "on"

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date_envoi)) {
    return { error: "Date invalide." }
  }
  let heure_envoi: string | undefined
  if (heure_envoi_raw) {
    if (!TIME_RE.test(heure_envoi_raw)) {
      return { error: "Heure invalide (HH:MM)." }
    }
    heure_envoi = heure_envoi_raw
  }
  if (!destinataire) return { error: "Sélectionnez un destinataire." }
  if (!message) {
    return {
      error: isPoll
        ? "La question du sondage ne peut pas être vide."
        : "Le message ne peut pas être vide.",
    }
  }
  if (message.length > 1500) {
    return { error: "Message trop long (max 1500 caractères)." }
  }
  if (isPoll && (pollOptions.length < 2 || pollOptions.length > 12)) {
    return { error: "Un sondage nécessite entre 2 et 12 choix." }
  }

  // Re-fetch the target to enforce permissions and prevent editing sent messages.
  const messages = await getMessages()
  const target = messages.find((m) => m.id === id)
  if (!target) return { error: "Message introuvable." }
  if (target.envoye) {
    return { error: "Ce message a déjà été envoyé, il ne peut plus être modifié." }
  }
  if (
    !isAdminOrAbove(session.role) &&
    target.cree_par !== session.username
  ) {
    return {
      error: "Tu ne peux modifier que les messages que tu as créés.",
    }
  }

  // On repart de la ligne complète (préserve pause/erreur/envoye et évite
  // d'écraser des colonnes), puis on applique les champs édités.
  const result = await putMessage(id, {
    ...fullRow(target),
    date_envoi,
    heure_envoi: heure_envoi ?? target.heure_envoi ?? "10:00",
    destinataire,
    message,
    type: isPoll ? "poll" : "text",
    poll_options: isPoll ? pollOptions : [],
    poll_multi: isPoll ? pollMulti : false,
    // Un sondage n'a pas de pièce jointe.
    attachment_url: isPoll ? "" : attachment_url,
    attachment_filename: isPoll ? "" : attachment_filename,
    // Série sans fin : les prochaines occurrences reprennent le texte modifié.
    ...(target.serie_recur ? { serie_source: message } : {}),
  })
  if (!result.ok) {
    return { error: `Erreur : ${result.error}` }
  }

  logAudit({
    username: session.username,
    action: "update_message",
    target: id,
    details: {
      date_envoi,
      destinataire,
      ...(heure_envoi ? { heure_envoi } : {}),
    },
  })
  revalidatePath("/messages")
  return { ok: true }
}

// ---------- Envoi de test (immédiat, vers le numéro de l'utilisateur) ----------

export type SendTestState = { ok?: boolean; error?: string } | null

/**
 * Envoie tout de suite le message du formulaire au numéro renseigné dans le
 * profil de l'utilisateur, directement via le bot (pas de ligne dans le Sheet).
 * Les variables sont remplacées comme pour le 1er destinataire sélectionné.
 */
export async function sendTestAction(formData: FormData): Promise<SendTestState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const phone = getUserPhone(session.username)
  if (!phone) {
    return { error: "Renseigne d'abord ton numéro WhatsApp dans « Mon profil »." }
  }

  const message = String(formData.get("message") ?? "").trim()
  const isPoll = String(formData.get("type") ?? "text") === "poll"
  const pollOptions = String(formData.get("poll_options") ?? "")
    .split("|")
    .map((o) => o.trim())
    .filter(Boolean)
  const attachment_url = String(formData.get("attachment_url") ?? "").trim()
  const attachment_filename = String(formData.get("attachment_filename") ?? "").trim()
  if (!message && !attachment_url) return { error: "Message vide." }
  if (isPoll && pollOptions.length < 2) return { error: "Il faut au moins 2 choix." }
  const isEvent = String(formData.get("type") ?? "text") === "event"
  const eventFields = readEventFields(formData)
  if (isEvent && !eventFields.event_start) return { error: "Indique la date de début de l'événement." }

  const firstDest = String(formData.get("destinataires") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)[0]
  const date = String(formData.get("date_envoi") ?? "") || nowLocalDateTime().slice(0, 10)
  let finalMessage = message
  if (hasPersonalizationTokens(message)) {
    let nom = ""
    if (firstDest && hasContactTokens(message)) {
      try {
        const carnet = await getRecipients()
        nom =
          carnet.find((r) => digitsOnly(r.numero) === digitsOnly(firstDest))?.nom ?? ""
      } catch {
        // ignore
      }
    }
    finalMessage = personalizeMessage(message, { nom, numero: firstDest ?? "", date })
  }

  const testId = randomUUID()
  const r = await botSendNow({
    id: testId,
    to: toWhatsappAddress(phone),
    message: finalMessage,
    ...(isPoll
      ? { type: "poll" as const, poll_options: pollOptions, poll_multi: String(formData.get("poll_multi") ?? "") === "on" }
      : isEvent
        ? { type: "event" as const, ...eventFields }
        : {
            ...(attachment_url ? { attachment_url } : {}),
            ...(attachment_filename ? { attachment_filename } : {}),
          }),
  })
  if (!r.ok) return { error: `Échec de l'envoi : ${r.error}` }
  logAudit({ username: session.username, action: "test_message", target: phone })

  // Historique : le test apparaît dans « Envoyés » (badge Test), et peut être
  // modifié / supprimé comme un vrai message.
  const { isSqliteStorage, storeInsertMessage } = await import("@/lib/store")
  if (isSqliteStorage()) {
    const now = nowLocalDateTime()
    storeInsertMessage({
      id: testId,
      date_envoi: now.slice(0, 10),
      heure_envoi: now.slice(11, 16),
      destinataire: toWhatsappAddress(phone),
      message: finalMessage,
      envoye: true,
      envoye_le: now,
      test: true,
      cree_par: session.username,
      cree_le: now,
      ...(isPoll
        ? { type: "poll" as const, poll_options: pollOptions, poll_multi: String(formData.get("poll_multi") ?? "") === "on" }
        : isEvent
          ? { type: "event" as const, ...eventFields }
          : {
              ...(attachment_url ? { attachment_url } : {}),
              ...(attachment_filename ? { attachment_filename } : {}),
            }),
    })
    revalidatePath("/messages")
  }
  return { ok: true }
}

// ---------- Après envoi : supprimer pour tous / modifier ----------

/** Fenêtres WhatsApp : suppression pour tous ≈ 2 jours, modification 15 min. */
const REVOKE_WINDOW_MS = 48 * 3600_000
const EDIT_WINDOW_MS = 15 * 60_000

function sentAgeMs(envoyeLe?: string): number | null {
  if (!envoyeLe) return null
  const t = new Date(envoyeLe.replace(" ", "T")).getTime()
  return Number.isFinite(t) ? Date.now() - t : null
}

async function loadSentTarget(id: string) {
  const session = await getSession()
  if (!session) return { error: "Session expirée." } as const
  const { isSqliteStorage, storeGetMessage } = await import("@/lib/store")
  if (!isSqliteStorage()) return { error: "Disponible uniquement en mode STORAGE=sqlite." } as const
  const target = storeGetMessage(id)
  if (!target) return { error: "Message introuvable." } as const
  if (!target.envoye) return { error: "Ce message n'a pas encore été envoyé." } as const
  if (target.supprime) return { error: "Ce message a déjà été supprimé." } as const
  if (!isAdminOrAbove(session.role) && target.cree_par !== session.username) {
    return { error: "Tu ne peux gérer que les messages que tu as créés." } as const
  }
  return { session, target } as const
}

export async function revokeSentMessageAction(
  id: string
): Promise<{ ok?: boolean; error?: string }> {
  const r = await loadSentTarget(id)
  if ("error" in r) return { error: r.error }
  const age = sentAgeMs(r.target.envoye_le)
  if (age !== null && age > REVOKE_WINDOW_MS) {
    return { error: "Trop tard : WhatsApp ne permet de supprimer pour tous que pendant ~2 jours." }
  }
  const { botDeleteSent } = await import("@/lib/bot")
  const res = await botDeleteSent(id)
  if (!res.ok) return { error: `Échec : ${res.error}` }
  const { storeMarkRevoked } = await import("@/lib/store")
  storeMarkRevoked(id)
  logAudit({
    username: r.session.username,
    action: "update_message",
    target: id,
    details: { revoked: true },
  })
  revalidatePath("/messages")
  return { ok: true }
}

export async function editSentMessageAction(
  id: string,
  message: string
): Promise<{ ok?: boolean; error?: string }> {
  const r = await loadSentTarget(id)
  if ("error" in r) return { error: r.error }
  const text = message.trim()
  if (!text) return { error: "Le message ne peut pas être vide." }
  if (text.length > 1500) return { error: "Message trop long (max 1500 caractères)." }
  if (r.target.type !== "text" || r.target.attachment_url) {
    return { error: "Seuls les messages texte (sans pièce jointe) peuvent être modifiés." }
  }
  const age = sentAgeMs(r.target.envoye_le)
  if (age !== null && age > EDIT_WINDOW_MS) {
    return { error: "Trop tard : WhatsApp ne permet de modifier un message que pendant 15 minutes." }
  }
  const { botEditSent } = await import("@/lib/bot")
  const res = await botEditSent(id, text)
  if (!res.ok) return { error: `Échec : ${res.error}` }
  const { storeMarkEdited } = await import("@/lib/store")
  storeMarkEdited(id, text)
  logAudit({
    username: r.session.username,
    action: "update_message",
    target: id,
    details: { edited_after_send: true },
  })
  revalidatePath("/messages")
  return { ok: true }
}
