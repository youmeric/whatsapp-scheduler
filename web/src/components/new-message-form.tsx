"use client"

import { useActionState, useMemo, useState, useTransition } from "react"
import {
  CalendarIcon,
  Check,
  ChevronDownIcon,
  FileText,
  ListChecks,
  CircleCheck,
  CalendarCheck,
  MessageSquare,
  Paperclip,
  Plus,
  Repeat,
  Search,
  Trash2,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { TimeInput } from "@/components/time-input"
import { Calendar } from "@/components/ui/calendar"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { MessageEditor } from "@/components/message-editor"
import {
  AttachmentPicker,
  type AttachmentValue,
} from "@/components/attachment-picker"
import { cn } from "@/lib/utils"
import { digitsOnly, isGroupAddress, toWhatsappAddress } from "@/lib/phone"
import { SendTestButton } from "@/components/send-test-button"
import { seriesDates } from "@/lib/recurrence"
import type { Recipient, RecipientGroup, Template } from "@/lib/types"
import {
  createMessageAction,
  type CreateMessageState,
} from "@/app/(app)/messages/actions"

const MAX_LEN = 1500

const dateFormatter = new Intl.DateTimeFormat("fr-FR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
})

function toIsoDate(d: Date): string {
  // Use local-date components so the chosen day matches what the user sees.
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}


type RecurOption = "none" | "daily" | "weekdays" | "weekly" | "monthly"
type RecurEnd = "count" | "until" | "forever"

// Value → label maps so base-ui's <SelectValue> shows the label (not the raw
// value like "none") in the trigger when the popup is closed.
const RECUR_ITEMS: Record<string, string> = {
  none: "Pas de répétition",
  daily: "Tous les jours",
  weekdays: "En semaine (lun-ven)",
  weekly: "Toutes les semaines",
  monthly: "Tous les mois",
}
const RECUR_END_ITEMS: Record<string, string> = {
  count: "Nombre d'envois",
  until: "Jusqu'au…",
  forever: "Sans fin",
}
const RECUR_COUNTS = [2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 26, 52]
const RECUR_COUNT_ITEMS: Record<string, string> = Object.fromEntries(
  RECUR_COUNTS.map((n) => [String(n), `${n} envois`])
)

