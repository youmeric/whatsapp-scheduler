"use client"

import { useCallback, useEffect, useMemo, useState, useTransition } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Download,
  ListChecks,
  Pause,
  Paperclip,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Ban,
  CalendarCheck,
  Contact,
  Repeat,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { Recipient, ScheduledMessage } from "@/lib/types"
import { buildRecipientNameByDigits, digitsOnly, isGroupAddress } from "@/lib/phone"
import { PollResultsButton, type PollVoteView } from "@/components/poll-results"
import { SentMessageActions } from "@/components/sent-message-actions"
import { RECUR_LABEL } from "@/lib/recurrence"
import { ReadByButton } from "@/components/read-by"
import { cn } from "@/lib/utils"
import {
  bulkDeleteMessagesAction,
  deleteMessageAction,
  retryMessageAction,
  setPauseMessageAction,
} from "@/app/(app)/messages/actions"
import { EditMessageDialog } from "@/components/edit-message-dialog"
import { SaveTemplateButton } from "@/components/save-template-button"

const dateFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "short",
  year: "numeric",
})
const dateFormatterShort = new Intl.DateTimeFormat("fr-FR", {
  weekday: "short",
  day: "numeric",
  month: "short",
})

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number)
  if (!y || !m || !d) return iso
  return dateFormatter.format(new Date(y, m - 1, d))
}

function formatDateShort(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number)
  if (!y || !m || !d) return iso
  return dateFormatterShort.format(new Date(y, m - 1, d))
}

type StatusFilter = "upcoming" | "all" | "pending" | "sent" | "failed" | "paused"

type SortField = "date" | "destinataire" | "statut" | "cree_par"
type SortDir = "asc" | "desc"

type CurrentUser = {
  username: string
  role: "super_admin" | "admin" | "user"
}

function isAdminOrAbove(role: CurrentUser["role"]): boolean {
  return role === "admin" || role === "super_admin"
}

const PAGE_SIZE_OPTIONS = [20, 50, 100, 200]

// Value → label map so base-ui's <SelectValue> shows "Tous" instead of the raw
// value "all" in the closed trigger.

