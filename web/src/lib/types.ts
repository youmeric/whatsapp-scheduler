// Domain types for the WhatsApp scheduler

export type ScheduledMessage = {
  id: string
  date_envoi: string // ISO date "YYYY-MM-DD"
  /**
   * Optional send-time as "HH:MM" (24h). Defaults to "10:00" when omitted.
   * Requires a `heure_envoi` column in the Google Sheet AND an updated n8n
   * workflow that compares the column to the current time. If the column is
   * missing, n8n will simply ignore this field and keep sending at 10am.
   */
  heure_envoi?: string
  destinataire: string // recipient name (matched against recipients list)
  message: string
  envoye: boolean
  cree_par: string // username
  cree_le: string // datetime "YYYY-MM-DD HH:MM:SS" (Europe/Paris)
  /**
   * Optional attachment. Stored as a full URL pointing to /api/files/<uuid>.<ext>
   * on this site. n8n must fetch this URL and forward it to the bot, which
   * uses wppconnect's sendFile / sendImage to attach the media to the message.
   * Both columns must exist in the Google Sheet for the field to round-trip.
   */
  attachment_url?: string
  attachment_filename?: string
  /**
   * Optional error message. Rempli par n8n (sortie error du HTTP Request) quand
   * un envoi a échoué, via une colonne `erreur` dans le Google Sheet. Vide/absent
   * = pas d'erreur. Si la colonne n'existe pas, le champ reste undefined.
   */
  erreur?: string
  /**
   * Message en pause : ne doit pas être envoyé tant que true. Nécessite une
   * colonne `pause` dans le Google Sheet ET une condition dans l'IF n8n
   * (pause != TRUE). Si la colonne n'existe pas, le champ reste false.
   */
  pause?: boolean
  /**
   * Type de message : "text" (défaut) ou "poll" (sondage WhatsApp).
   * Pour un sondage : `message` = la question, `poll_options` = les choix,
   * `poll_multi` = réponses multiples autorisées.
   * Nécessite les colonnes `type`, `poll_options`, `poll_multi` dans le Sheet
   * et le support dans le bot (client.sendPollMessage).
   */
  type?: "text" | "poll" | "event" | "contact"
  poll_options?: string[]
  poll_multi?: boolean
  /** Date/heure réelle d'envoi "YYYY-MM-DD HH:MM:SS" (mode STORAGE=sqlite). */
  envoye_le?: string
  /** Message envoyé puis supprimé « pour tout le monde » sur WhatsApp. */
  supprime?: boolean
  /** Message envoyé puis modifié sur WhatsApp. */
  modifie?: boolean
  /** Envoi de test (« M'envoyer un test ») — historique uniquement. */
  test?: boolean
  /** Événement WhatsApp (type "event") : `message` = titre. Dates "YYYY-MM-DDTHH:MM". */
  event_start?: string
  event_end?: string
  event_location?: string
  event_description?: string
  /** Groupe : notifier tous les membres (mention invisible). */
  mention_all?: boolean
  /** Sondage / événement : relancer les non-répondants N heures après l'envoi. */
  relance_heures?: number
  relance_faite?: boolean
  /** Série sans fin : règle de répétition (la suivante est créée à l'envoi). */
  serie_recur?: "daily" | "weekdays" | "weekly" | "monthly"
  /** Texte d'origine de la série (avant remplacement des variables). */
  serie_source?: string
  /** Question rapide : identifiant commun à tous les envois d'une même question. */
  groupe_envoi?: string
  question_rapide?: boolean
  /** Fiche contact du bot (type "contact") : nom affiché sur la fiche. */
  contact_name?: string
  /** Question rapide : notification push à chaque réponse. */
  notify_votes?: boolean
}

export type Recipient = {
  nom: string
  numero: string // phone number in international format
}

/**
 * Groupe / liste de diffusion de destinataires — stocké en SQLite côté site.
 * `numeros` = liste de numéros (chiffres uniquement) référençant des contacts
 * de la feuille 2. Permet d'ajouter tout un groupe d'un clic dans le formulaire.
 */
export type RecipientGroup = {
  id: number
  nom: string
  numeros: string[]
  cree_par: string
  cree_le: string
}

/**
 * Template du message — stocké en SQLite côté site, indépendant de Google Sheet.
 * Permet de sauvegarder des messages réutilisables (rappels, anniversaires, …).
 */
export type Template = {
  id: number
  nom: string
  contenu: string
  cree_par: string
  cree_le: string
  attachment_url?: string
  attachment_filename?: string
}

/**
 * Entrée du journal d'audit. Tracée à chaque création / modification /
 * suppression de message ou utilisateur.
 */
export type AuditLog = {
  id: number
  username: string
  action: string
  target: string | null
  details: string | null
  created_at: string
}

// SessionUser type is defined in lib/auth.ts (with role).

/** Message reçu par le bot (réponse citée ou message privé). */
export type IncomingMessage = {
  id: number
  from_addr: string
  push_name: string
  chat: string
  chat_name: string
  text: string
  reply_to: string | null
  received_at: string
  lu: boolean
  direction: "in" | "out"
  sent_by: string | null
}
