"use client"

import { useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  ListChecks,
  Loader2,
  Upload,
  XCircle,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  previewImportAction,
  runImportAction,
  type ImportPreview,
} from "@/app/(app)/messages/import/actions"

const EXAMPLE = `date;heure;destinataire;message;choix;multiple
24/12/2026;09:00;Marie Dupont;Joyeux Noël {prenom} 🎄;;
26/12/2026;18h;Équipe B;Rappel : manœuvre samedi 9h, tenue de sport.;;
28/12/2026;10:00;06 12 34 56 78|Jean Martin;Qui est dispo pour le 31 ?;Oui|Non|Peut-être;non`

function fmtDate(iso: string): string {
  if (!iso) return "—"
  const [y, m, d] = iso.split("-")
  return `${d}/${m}/${y}`
}

export function ImportMessagesForm() {
  const router = useRouter()
  const fileRef = useRef<HTMLInputElement>(null)
  const [text, setText] = useState("")
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [analysedText, setAnalysedText] = useState("")
  const [isAnalysing, startAnalyse] = useTransition()
  const [isImporting, startImport] = useTransition()

  const stale = preview !== null && analysedText !== text
  const errorRows = preview?.rows.filter((r) => r.errors.length > 0).length ?? 0
  const okRows = (preview?.rows.length ?? 0) - errorRows

  function analyse(value = text) {
    if (!value.trim()) return
    startAnalyse(async () => {
      const res = await previewImportAction(value)
      if (res.error) toast.error(res.error)
      setPreview(res)
      setAnalysedText(value)
    })
  }

  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (!f) return
    f.text().then((t) => {
      setText(t)
      analyse(t)
    })
    e.target.value = ""
  }

  function runImport() {
    startImport(async () => {
      const res = await runImportAction(text)
      if (res.error) {
        toast.error(res.error)
        return
      }
      if (res.failures && res.failures.length > 0) {
        toast.warning(
          `${res.created} message(s) créé(s), ${res.failures.length} échec(s) : ${res.failures[0].error}`
        )
      } else {
        toast.success(
          `${res.created} message(s) programmé(s)` +
            (res.skipped ? ` — ${res.skipped} ligne(s) en erreur ignorée(s)` : "")
        )
      }
      router.push(`/messages?created=${res.created ?? 0}`)
    })
  }

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ListChecks className="size-4" /> Données
          </CardTitle>
          <CardDescription>
            Une ligne par message. Colonnes :{" "}
            <code>date ; heure ; destinataire ; message ; choix ; multiple</code>{" "}
            (l&apos;en-tête est facultatif ; séparateur tabulation, « ; » ou « , »).
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <ul className="list-disc pl-5 text-xs text-muted-foreground space-y-0.5">
            <li>
              <b>Date</b> : 24/12/2026, 24/12 ou 2026-12-24 · <b>Heure</b> : 9h,
              09:00, 18h30 (vide = 10:00)
            </li>
            <li>
              <b>Destinataire</b> : nom du carnet, numéro (06…, +33…), groupe du
              site ou groupe WhatsApp. Plusieurs : séparés par « | ».
            </li>
            <li>
              <b>Message</b> : variables {"{nom}"}, {"{prenom}"}, {"{date}"}…
              acceptées ; « \n » = retour à la ligne.
            </li>
            <li>
              <b>Sondage</b> : remplir <b>choix</b> (« Oui|Non ») ; le message
              devient la question. <b>multiple</b> = oui pour plusieurs réponses.
            </li>
            <li>
              <b>Événement</b> : remplir <b>debut</b> (« 24/12/2026 18:00 ») ; le
              message devient le titre. Facultatif : <b>fin</b>, <b>lieu</b>,{" "}
              <b>description</b>.
            </li>
            <li>
              Options : <b>notifier</b> = oui (groupes : notifier tout le monde),{" "}
              <b>relance</b> = nombre d&apos;heures (sondages / événements).
            </li>
          </ul>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={10}
            placeholder={EXAMPLE}
            className="font-mono text-xs"
          />
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => analyse()} disabled={!text.trim() || isAnalysing}>
              {isAnalysing ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
              Vérifier
            </Button>
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <FileUp /> Charger un CSV
            </Button>
            <Button variant="ghost" onClick={() => setText(EXAMPLE)}>
              Voir un exemple
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/plain"
              className="hidden"
              onChange={onFile}
            />
          </div>
        </CardContent>
      </Card>

      {preview && preview.rows.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Aperçu</CardTitle>
            <CardDescription>
              {okRows} ligne(s) valide(s) → <b>{preview.total}</b> message(s) à
              créer
              {errorRows > 0 && (
                <>
                  {" "}
                  · <span className="text-destructive">{errorRows} ligne(s) en erreur</span>{" "}
                  (elles seront ignorées)
                </>
              )}
              {stale && (
                <span className="block text-amber-600 dark:text-amber-400">
                  Le texte a changé depuis la vérification : clique sur « Vérifier ».
                </span>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">#</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Destinataire(s)</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead>État</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.rows.map((r) => (
                    <TableRow
                      key={r.index}
                      className={r.errors.length ? "bg-destructive/5" : undefined}
                    >
                      <TableCell className="text-muted-foreground">{r.index + 1}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {fmtDate(r.date)}
                        <span className="block text-xs text-muted-foreground">
                          {r.heure ?? "10:00"}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-[14rem]">
                        <div className="flex flex-wrap gap-1">
                          {r.labels.map((l, i) => (
                            <Badge key={i} variant="secondary">
                              {l}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-[22rem]">
                        {r.type === "poll" && (
                          <Badge variant="outline" className="mb-1">
                            Sondage
                          </Badge>
                        )}
                        {r.type === "event" && (
                          <Badge variant="outline" className="mb-1">
                            Événement · {r.event_start?.replace("T", " ")}
                            {r.event_location ? ` · ${r.event_location}` : ""}
                          </Badge>
                        )}
                        <p className="line-clamp-3 whitespace-pre-wrap text-sm">
                          {r.message}
                        </p>
                        {r.poll_options && (
                          <p className="text-xs text-muted-foreground">
                            {r.poll_options.join(" · ")}
                            {r.poll_multi ? " (choix multiples)" : ""}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="max-w-[16rem] text-xs">
                        {r.errors.length === 0 ? (
                          <span className="flex items-center gap-1 text-green-600 dark:text-green-400">
                            <CheckCircle2 className="size-3.5" /> OK
                          </span>
                        ) : (
                          r.errors.map((e, i) => (
                            <span key={i} className="flex items-start gap-1 text-destructive">
                              <XCircle className="mt-0.5 size-3.5 shrink-0" /> {e}
                            </span>
                          ))
                        )}
                        {r.warnings.map((w, i) => (
                          <span
                            key={i}
                            className="flex items-start gap-1 text-amber-600 dark:text-amber-400"
                          >
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {w}
                          </span>
                        ))}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="flex justify-end">
              <Button
                onClick={runImport}
                disabled={stale || preview.total === 0 || isImporting}
              >
                {isImporting ? <Loader2 className="animate-spin" /> : <Upload />}
                Programmer {preview.total} message(s)
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