function csvEscape(s: string): string {
  if (s.includes('"') || s.includes(",") || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

// Prefill the "new message" form from an existing message (date is left empty
// so the user picks a fresh one). Attachments are not carried over.
function duplicateHref(m: ScheduledMessage): string {
  const params = new URLSearchParams()
  params.set("message", m.message)
  if (m.destinataire) params.set("destinataire", m.destinataire)
  if (m.heure_envoi) params.set("heure", m.heure_envoi)
  return `/messages/new?${params.toString()}`
}

const EVENT_OPTIONS = ["J'y vais", "Je n'y vais pas", "Peut-être"]

function eventTitle(m: ScheduledMessage): string {
  if (!m.event_start) return "Événement"
  const [d, t] = m.event_start.split("T")
  const [y, mo, da] = d.split("-")
  return `Événement le ${da}/${mo}/${y} à ${t}${m.event_location ? ` · ${m.event_location}` : ""}`
}

export function MessagesTable({
  messages,
  recipients,
  acks = {},
  pollVotes = {},
  reads = {},
  groupSizes = {},
  currentUser,
}: {
  messages: ScheduledMessage[]
  recipients: Recipient[]
  acks?: Record<string, number>
  pollVotes?: Record<string, PollVoteView[]>
  reads?: Record<string, { read: string[]; delivered: string[] }>
  /** Nombre de membres de chaque groupe WhatsApp (hors bot). */
  groupSizes?: Record<string, number>
  currentUser: CurrentUser
}) {
  const router = useRouter()
  const searchParams = useSearchParams()

  const [query, setQuery] = useState(() => searchParams.get("q") ?? "")
  const [status, setStatus] = useState<StatusFilter>(
    () => (searchParams.get("status") as StatusFilter) ?? "upcoming"
  )
  const [creator, setCreator] = useState<string>(
    () => searchParams.get("creator") ?? "all"
  )
  const [page, setPage] = useState<number>(() => {
    const p = Number(searchParams.get("page") ?? "1")
    return Number.isFinite(p) && p > 0 ? p : 1
  })
  const [pageSize, setPageSize] = useState<number>(() => {
    const ps = Number(searchParams.get("size") ?? "20")
    return PAGE_SIZE_OPTIONS.includes(ps) ? ps : 20
  })

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkPending, startBulkTransition] = useTransition()

  // Column sort. null field = default sort (unsent first, by date).
  const [sortField, setSortField] = useState<SortField | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>("asc")

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"))
    } else {
      setSortField(field)
      setSortDir("asc")
    }
  }

  const syncUrl = useCallback(() => {
    const params = new URLSearchParams()
    if (query.trim()) params.set("q", query.trim())
    if (status !== "all") params.set("status", status)
    if (creator !== "all") params.set("creator", creator)
    if (page > 1) params.set("page", String(page))
    if (pageSize !== 20) params.set("size", String(pageSize))
    const qs = params.toString()
    router.replace(qs ? `?${qs}` : "?", { scroll: false })
  }, [query, status, creator, page, pageSize, router])

  useEffect(() => {
    syncUrl()
  }, [syncUrl])

  const nameByDigits = useMemo(
    () => buildRecipientNameByDigits(recipients),
    [recipients]
  )

  const creators = useMemo(() => {
    const set = new Set<string>()
    for (const m of messages) if (m.cree_par) set.add(m.cree_par)
    return Array.from(set).sort()
  }, [messages])

  const creatorItems = useMemo(
    () => ({
      all: "Tous les auteurs",
      ...Object.fromEntries(creators.map((c) => [c, c])),
    }),
    [creators]
  )

  const counts = useMemo(
    () => ({
      upcoming: messages.filter((m) => !m.envoye).length,
      sent: messages.filter((m) => m.envoye).length,
      failed: messages.filter((m) => m.erreur).length,
    }),
    [messages]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return messages.filter((m) => {
      if (status === "upcoming" && m.envoye) return false
      if (status === "pending" && (m.envoye || m.erreur || m.pause)) return false
      if (status === "sent" && !m.envoye) return false
      if (status === "failed" && !m.erreur) return false
      if (status === "paused" && (!m.pause || m.envoye)) return false
      if (creator !== "all" && m.cree_par !== creator) return false
      if (!q) return true
      const name =
        nameByDigits.get(digitsOnly(m.destinataire))?.toLowerCase() ?? ""
      return (
        name.includes(q) ||
        m.destinataire.toLowerCase().includes(q) ||
        m.message.toLowerCase().includes(q)
      )
    })
  }, [messages, query, status, creator, nameByDigits])

  const sorted = useMemo(() => {
    const arr = [...filtered]
    if (sortField === null) {
      // Par défaut : à venir du plus proche au plus lointain ; envoyés du
      // plus récent au plus ancien (heure réelle d'envoi si connue).
      const planned = (m: ScheduledMessage) =>
        `${m.date_envoi} ${m.heure_envoi ?? "10:00"}`
      const sentAt = (m: ScheduledMessage) => m.envoye_le ?? planned(m)
      arr.sort((a, b) => {
        if (a.envoye !== b.envoye) return a.envoye ? 1 : -1
        return a.envoye
          ? sentAt(b).localeCompare(sentAt(a))
          : planned(a).localeCompare(planned(b))
      })
      return arr
    }
    const dir = sortDir === "asc" ? 1 : -1
    arr.sort((a, b) => {
      let cmp = 0
      switch (sortField) {
        case "date": {
          const ak = `${a.date_envoi} ${a.heure_envoi ?? "10:00"}`
          const bk = `${b.date_envoi} ${b.heure_envoi ?? "10:00"}`
          cmp = ak.localeCompare(bk)
          break
        }
        case "destinataire": {
          const an =
            nameByDigits.get(digitsOnly(a.destinataire)) ?? a.destinataire
          const bn =
            nameByDigits.get(digitsOnly(b.destinataire)) ?? b.destinataire
          cmp = an.localeCompare(bn, "fr", { sensitivity: "base" })
          break
        }
        case "statut": {
          const rank = (m: ScheduledMessage) =>
            m.erreur ? 2 : m.envoye ? 1 : 0
          cmp = rank(a) - rank(b)
          break
        }
        case "cree_par":
          cmp = a.cree_par.localeCompare(b.cree_par, "fr", {
            sensitivity: "base",
          })
          break
      }
      return cmp * dir
    })
    return arr
  }, [filtered, sortField, sortDir, nameByDigits])

  // Reset to page 1 when filters change. Adjusting state during render (the
  // React-recommended alternative to setState-in-effect):
  // https://react.dev/learn/you-might-not-need-an-effect#adjusting-some-state-when-a-prop-changes
  const filterKey = `${query}|${status}|${creator}|${pageSize}`
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey)
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey)
    setPage(1)
  }

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pageStart = (safePage - 1) * pageSize
  const paginated = useMemo(
    () => sorted.slice(pageStart, pageStart + pageSize),
    [sorted, pageStart, pageSize]
  )

  const hasActiveFilter =
    query.trim().length > 0 || creator !== "all"

  function clearFilters() {
    setQuery("")
    setCreator("all")
  }

  // ---- selection ----
  const selectableIds = useMemo(() => {
    return new Set(
      paginated
        .filter(
          (m) =>
            isAdminOrAbove(currentUser.role) ||
            m.cree_par === currentUser.username
        )
        .map((m) => m.id)
    )
  }, [paginated, currentUser])

  function toggleRow(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function togglePage(on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      for (const id of selectableIds) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  const allOnPageSelected =
    selectableIds.size > 0 &&
    Array.from(selectableIds).every((id) => selected.has(id))
  const someOnPageSelected =
    !allOnPageSelected &&
    Array.from(selectableIds).some((id) => selected.has(id))

  function bulkDelete() {
    if (selected.size === 0) return
    if (
      !confirm(
        `Supprimer ${selected.size} message${selected.size > 1 ? "s" : ""} sélectionné${selected.size > 1 ? "s" : ""} ?`
      )
    ) {
      return
    }
    const fd = new FormData()
    fd.set("ids", Array.from(selected).join(","))
    startBulkTransition(async () => {
      const res = await bulkDeleteMessagesAction(fd)
      if (res?.error) {
        toast.error(res.error)
      } else {
        const deleted = res?.deleted ?? 0
        const failed = res?.failed ?? 0
        if (failed === 0) {
          toast.success(`${deleted} message${deleted > 1 ? "s" : ""} supprimé${deleted > 1 ? "s" : ""}`)
        } else {
          toast.warning(`${deleted} supprimé(s), ${failed} échec(s).`)
        }
        setSelected(new Set())
      }
    })
  }

  // ---- CSV export ----
  function exportCsv() {
    const headers = [
      "id",
      "date_envoi",
      "heure_envoi",
      "destinataire",
      "destinataire_nom",
      "message",
      "envoye",
      "cree_par",
      "cree_le",
      "attachment_url",
      "attachment_filename",
    ]
    const rows = sorted.map((m) => {
      const matchedName = nameByDigits.get(digitsOnly(m.destinataire)) ?? ""
      return [
        m.id,
        m.date_envoi,
        m.heure_envoi ?? "",
        m.destinataire,
        matchedName,
        m.message,
        m.envoye ? "true" : "false",
        m.cree_par,
        m.cree_le,
        m.attachment_url ?? "",
        m.attachment_filename ?? "",
      ]
        .map((v) => csvEscape(String(v)))
        .join(",")
    })
    const csv = "﻿" + headers.join(",") + "\n" + rows.join("\n")
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    const today = new Date().toISOString().slice(0, 10)
    a.download = `messages-${today}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Filter bar — search full-width on mobile, inline on tablet+ */}
      <div
        role="tablist"
        aria-label="Filtrer les messages"
        className="flex gap-1 overflow-x-auto rounded-lg bg-muted p-1"
      >
        {(
          [
            ["upcoming", "À venir", counts.upcoming],
            ["sent", "Envoyés", counts.sent],
            ...(counts.failed > 0 ? [["failed", "Échecs", counts.failed]] : []),
            ["all", "Tous", messages.length],
          ] as [StatusFilter, string, number][]
        ).map(([key, label, n]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={status === key}
            onClick={() => setStatus(key)}
            className={cn(
              "flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              status === key
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
              key === "failed" && "text-destructive"
            )}
          >
            {label}
            <span className="ml-1.5 tabular-nums text-xs opacity-70">{n}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative flex-1 sm:min-w-[220px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Rechercher (nom, numéro, message…)"
            className="pl-8 h-10 sm:h-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">


          {creators.length > 1 && (
            <Select
              items={creatorItems}
              value={creator}
              onValueChange={(v) => setCreator(v ?? "all")}
            >
              <SelectTrigger className="flex-1 sm:flex-none sm:w-[160px] h-10 sm:h-9 min-w-[140px]">
                <SelectValue placeholder="Créé par" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tous les auteurs</SelectItem>
                {creators.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {hasActiveFilter && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="h-10 sm:h-9"
            >
              <X />
              <span className="hidden sm:inline">Réinitialiser</span>
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={exportCsv}
            className="h-10 sm:h-9 ml-auto sm:ml-0"
            disabled={sorted.length === 0}
            title="Exporter la vue actuelle au format CSV"
          >
            <Download />
            CSV
          </Button>
        </div>

        <span className="text-xs text-muted-foreground tabular-nums sm:ml-auto">
          {sorted.length} sur {messages.length}
        </span>
      </div>

      {/* Bulk action bar */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
          <span className="text-sm">
            {selected.size} sélectionné{selected.size > 1 ? "s" : ""}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelected(new Set())}
            className="h-8"
          >
            <X />
            Désélectionner
          </Button>
          <div className="ml-auto">
            <Button
              variant="destructive"
              size="sm"
              onClick={bulkDelete}
              disabled={bulkPending}
              className="h-8"
            >
              <Trash2 />
              {bulkPending ? "Suppression…" : "Supprimer"}
            </Button>
          </div>
        </div>
      )}

      {/* Empty state */}
      {sorted.length === 0 ? (
        <Card className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <CalendarClock className="size-10 text-muted-foreground" />
          <div className="space-y-1">
            <p className="text-sm font-medium">
              {messages.length === 0
                ? "Aucun message programmé"
                : "Aucun message ne correspond aux filtres"}
            </p>
            <p className="text-xs text-muted-foreground">
              {messages.length === 0
                ? "Cliquez sur « Nouveau message » pour commencer."
                : "Essaie de modifier ta recherche ou de réinitialiser les filtres."}
            </p>
          </div>
        </Card>
      ) : (
        <>
          {/* Desktop table — hidden on mobile */}
          <Card className="hidden md:block overflow-hidden p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[40px]">
                    <Checkbox
                      checked={allOnPageSelected}
                      indeterminate={someOnPageSelected}
                      onCheckedChange={(v) => togglePage(Boolean(v))}
                      disabled={selectableIds.size === 0}
                      aria-label="Tout sélectionner"
                    />
                  </TableHead>
                  <SortableHead
                    field="date"
                    label="Date d'envoi"
                    active={sortField}
                    dir={sortDir}
                    onSort={toggleSort}
                    className="w-[140px]"
                  />
                  <TableHead className="w-[80px]">Heure</TableHead>
                  <SortableHead
                    field="destinataire"
                    label="Destinataire"
                    active={sortField}
                    dir={sortDir}
                    onSort={toggleSort}
                    className="w-[200px]"
                  />
                  <TableHead>Message</TableHead>
                  <SortableHead
                    field="statut"
                    label="Statut"
                    active={sortField}
                    dir={sortDir}
                    onSort={toggleSort}
                    className="w-[120px]"
                  />
                  <SortableHead
                    field="cree_par"
                    label="Créé par"
                    active={sortField}
                    dir={sortDir}
                    onSort={toggleSort}
                    className="w-[140px]"
                  />
                  <TableHead className="w-[150px] text-right pr-4">
                    Actions
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginated.map((m) => {
                  const matchedName = nameByDigits.get(
                    digitsOnly(m.destinataire)
                  )
                  const recipientLabel = matchedName ?? digitsOnly(m.destinataire)
                  const canManage =
                    isAdminOrAbove(currentUser.role) ||
                    m.cree_par === currentUser.username
                  const isPoll = m.type === "poll"
                  const isEvent = m.type === "event"
                  const canEdit = canManage && !m.envoye
                  const isChecked = selected.has(m.id)
                  return (
                    <TableRow key={m.id} data-selected={isChecked}>
                      <TableCell>
                        <Checkbox
                          checked={isChecked}
                          onCheckedChange={(v) => toggleRow(m.id, Boolean(v))}
                          disabled={!canManage}
                          aria-label="Sélectionner"
                        />
                      </TableCell>
                      <TableCell className="font-medium tabular-nums">
                        {formatDate(m.date_envoi)}
                      </TableCell>
                      <TableCell className="tabular-nums text-muted-foreground text-sm">
                        {m.heure_envoi ?? "10:00"}
                        {m.envoye_le && m.envoye_le.slice(11, 16) !== (m.heure_envoi ?? "10:00") ? (
                          <span className="block text-xs" title="Heure réelle d'envoi">
                            envoyé {m.envoye_le.slice(11, 16)}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        {matchedName ? (
                          <div className="flex flex-col">
                            <span>{matchedName}</span>
                            <span className="text-xs text-muted-foreground font-mono">
                              {isGroupAddress(m.destinataire) ? "Groupe WhatsApp" : digitsOnly(m.destinataire)}
                            </span>
                          </div>
                        ) : (
                          <span className="font-mono text-sm">
                            {m.destinataire}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[420px] text-muted-foreground">
                        <div className="flex items-center gap-1.5">
                          {isPoll ? (
                            <Badge
                              variant="outline"
                              className="gap-1 shrink-0 text-violet-700 dark:text-violet-300 border-violet-300 dark:border-violet-800"
                              title={`Sondage · ${m.poll_options?.length ?? 0} choix`}
                            >
                              <ListChecks className="size-3" />
                              {m.question_rapide ? "Question rapide" : "Sondage"}
                            </Badge>
                          ) : null}
                          {m.envoye && !m.supprime && m.destinataire.endsWith("@g.us") ? (
                            <ReadByButton
                              read={reads[m.id]?.read ?? []}
                              delivered={reads[m.id]?.delivered ?? []}
                              total={groupSizes[m.destinataire] ?? null}
                              nameByDigits={nameByDigits}
                            />
                          ) : null}
                          {m.serie_recur ? (
                            <Badge variant="outline" className="shrink-0" title={`Série sans fin : ${RECUR_LABEL[m.serie_recur]}`}>
                              <Repeat className="size-3" /> ∞
                            </Badge>
                          ) : null}
                          {m.test ? (
                            <Badge variant="outline" className="shrink-0 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800">
                              Test
                            </Badge>
                          ) : null}
                          {m.type === "contact" ? (
                            <Badge variant="outline" className="shrink-0 gap-1 mb-1 mr-1">
                              <Contact className="size-3" /> Fiche contact{m.contact_name ? ` « ${m.contact_name} »` : ""}
                            </Badge>
                          ) : null}
                          {isEvent ? (
                            <Badge
                              variant="outline"
                              className="gap-1 shrink-0 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-800"
                              title={eventTitle(m)}
                            >
                              <CalendarCheck className="size-3" />
                              Événement
                            </Badge>
                          ) : null}
                          {(isPoll || isEvent) && m.envoye ? (
                            <PollResultsButton
                              options={isEvent ? EVENT_OPTIONS : m.poll_options ?? []}
                              votes={pollVotes[m.id] ?? []}
                              nameByDigits={nameByDigits}
                            />
                          ) : null}
                          {m.attachment_url ? (
                            <a
                              href={m.attachment_url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-foreground hover:text-primary shrink-0"
                              title={
                                m.attachment_filename ?? "Pièce jointe"
                              }
                              aria-label="Ouvrir la pièce jointe"
                            >
                              <Paperclip className="size-3.5" />
                            </a>
                          ) : null}
                          <span className="truncate">{m.message}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge message={m} ack={acks[m.id]} />
                      </TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {m.cree_par}
                      </TableCell>
                      <TableCell className="text-right pr-4">
                        <div className="flex justify-end gap-1">
                          {canManage && m.erreur && (
                            <RetryMessageButton id={m.id} />
                          )}
                          {canManage && !m.envoye && !m.erreur && (
                            <PauseMessageButton
                              id={m.id}
                              paused={Boolean(m.pause)}
                            />
                          )}
                          {!isPoll && !isEvent && (
                            <>
                              <SaveTemplateButton
                                message={m.message}
                                attachmentUrl={m.attachment_url}
                                attachmentFilename={m.attachment_filename}
                              />
                              <DuplicateMessageButton message={m} />
                            </>
                          )}
                          {canManage && m.envoye && (
                            <SentMessageActions message={m} />
                          )}
                          {canEdit && !isEvent && (
                            <EditMessageDialog
                              message={m}
                              recipients={recipients}
                            />
                          )}
                          {canManage && (
                            <DeleteMessageButton
                              id={m.id}
                              recipientLabel={recipientLabel}
                              formattedDate={formatDate(m.date_envoi)}
                            />
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </Card>

          {/* Mobile cards — hidden on tablet+ */}
          <div className="md:hidden flex flex-col gap-2">
            {paginated.map((m) => {
              const matchedName = nameByDigits.get(
                digitsOnly(m.destinataire)
              )
              const recipientLabel =
                matchedName ?? digitsOnly(m.destinataire)
              const canManage =
                isAdminOrAbove(currentUser.role) ||
                m.cree_par === currentUser.username
              const isPoll = m.type === "poll"
              const isEvent = m.type === "event"
              const canEdit = canManage && !m.envoye
              const isChecked = selected.has(m.id)
              return (
                <Card
                  key={m.id}
                  className="p-3 gap-2 data-[selected=true]:ring-2 data-[selected=true]:ring-primary/40"
                  data-selected={isChecked}
                >
                  {/* Top row: checkbox + date/time + status */}
                  <div className="flex items-start gap-2">
                    <div className="pt-0.5">
                      <Checkbox
                        checked={isChecked}
                        onCheckedChange={(v) => toggleRow(m.id, Boolean(v))}
                        disabled={!canManage}
                        aria-label="Sélectionner"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-baseline gap-1.5 text-sm font-medium tabular-nums">
                          <span className="capitalize">
                            {formatDateShort(m.date_envoi)}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            · {m.heure_envoi ?? "10:00"}
                          </span>
                        </div>
                        <StatusBadge message={m} ack={acks[m.id]} />
                      </div>
                    </div>
                  </div>

                  {/* Recipient */}
                  <div className="pl-6">
                    {matchedName ? (
                      <>
                        <div className="text-sm font-medium">{matchedName}</div>
                        <div className="text-xs text-muted-foreground font-mono">
                          {isGroupAddress(m.destinataire) ? "Groupe WhatsApp" : digitsOnly(m.destinataire)}
                        </div>
                      </>
                    ) : (
                      <div className="font-mono text-sm">{m.destinataire}</div>
                    )}
                  </div>

                  {/* Message */}
                  <div className="pl-6 text-sm text-muted-foreground">
                    {isPoll ? (
                      <Badge
                        variant="outline"
                        className="mb-1 gap-1 text-violet-700 dark:text-violet-300 border-violet-300 dark:border-violet-800"
                      >
                        <ListChecks className="size-3" />
                        {m.question_rapide ? "Question rapide" : "Sondage"} · {m.poll_options?.length ?? 0} choix
                      </Badge>
                    ) : null}
                    {m.envoye && !m.supprime && m.destinataire.endsWith("@g.us") ? (
                      <ReadByButton
                        read={reads[m.id]?.read ?? []}
                        delivered={reads[m.id]?.delivered ?? []}
                        total={groupSizes[m.destinataire] ?? null}
                        nameByDigits={nameByDigits}
                      />
                    ) : null}
                    {m.serie_recur ? (
                      <Badge variant="outline" className="mb-1 mr-1 gap-1">
                        <Repeat className="size-3" /> {RECUR_LABEL[m.serie_recur]}, sans fin
                      </Badge>
                    ) : null}
                    {m.test ? (
                      <Badge variant="outline" className="mb-1 mr-1 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-800">
                        Test
                      </Badge>
                    ) : null}
                    {m.type === "contact" ? (
                      <Badge variant="outline" className="shrink-0 gap-1 mb-1 mr-1">
                        <Contact className="size-3" /> Fiche contact{m.contact_name ? ` « ${m.contact_name} »` : ""}
                      </Badge>
                    ) : null}
                    {isEvent ? (
                      <Badge
                        variant="outline"
                        className="mb-1 mr-1 gap-1 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-800"
                      >
                        <CalendarCheck className="size-3" />
                        {eventTitle(m)}
                      </Badge>
                    ) : null}
                    {(isPoll || isEvent) && m.envoye ? (
                      <PollResultsButton
                        options={isEvent ? EVENT_OPTIONS : m.poll_options ?? []}
                        votes={pollVotes[m.id] ?? []}
                        nameByDigits={nameByDigits}
                      />
                    ) : null}
                    <div className="line-clamp-3">{m.message}</div>
                  </div>

                  {/* Attachment */}
                  {m.attachment_url ? (
                    <div className="pl-6">
                      <a
                        href={m.attachment_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-foreground hover:text-primary"
                      >
                        <Paperclip className="size-3.5" />
                        <span className="truncate max-w-[200px]">
                          {m.attachment_filename ?? "Pièce jointe"}
                        </span>
                      </a>
                    </div>
                  ) : null}

                  {/* Error detail (mobile) */}
                  {m.erreur ? (
                    <div className="pl-6 text-xs text-destructive line-clamp-2">
                      {m.erreur}
                    </div>
                  ) : null}

                  {/* Bottom row: author + actions */}
                  <div className="flex items-center justify-between gap-2 pl-6 pt-1">
                    <span className="text-xs text-muted-foreground">
                      par {m.cree_par}
                    </span>
                    <div className="flex items-center gap-1">
                      {canManage && m.erreur && (
                        <RetryMessageButton id={m.id} />
                      )}
                      {canManage && !m.envoye && !m.erreur && (
                        <PauseMessageButton
                          id={m.id}
                          paused={Boolean(m.pause)}
                        />
                      )}
                      {!isPoll && !isEvent && (
                        <>
                          <SaveTemplateButton
                            message={m.message}
                            attachmentUrl={m.attachment_url}
                            attachmentFilename={m.attachment_filename}
                          />
                          <DuplicateMessageButton message={m} />
                        </>
                      )}
                      {canManage && m.envoye && (
                        <SentMessageActions message={m} />
                      )}
                      {canEdit && !isEvent && (
                        <EditMessageDialog
                          message={m}
                          recipients={recipients}
                        />
                      )}
                      {canManage && (
                        <DeleteMessageButton
                          id={m.id}
                          recipientLabel={recipientLabel}
                          formattedDate={formatDate(m.date_envoi)}
                        />
                      )}
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>

          {/* Pagination */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 px-1">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Lignes par page</span>
              <Select
                value={String(pageSize)}
                onValueChange={(v) => setPageSize(Number(v ?? "20"))}
              >
                <SelectTrigger className="w-[80px] h-8">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2 sm:ml-auto">
              <span className="text-xs text-muted-foreground tabular-nums">
                {pageStart + 1}–{Math.min(pageStart + pageSize, sorted.length)}{" "}
                / {sorted.length}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                aria-label="Page précédente"
                className="size-9"
              >
                <ChevronLeft />
              </Button>
              <span className="text-xs tabular-nums px-1 min-w-[40px] text-center">
                {safePage} / {totalPages}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                aria-label="Page suivante"
                className="size-9"
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function SortableHead({
  field,
  label,
  active,
  dir,
  onSort,
  className,
}: {
  field: SortField
  label: string
  active: SortField | null
  dir: SortDir
  onSort: (f: SortField) => void
  className?: string
}) {
  const isActive = active === field
  return (
    <TableHead className={className}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className="flex items-center gap-1 hover:text-foreground"
      >
        {label}
        {isActive ? (
          dir === "asc" ? (
            <ArrowUp className="size-3.5" />
          ) : (
            <ArrowDown className="size-3.5" />
          )
        ) : (
          <ChevronsUpDown className="size-3.5 opacity-40" />
        )}
      </button>
    </TableHead>
  )
}

const ACK_LABEL: Record<number, string> = {
  1: "Envoyé",
  2: "Reçu",
  3: "Lu",
  4: "Écouté",
}

function StatusBadge({
  message,
  ack,
}: {
  message: ScheduledMessage
  ack?: number
}) {
  if (message.erreur) {
    return (
      <Badge
        variant="destructive"
        className="gap-1 shrink-0"
        title={message.erreur}
      >
        <AlertTriangle className="size-3" />
        Échec
      </Badge>
    )
  }
  if (message.envoye && message.supprime) {
    return (
      <Badge variant="outline" className="gap-1 shrink-0 text-muted-foreground" title="Supprimé pour tout le monde sur WhatsApp">
        <Ban className="size-3" />
        Supprimé
      </Badge>
    )
  }
  if (message.envoye) {
    // Indicateur d'accusé WhatsApp si connu : ✓ (envoyé), ✓✓ (reçu),
    // ✓✓ bleu (lu/écouté).
    const level = ack ?? 0
    const read = level >= 3
    return (
      <Badge
        variant="secondary"
        className="gap-1 shrink-0"
        title={level > 0 ? ACK_LABEL[level] : "Envoyé"}
      >
        {level >= 2 ? (
          <CheckCheck className={cn("size-3", read && "text-sky-500")} />
        ) : (
          <Check className="size-3" />
        )}
        {level >= 2 ? ACK_LABEL[level] : "Envoyé"}
        {message.modifie ? " · modifié" : ""}
      </Badge>
    )
  }
  if (message.pause) {
    return (
      <Badge
        variant="outline"
        className="gap-1 shrink-0 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-800"
      >
        <Pause className="size-3" />
        En pause
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="gap-1 shrink-0">
      <CalendarClock className="size-3" />
      À venir
    </Badge>
  )
}

function PauseMessageButton({
  id,
  paused,
}: {
  id: string
  paused: boolean
}) {
  const [isPending, startTransition] = useTransition()

  function onClick() {
    const fd = new FormData()
    fd.set("id", id)
    fd.set("pause", paused ? "off" : "on")
    startTransition(async () => {
      const res = await setPauseMessageAction(fd)
      if (res?.error) toast.error(res.error)
      else toast.success(paused ? "Message réactivé" : "Message mis en pause")
    })
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      disabled={isPending}
      className="text-muted-foreground hover:text-foreground size-9 md:size-7"
      aria-label={paused ? "Réactiver l'envoi" : "Mettre en pause"}
      title={paused ? "Réactiver l'envoi" : "Mettre en pause (ne sera pas envoyé)"}
    >
      {paused ? <Play /> : <Pause />}
    </Button>
  )
}

function RetryMessageButton({ id }: { id: string }) {
  const [isPending, startTransition] = useTransition()

  function onClick() {
    const fd = new FormData()
    fd.set("id", id)
    startTransition(async () => {
      const res = await retryMessageAction(fd)
      if (res?.error) {
        toast.error(res.error)
      } else {
        toast.success("Message remis en file d'envoi")
      }
    })
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      disabled={isPending}
      className="text-muted-foreground hover:text-foreground size-9 md:size-7"
      aria-label="Réessayer l'envoi"
      title="Réessayer l'envoi"
    >
      <RotateCcw />
    </Button>
  )
}

function DuplicateMessageButton({ message }: { message: ScheduledMessage }) {
  return (
    <Button
      nativeButton={false}
      render={<Link href={duplicateHref(message)} />}
      variant="ghost"
      size="icon"
      className="text-muted-foreground hover:text-foreground size-9 md:size-7"
      aria-label="Dupliquer ce message"
      title="Dupliquer ce message"
    >
      <Copy />
    </Button>
  )
}

function DeleteMessageButton({
  id,
  recipientLabel,
  formattedDate,
}: {
  id: string
  recipientLabel: string
  formattedDate: string
}) {
  const [isPending, startTransition] = useTransition()

  function onClick() {
    if (
      !confirm(
        `Supprimer le message du ${formattedDate} pour ${recipientLabel} ?`
      )
    ) {
      return
    }
    const fd = new FormData()
    fd.set("id", id)
    startTransition(async () => {
      const res = await deleteMessageAction(fd)
      if (res?.error) {
        toast.error(res.error)
      } else {
        toast.success("Message supprimé")
      }
    })
  }

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      disabled={isPending}
      className="text-muted-foreground hover:text-destructive size-9 md:size-7"
      aria-label="Supprimer ce message"
      title="Supprimer ce message"
    >
      <Trash2 />
    </Button>
  )
}