export function NewMessageForm({
  recipients,
  templates = [],
  groups = [],
  initialMessage,
  initialDestinataires,
  initialHeure,
  initialType,
}: {
  recipients: Recipient[]
  templates?: Template[]
  groups?: RecipientGroup[]
  /** Optional prefill (used when duplicating an existing message). */
  initialMessage?: string
  initialDestinataires?: string[]
  initialHeure?: string
  initialType?: "quick"
}) {
  const [date, setDate] = useState<Date | undefined>(undefined)
  const [heure, setHeure] = useState<string>(initialHeure ?? "10:00")
  const [destinataires, setDestinataires] = useState<string[]>(
    initialDestinataires ?? []
  )
  const [message, setMessage] = useState<string>(initialMessage ?? "")
  const [type, setType] = useState<"text" | "poll" | "event" | "quick">(initialType ?? "text")
  // Question rapide = sondage à choix unique envoyé à chacun, avec récap global.
  const pollLike = type === "poll" || type === "quick"
  const [notifyVotes, setNotifyVotes] = useState<boolean>(false)
  const [eventStart, setEventStart] = useState<string>("")
  const [mentionAll, setMentionAll] = useState<boolean>(false)
  const [pollOptions, setPollOptions] = useState<string[]>(
    initialType === "quick" ? ["Oui", "Non"] : ["", ""]
  )
  const [pollMulti, setPollMulti] = useState<boolean>(false)
  const [recur, setRecur] = useState<RecurOption>("none")
  const [recurCount, setRecurCount] = useState<string>("4")
  const [recurEnd, setRecurEnd] = useState<RecurEnd>("count")
  const [recurUntil, setRecurUntil] = useState<string>("")
  const [rotation, setRotation] = useState<boolean>(false)
  const [templateId, setTemplateId] = useState<string>("")
  const [attachment, setAttachment] = useState<AttachmentValue>(null)
  const [isPending, startTransition] = useTransition()
  const [state, formAction] = useActionState<CreateMessageState, FormData>(
    async (prev, fd) => {
      const next = await createMessageAction(prev, fd)
      if (next?.error) {
        toast.error(next.error)
      }
      return next
    },
    null
  )

  const today = startOfToday()
  const charsLeft = MAX_LEN - message.length
  const validPollOptions = pollOptions
    .map((o) => o.trim())
    .filter(Boolean)
  const canSubmit =
    !!date &&
    destinataires.length > 0 &&
    message.trim().length > 0 &&
    charsLeft >= 0 &&
    (!pollLike || validPollOptions.length >= 2) &&
    (type !== "event" || eventStart.length > 0) &&
    (recur === "none" || recurEnd !== "until" || /^\d{4}-\d{2}-\d{2}$/.test(recurUntil))

  function setOption(i: number, val: string) {
    setPollOptions((prev) => prev.map((o, idx) => (idx === i ? val : o)))
  }
  function addOption() {
    setPollOptions((prev) => (prev.length >= 12 ? prev : [...prev, ""]))
  }
  function removeOption(i: number) {
    setPollOptions((prev) =>
      prev.length <= 2 ? prev : prev.filter((_, idx) => idx !== i)
    )
  }

  // Rotation only applies with a bounded recurrence.
  const forever = recur !== "none" && recurEnd === "forever"
  const rotationActive = rotation && recur !== "none" && !forever
  const occurrences =
    recur === "none" || forever
      ? 1
      : recurEnd === "until"
        ? date && /^\d{4}-\d{2}-\d{2}$/.test(recurUntil)
          ? seriesDates(toIsoDate(date), recur, { until: recurUntil }).length
          : 0
        : Number(recurCount)
  // Rotation → 1 recipient per send (total = number of sends).
  // Otherwise → recipients × occurrences.
  const totalMessages = rotationActive
    ? occurrences
    : destinataires.length * occurrences

  const sortedTemplates = useMemo(
    () => [...templates].sort((a, b) => a.nom.localeCompare(b.nom)),
    [templates]
  )

  // Contexte d'aperçu : 1er destinataire sélectionné + date choisie (ou
  // aujourd'hui) → l'onglet Aperçu montre le message avec les variables
  // ({nom}, {date}, {semaine}…) déjà remplacées.
  const previewContext = useMemo(() => {
    const iso = toIsoDate(date ?? startOfToday())
    const addr = destinataires[0]
    if (!addr) return { date: iso }
    const digits = digitsOnly(addr)
    const r = recipients.find((x) => digitsOnly(x.numero) === digits)
    return {
      nom: r?.nom ?? "",
      numero: addr,
      date: iso,
      label: r?.nom ?? digits,
    }
  }, [destinataires, date, recipients])
  const templateItems = useMemo(
    () =>
      Object.fromEntries(
        sortedTemplates.map((t) => [String(t.id), t.nom])
      ) as Record<string, string>,
    [sortedTemplates]
  )

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!canSubmit) return
    const fd = new FormData(e.currentTarget)
    startTransition(() => formAction(fd))
  }

  function applyTemplate(id: string) {
    setTemplateId(id)
    if (!id) return
    const tpl = sortedTemplates.find((t) => String(t.id) === id)
    if (!tpl) return
    if (
      message.trim().length > 0 &&
      !confirm("Remplacer le message en cours par ce modèle ?")
    ) {
      return
    }
    setMessage(tpl.contenu)
    // Le modèle peut embarquer une pièce jointe → on la reprend telle quelle.
    if (tpl.attachment_url) {
      setAttachment({
        url: tpl.attachment_url,
        filename: tpl.attachment_filename ?? "Pièce jointe",
      })
    }
  }

  return (
    <Card>
      <form onSubmit={handleSubmit}>
        <CardContent className="flex flex-col gap-5 pt-6">
          {/* hidden inputs that mirror controlled state */}
          <input
            type="hidden"
            name="date_envoi"
            value={date ? toIsoDate(date) : ""}
          />
          <input type="hidden" name="heure_envoi" value={heure} />
          <input
            type="hidden"
            name="destinataires"
            value={destinataires.join(",")}
          />
          <input type="hidden" name="recur" value={recur} />
          <input type="hidden" name="recur_count" value={recurCount} />
          <input type="hidden" name="recur_end" value={recurEnd} />
          <input type="hidden" name="recur_until" value={recurUntil} />
          <input type="hidden" name="type" value={pollLike ? "poll" : type} />
          {type === "quick" && (
            <>
              <input type="hidden" name="question_rapide" value="on" />
              <input type="hidden" name="notify_votes" value={notifyVotes ? "on" : ""} />
            </>
          )}
          {pollLike && (
            <>
              <input
                type="hidden"
                name="poll_options"
                value={validPollOptions.join("|")}
              />
              <input
                type="hidden"
                name="poll_multi"
                value={pollMulti && type === "poll" ? "on" : ""}
              />
            </>
          )}
          <input
            type="hidden"
            name="rotation"
            value={rotationActive ? "on" : ""}
          />
          <input
            type="hidden"
            name="attachment_url"
            value={attachment?.url ?? ""}
          />
          <input
            type="hidden"
            name="attachment_filename"
            value={attachment?.filename ?? ""}
          />

          {/* Type : message texte, question rapide, sondage ou événement */}
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 sm:grid-cols-4">
            <Button
              type="button"
              variant={type === "text" ? "default" : "ghost"}
              size="sm"
              onClick={() => setType("text")}
              className="gap-1.5"
            >
              <MessageSquare className="size-4" />
              Message
            </Button>
            <Button
              type="button"
              variant={type === "quick" ? "default" : "ghost"}
              size="sm"
              onClick={() => {
                setType("quick")
                if (pollOptions.every((o) => !o.trim())) setPollOptions(["Oui", "Non"])
              }}
              className="gap-1.5"
            >
              <CircleCheck className="size-4" />
              Question rapide
            </Button>
            <Button
              type="button"
              variant={type === "poll" ? "default" : "ghost"}
              size="sm"
              onClick={() => setType("poll")}
              className="gap-1.5"
            >
              <ListChecks className="size-4" />
              Sondage
            </Button>
            <Button
              type="button"
              variant={type === "event" ? "default" : "ghost"}
              size="sm"
              onClick={() => setType("event")}
              className="gap-1.5"
            >
              <CalendarCheck className="size-4" />
              Événement
            </Button>
          </div>

          {/* Template picker — only if there are templates (message texte) */}
          {type === "text" && sortedTemplates.length > 0 && (
            <div className="space-y-2">
              <Label className="flex items-center gap-1.5">
                <FileText className="size-3.5 text-muted-foreground" />
                Modèle (optionnel)
              </Label>
              <Select
                items={templateItems}
                value={templateId}
                onValueChange={(v) => applyTemplate(v ?? "")}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Pré-remplir avec un modèle…" />
                </SelectTrigger>
                <SelectContent>
                  {sortedTemplates.map((t) => (
                    <SelectItem key={t.id} value={String(t.id)}>
                      <div className="flex flex-col">
                        <span>{t.nom}</span>
                        <span className="text-xs text-muted-foreground line-clamp-1">
                          {t.contenu.slice(0, 80)}
                        </span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-3">
            <div className="space-y-2">
              <Label>Date d&apos;envoi</Label>
              <Popover>
                <PopoverTrigger
                  render={(props) => (
                    <Button
                      {...props}
                      type="button"
                      variant="outline"
                      size="lg"
                      className={cn(
                        "w-full justify-start font-normal",
                        !date && "text-muted-foreground"
                      )}
                    >
                      <CalendarIcon />
                      {date
                        ? dateFormatter.format(date)
                        : "Choisir une date"}
                    </Button>
                  )}
                />
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={date}
                    onSelect={setDate}
                    disabled={(d) => d < today}
                    autoFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-2">
              <Label htmlFor="heure_envoi_input">Heure</Label>
              <TimeInput id="heure_envoi_input" value={heure} onChange={setHeure} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground -mt-3">
            Envoi automatique ce jour-là à l&apos;heure choisie, à la minute
            près.
          </p>

          <div className="space-y-2">
            <Label>Destinataire{destinataires.length > 1 ? "s" : ""}</Label>
            <RecipientMultiSelect
              recipients={recipients}
              groups={groups}
              selected={destinataires}
              onChange={setDestinataires}
            />
            {destinataires.length > 1 && (
              <p className="text-xs text-muted-foreground">
                Le message sera programmé pour {destinataires.length}{" "}
                destinataires.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="message">
                {type === "quick"
                  ? "Question"
                  : type === "poll"
                  ? "Question du sondage"
                  : type === "event"
                    ? "Titre de l'événement"
                    : "Message"}
              </Label>
              <span
                className={cn(
                  "text-xs tabular-nums",
                  charsLeft < 0
                    ? "text-destructive"
                    : "text-muted-foreground"
                )}
              >
                {charsLeft} caractère{Math.abs(charsLeft) > 1 ? "s" : ""}
              </span>
            </div>
            {type === "text" ? (
              <MessageEditor
                id="message"
                name="message"
                value={message}
                onChange={setMessage}
                rows={6}
                placeholder="Bonjour, …"
                required
                previewContext={previewContext}
              />
            ) : (
              <Textarea
                id="message"
                name="message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={type === "event" ? 2 : 3}
                placeholder={
                  type === "event"
                    ? "Ex. Manœuvre incendie"
                    : "Ta question… (ex. Dispo pour la réunion ?)"
                }
                required
              />
            )}
            {type === "event" && (
              <div className="grid gap-3 rounded-lg border border-dashed p-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="event_start">Début de l&apos;événement</Label>
                  <Input
                    id="event_start"
                    name="event_start"
                    type="datetime-local"
                    value={eventStart}
                    onChange={(e) => setEventStart(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="event_end">Fin (optionnel)</Label>
                  <Input id="event_end" name="event_end" type="datetime-local" />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="event_location">Lieu (optionnel)</Label>
                  <Input
                    id="event_location"
                    name="event_location"
                    placeholder="Ex. Caserne, salle de formation"
                    maxLength={200}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="event_description">Description (optionnel)</Label>
                  <Textarea
                    id="event_description"
                    name="event_description"
                    rows={3}
                    maxLength={1000}
                    placeholder="Tenue, matériel à prévoir…"
                  />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Les destinataires répondent « J&apos;y vais », « Je n&apos;y vais pas » ou
                  « Peut-être » ; les réponses s&apos;affichent dans la liste des messages.
                </p>
              </div>
            )}
            {type === "text" ? (
              <p className="text-xs text-muted-foreground">
                Formats WhatsApp pris en charge :{" "}
                <code className="font-mono">*gras*</code>,{" "}
                <code className="font-mono">_italique_</code>,{" "}
                <code className="font-mono">~barré~</code>,{" "}
                <code className="font-mono">```code```</code>,{" "}
                <code className="font-mono">{"> citation"}</code>.
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Personnalisation :{" "}
              <code className="font-mono">{"{nom}"}</code>,{" "}
              <code className="font-mono">{"{prenom}"}</code>,{" "}
              <code className="font-mono">{"{numero}"}</code> (par destinataire) ·{" "}
              <code className="font-mono">{"{date}"}</code>,{" "}
              <code className="font-mono">{"{date+6}"}</code>,{" "}
              <code className="font-mono">{"{semaine}"}</code>,{" "}
              <code className="font-mono">{"{jour}"}</code> (selon la date
              d&apos;envoi) — remplacés automatiquement.
            </p>
          </div>

          {/* Choix — sondage et question rapide */}
          {pollLike && (
            <div className="space-y-2 rounded-lg border border-dashed p-3">
              <Label className="flex items-center gap-1.5">
                <ListChecks className="size-3.5 text-muted-foreground" />
                {type === "quick" ? "Réponses possibles" : "Choix du sondage"} ({validPollOptions.length})
              </Label>
              {type === "quick" && (
                <p className="text-xs text-muted-foreground">
                  Chaque destinataire reçoit la question en privé et coche une
                  seule réponse. Le récap (qui a répondu quoi, qui n&apos;a pas
                  répondu) est sur la page « Questions rapides ».
                </p>
              )}
              <div className="space-y-2">
                {pollOptions.map((o, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      value={o}
                      onChange={(e) => setOption(i, e.target.value)}
                      placeholder={`Choix ${i + 1}`}
                      maxLength={100}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeOption(i)}
                      disabled={pollOptions.length <= 2}
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Retirer le choix ${i + 1}`}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
              {pollOptions.length < 12 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addOption}
                >
                  <Plus />
                  Ajouter un choix
                </Button>
              )}
              {type === "poll" ? (
                <label className="flex items-center gap-2 text-sm pt-1">
                  <Checkbox
                    checked={pollMulti}
                    onCheckedChange={(v) => setPollMulti(Boolean(v))}
                  />
                  Autoriser plusieurs réponses
                </label>
              ) : (
                <label className="flex items-center gap-2 text-sm pt-1">
                  <Checkbox
                    checked={notifyVotes}
                    onCheckedChange={(v) => setNotifyVotes(Boolean(v))}
                  />
                  Me notifier à chaque réponse
                </label>
              )}
            </div>
          )}

          {/* Attachment — message texte uniquement */}
          {type === "text" && (
            <div className="space-y-2 rounded-lg border border-dashed p-3">
              <Label className="flex items-center gap-1.5">
                <Paperclip className="size-3.5 text-muted-foreground" />
                Pièce jointe (optionnel)
              </Label>
              <AttachmentPicker value={attachment} onChange={setAttachment} />
            </div>
          )}

          {/* Recurrence */}
          {(destinataires.some((d) => d.endsWith("@g.us")) || type !== "text") && (
            <div className="flex flex-col gap-3 rounded-lg border border-dashed p-3">
              {destinataires.some((d) => d.endsWith("@g.us")) && (
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="mention_all"
                    checked={mentionAll}
                    onChange={(e) => setMentionAll(e.target.checked)}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span>
                    <b>Notifier tout le monde</b> dans les groupes WhatsApp
                    <span className="block text-xs text-muted-foreground">
                      Mention invisible de tous les membres : chacun reçoit une
                      notification, même s&apos;il a mis le groupe en sourdine.
                    </span>
                  </span>
                </label>
              )}
              {type !== "text" && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Label htmlFor="relance_heures" className="font-normal">
                    Relancer ceux qui n&apos;ont pas répondu
                  </Label>
                  <select
                    id="relance_heures"
                    name="relance_heures"
                    defaultValue=""
                    className="h-9 rounded-md border bg-background px-2 text-sm"
                  >
                    <option value="">Non</option>
                    <option value="2">2 h après l&apos;envoi</option>
                    <option value="6">6 h après</option>
                    <option value="12">12 h après</option>
                    <option value="24">24 h après</option>
                    <option value="48">48 h après</option>
                  </select>
                  <span className="basis-full text-xs text-muted-foreground">
                    Dans un groupe : un rappel qui notifie seulement les non-répondants.
                    Pour un contact : un petit rappel en privé.
                  </span>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-dashed p-3">
            <Label className="flex items-center gap-1.5">
              <Repeat className="size-3.5 text-muted-foreground" />
              Répétition
            </Label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Select
                items={RECUR_ITEMS}
                value={recur}
                onValueChange={(v) => setRecur((v ?? "none") as RecurOption)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Pas de répétition</SelectItem>
                  <SelectItem value="daily">Tous les jours</SelectItem>
                  <SelectItem value="weekdays">En semaine (lun-ven)</SelectItem>
                  <SelectItem value="weekly">Toutes les semaines</SelectItem>
                  <SelectItem value="monthly">Tous les mois</SelectItem>
                </SelectContent>
              </Select>
              {recur !== "none" && (
                <Select
                  items={RECUR_END_ITEMS}
                  value={recurEnd}
                  onValueChange={(v) => setRecurEnd((v ?? "count") as RecurEnd)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="count">Nombre d&apos;envois</SelectItem>
                    <SelectItem value="until">Jusqu&apos;au…</SelectItem>
                    <SelectItem value="forever">Sans fin</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {recur !== "none" && recurEnd === "until" && (
                <Input
                  type="date"
                  value={recurUntil}
                  min={date ? toIsoDate(date) : undefined}
                  onChange={(e) => setRecurUntil(e.target.value)}
                  aria-label="Dernier envoi le"
                  className="sm:col-span-2"
                />
              )}
              {recur !== "none" && recurEnd === "count" && (
                <Select
                  items={RECUR_COUNT_ITEMS}
                  value={recurCount}
                  onValueChange={(v) => setRecurCount(v ?? "4")}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RECUR_COUNTS.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n} envois
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Rotation — only meaningful with a recurrence AND several
                recipients. Sends go to each recipient in turn, cycling. */}
            {recur !== "none" && !forever && destinataires.length > 1 && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={rotation}
                  onCheckedChange={(v) => setRotation(Boolean(v))}
                  className="mt-0.5"
                />
                <span>
                  Rotation : un destinataire par envoi, à tour de rôle
                  <span className="block text-xs text-muted-foreground">
                    (au lieu d&apos;envoyer à tout le monde à chaque fois)
                  </span>
                </span>
              </label>
            )}

            {recur !== "none" && (
              <p className="text-xs text-muted-foreground">
                {forever ? (
                  <>
                    Envoi {RECUR_ITEMS[recur].toLowerCase()}, sans date de fin :
                    la prochaine occurrence est créée à chaque envoi. Pour
                    arrêter, supprime (ou mets en pause) l&apos;occurrence à venir.
                  </>
                ) : rotationActive ? (
                  <>
                    {occurrences} envois ({RECUR_ITEMS[recur].toLowerCase()}), en
                    alternant les {destinataires.length} destinataires à tour de
                    rôle ({totalMessages} messages au total).
                  </>
                ) : (
                  <>
                    {occurrences} envoi{occurrences > 1 ? "s" : ""} (
                    {RECUR_ITEMS[recur].toLowerCase()}) à partir de la date choisie
                    {destinataires.length > 1
                      ? `, pour chacun des ${destinataires.length} destinataires (${totalMessages} messages au total)`
                      : ""}
                    .
                  </>
                )}
              </p>
            )}
          </div>

          {state?.error ? (
            <p className="text-sm text-destructive">{state.error}</p>
          ) : null}
        </CardContent>

        <CardFooter className="flex flex-wrap justify-end gap-2 pt-4">
          <SendTestButton
            disabled={
              message.trim().length === 0 ||
              (pollLike && validPollOptions.length < 2)
            }
          />
          <Button
            type="submit"
            size="lg"
            disabled={!canSubmit || isPending}
          >
            {isPending
              ? "Enregistrement…"
              : type === "event"
                ? totalMessages <= 1
                  ? "Programmer l'événement"
                  : `Programmer ${totalMessages} événements`
              : type === "quick"
                ? `Poser la question (${totalMessages} envoi${totalMessages > 1 ? "s" : ""})`
              : type === "poll"
                ? totalMessages <= 1
                  ? "Programmer le sondage"
                  : `Programmer ${totalMessages} sondages`
                : totalMessages <= 1
                  ? "Programmer le message"
                  : `Programmer ${totalMessages} messages`}
          </Button>
        </CardFooter>
      </form>
    </Card>
  )
}

type RecipientOption = {
  address: string
  nom: string
  digits: string
}

/**
 * Multi-select for recipients: a popover with a search box and a checkbox
 * list. Selected values are the wppconnect chat-ids ("<digits>@c.us").
 */
function RecipientMultiSelect({
  recipients,
  groups,
  selected,
  onChange,
}: {
  recipients: Recipient[]
  groups: RecipientGroup[]
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")

  // Add every member of a group to the selection (union, no duplicates).
  function addGroup(g: RecipientGroup) {
    const addresses = g.numeros
      .map((n) => toWhatsappAddress(n))
      .filter(Boolean)
    onChange(Array.from(new Set([...selected, ...addresses])))
  }

  const options = useMemo<RecipientOption[]>(
    () =>
      recipients
        .map((r) => ({
          address: toWhatsappAddress(r.numero),
          nom: r.nom,
          digits: digitsOnly(r.numero),
        }))
        .filter((o) => o.address),
    [recipients]
  )

  const selectedSet = useMemo(() => new Set(selected), [selected])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const qDigits = query.replace(/\D/g, "")
    if (!q) return options
    return options.filter(
      (o) =>
        o.nom.toLowerCase().includes(q) ||
        (qDigits.length > 0 && o.digits.includes(qDigits))
    )
  }, [options, query])

  const selectedNames = useMemo(
    () =>
      options.filter((o) => selectedSet.has(o.address)).map((o) => o.nom),
    [options, selectedSet]
  )

  function toggle(address: string) {
    if (selectedSet.has(address)) {
      onChange(selected.filter((a) => a !== address))
    } else {
      onChange([...selected, address])
    }
  }

  const triggerLabel =
    selected.length === 0
      ? "Sélectionner un ou plusieurs destinataires"
      : selected.length <= 2
        ? selectedNames.join(", ")
        : `${selected.length} destinataires sélectionnés`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={(props) => (
          <Button
            {...props}
            type="button"
            variant="outline"
            size="lg"
            className={cn(
              "w-full justify-between font-normal",
              selected.length === 0 && "text-muted-foreground"
            )}
          >
            <span className="line-clamp-1 text-left">{triggerLabel}</span>
            <ChevronDownIcon className="ml-2 size-4 shrink-0 opacity-50" />
          </Button>
        )}
      />
      <PopoverContent
        className="w-(--anchor-width) min-w-60 p-0"
        align="start"
      >
        <div className="border-b p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un contact…"
              className="h-9 pl-8"
              autoFocus
            />
          </div>
        </div>
        {groups.length > 0 && (
          <div className="border-b p-2">
            <p className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">
              Groupes
            </p>
            <div className="flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <Button
                  key={g.id}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7"
                  onClick={() => addGroup(g)}
                  disabled={g.numeros.length === 0}
                  title={`Ajouter les ${g.numeros.length} contacts de ${g.nom}`}
                >
                  <Plus className="size-3.5" />
                  {g.nom}
                  <span className="text-muted-foreground">
                    ({g.numeros.length})
                  </span>
                </Button>
              ))}
            </div>
          </div>
        )}
        <div className="max-h-64 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">
              Aucun contact trouvé
            </p>
          ) : (
            filtered.map((o) => {
              const checked = selectedSet.has(o.address)
              return (
                <button
                  key={o.address}
                  type="button"
                  onClick={() => toggle(o.address)}
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"
                >
                  <Checkbox checked={checked} className="pointer-events-none" />
                  <div className="flex flex-col">
                    <span>{o.nom}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {isGroupAddress(o.address) ? "Groupe WhatsApp" : o.digits}
                    </span>
                  </div>
                  {checked && (
                    <Check className="ml-auto size-4 text-primary" />
                  )}
                </button>
              )
            })
          )}
        </div>
        {selected.length > 0 && (
          <div className="flex items-center justify-between border-t px-2 py-1.5">
            <span className="text-xs text-muted-foreground">
              {selected.length} sélectionné{selected.length > 1 ? "s" : ""}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7"
              onClick={() => onChange([])}
            >
              <X className="size-3.5" />
              Tout effacer
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
