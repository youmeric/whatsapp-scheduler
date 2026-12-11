// Serveur MCP (Model Context Protocol) — « connecteur » Claude pour le site.
//
// À ajouter dans Claude : Paramètres → Connecteurs → Ajouter un connecteur
// personnalisé → URL : https://<site>/api/mcp/<MCP_TOKEN>
//
// Transport « Streamable HTTP » minimal, sans session : chaque POST contient
// une requête JSON-RPC 2.0, la réponse est du JSON. L'authentification se fait
// par le jeton secret dans l'URL (les connecteurs personnalisés de Claude ne
// permettent pas d'ajouter un header) : garde cette URL privée.
//
// Outils exposés :
//   lister_contacts     contacts du carnet, groupes du site, groupes WhatsApp
//   lister_messages     messages programmés (filtres statut / dates / recherche)
//   programmer_messages crée un ou plusieurs messages (avec vérification à blanc)
//   modifier_message    change date / heure / texte d'un message non envoyé
//   supprimer_messages  supprime des messages non envoyés
//   mettre_en_pause     met en pause / réactive un message

import crypto from "node:crypto"
import type { NextRequest } from "next/server"
import { deleteMessage, getMessages, putMessage } from "@/lib/data"
import {
  createPreparedRows,
  fullRow,
  labelFor,
  loadDirectory,
  parseDate,
  parseTime,
  prepareRows,
  type ScheduleInput,
} from "@/lib/message-service"
import { logAudit } from "@/lib/audit"
import {
  listAttachments,
  resolveAttachment,
  saveAttachment,
  saveAttachmentFromUrl,
  storedNameFromUrl,
} from "@/lib/attachments"
import { getPollVotesMap, listTemplates } from "@/lib/db"
import { buildQuickRecaps } from "@/lib/quick"
import { digitsOnly } from "@/lib/phone"
import { nowLocalDateTime } from "@/lib/datetime"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const MCP_USER = () => process.env.MCP_USERNAME?.trim() || "claude"

function tokenOk(given: string): boolean {
  const expected = process.env.MCP_TOKEN?.trim()
  if (!expected || expected.length < 24) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ------------------------------------------------------------------ outils

const MESSAGE_ITEM_SCHEMA = {
  type: "object",
  properties: {
    date: {
      type: "string",
      description: "Date d'envoi : AAAA-MM-JJ ou JJ/MM/AAAA (fuseau Europe/Paris).",
    },
    heure: {
      type: "string",
      description: "Heure d'envoi HH:MM (24 h). Par défaut 10:00.",
    },
    destinataires: {
      type: "array",
      items: { type: "string" },
      description:
        "Noms de contacts du carnet, numéros (06…, +33…), noms de groupes du site (tous leurs membres reçoivent le message individuellement) ou noms de groupes WhatsApp. Utiliser lister_contacts pour connaître les noms exacts.",
    },
    message: {
      type: "string",
      description:
        "Texte (mise en forme WhatsApp *gras* _italique_ ~barré~). Variables : {nom}, {prenom}, {date}, {date+N}, {jour}, {semaine}. Pour un sondage : la question. 1500 caractères max.",
    },
    piece_jointe: {
      type: "string",
      description:
        "Optionnel : pièce jointe déjà sur le serveur — son id ou son nom (voir lister_pieces_jointes ; pour un nouveau fichier, appeler d'abord ajouter_piece_jointe). Le message devient la légende. Pas avec un sondage.",
    },
    modele: {
      type: "string",
      description:
        "Optionnel : nom d'un modèle (voir lister_modeles). Son texte est utilisé si « message » est vide, et sa pièce jointe si « piece_jointe » est absent.",
    },
    evenement: {
      type: "object",
      description:
        "Optionnel : envoie une invitation à un événement WhatsApp (le message devient le titre). Les destinataires répondent J'y vais / Je n'y vais pas / Peut-être.",
      properties: {
        debut: { type: "string", description: "Début : « 24/12/2026 18:00 » ou « 2026-12-24T18:00 »." },
        fin: { type: "string", description: "Fin (optionnel), même format." },
        lieu: { type: "string" },
        description: { type: "string" },
      },
      required: ["debut"],
    },
    question_rapide: {
      type: "boolean",
      description:
        "Question rapide : chaque destinataire reçoit la question en privé et coche UNE réponse (choix de « sondage.choix », Oui/Non par défaut). Les réponses sont regroupées dans un récap (outil resultats_questions_rapides).",
    },
    notifier_tous: {
      type: "boolean",
      description: "Groupes WhatsApp : notifier tous les membres (mention invisible), même ceux qui ont mis le groupe en sourdine.",
    },
    relance_heures: {
      type: "number",
      description: "Sondage / événement : relancer ceux qui n'ont pas répondu N heures après l'envoi (ex. 24).",
    },
    sondage: {
      type: "object",
      description: "Optionnel : transforme le message en sondage WhatsApp.",
      properties: {
        choix: { type: "array", items: { type: "string" }, description: "2 à 12 choix." },
        multiple: { type: "boolean", description: "Plusieurs réponses possibles." },
      },
      required: ["choix"],
    },
  },
  required: ["date", "destinataires"],
}

const TOOLS = [
  {
    name: "lister_contacts",
    description:
      "Liste les destinataires possibles : contacts du carnet (nom + numéro), groupes du site (listes de contacts) et groupes WhatsApp. À appeler avant de programmer des messages pour utiliser les noms exacts.",
    inputSchema: {
      type: "object",
      properties: {
        recherche: { type: "string", description: "Filtre optionnel sur le nom." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "lister_messages",
    description:
      "Liste les messages WhatsApp programmés, triés par date d'envoi. Par défaut : ceux à venir.",
    inputSchema: {
      type: "object",
      properties: {
        statut: {
          type: "string",
          enum: ["a_venir", "envoyes", "erreurs", "en_pause", "tous"],
          description: "Défaut : a_venir (non envoyés).",
        },
        du: { type: "string", description: "Date de début incluse (AAAA-MM-JJ)." },
        au: { type: "string", description: "Date de fin incluse (AAAA-MM-JJ)." },
        recherche: {
          type: "string",
          description: "Texte cherché dans le message ou le nom du destinataire.",
        },
        limite: { type: "number", description: "Nombre max de résultats (défaut 50, max 500)." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "lister_pieces_jointes",
    description:
      "Liste les pièces jointes déjà présentes sur le serveur (images, PDF, documents, audio, vidéo) avec leur id, leur nom d'origine et où elles sont utilisées. On peut les réutiliser dans programmer_messages (champ piece_jointe).",
    inputSchema: {
      type: "object",
      properties: {
        recherche: { type: "string", description: "Filtre optionnel sur le nom." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ajouter_piece_jointe",
    description:
      "Ajoute un fichier à la bibliothèque des pièces jointes (16 Mo max ; jpg, png, webp, gif, heic, pdf, doc(x), xls(x), mp3, ogg, m4a, mp4, 3gp). Fournir SOIT une URL https publique (liens de partage Google Drive / Dropbox acceptés), SOIT le contenu en base64. Renvoie l'id à utiliser dans programmer_messages.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL https du fichier à télécharger." },
        contenu_base64: {
          type: "string",
          description: "Contenu du fichier encodé en base64 (sans préfixe data:).",
        },
        nom_fichier: {
          type: "string",
          description: "Nom du fichier avec son extension (ex. planning-janvier.pdf). Obligatoire avec contenu_base64.",
        },
      },
    },
  },
  {
    name: "resultats_questions_rapides",
    description:
      "Récap des questions rapides : pour chaque question, nombre de réponses par choix, qui a répondu quoi, et qui n'a pas encore répondu.",
    inputSchema: {
      type: "object",
      properties: {
        recherche: { type: "string", description: "Filtre optionnel sur le texte de la question." },
        limite: { type: "number", description: "Nombre max de questions (défaut 10)." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "lister_modeles",
    description:
      "Liste les modèles de messages enregistrés sur le site (nom, texte, pièce jointe éventuelle). Utilisables dans programmer_messages (champ modele).",
    inputSchema: {
      type: "object",
      properties: { recherche: { type: "string", description: "Filtre optionnel sur le nom." } },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "programmer_messages",
    description:
      "Programme un ou plusieurs messages WhatsApp, sondages ou événements (jusqu'à 500 lignes ; chaque ligne peut viser plusieurs destinataires). Tout est vérifié d'abord : si une ligne est invalide (destinataire inconnu, date passée…), RIEN n'est créé et les erreurs sont renvoyées pour correction. Utiliser verification_seule=true pour un essai à blanc.",
    inputSchema: {
      type: "object",
      properties: {
        messages: { type: "array", items: MESSAGE_ITEM_SCHEMA, minItems: 1, maxItems: 500 },
        verification_seule: {
          type: "boolean",
          description: "true = valide et montre le résultat sans rien créer.",
        },
      },
      required: ["messages"],
    },
  },
  {
    name: "modifier_message",
    description:
      "Modifie un message programmé non encore envoyé (date, heure et/ou texte). L'id vient de lister_messages.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        date: { type: "string", description: "Nouvelle date (AAAA-MM-JJ ou JJ/MM/AAAA)." },
        heure: { type: "string", description: "Nouvelle heure HH:MM." },
        message: { type: "string", description: "Nouveau texte." },
        piece_jointe: {
          type: "string",
          description: "Nouvelle pièce jointe (id ou nom, voir lister_pieces_jointes) ; chaîne vide pour la retirer.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "supprimer_messages",
    description: "Supprime des messages programmés non envoyés (ids issus de lister_messages).",
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" }, minItems: 1 } },
      required: ["ids"],
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "mettre_en_pause",
    description: "Met en pause (pause=true) ou réactive (pause=false) un message non envoyé.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, pause: { type: "boolean" } },
      required: ["id", "pause"],
    },
  },
]

type Args = Record<string, unknown>
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }

function text(obj: unknown, isError = false): ToolResult {
  return {
    content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v))

async function callTool(name: string, args: Args): Promise<ToolResult> {
  switch (name) {
    case "lister_contacts": {
      const dir = await loadDirectory()
      const q = str(args.recherche).toLowerCase()
      const match = (s: string) => !q || s.toLowerCase().includes(q)
      return text({
        contacts: dir.contacts
          .filter((c) => match(c.nom))
          .map((c) => ({ nom: c.nom, numero: digitsOnly(c.numero) })),
        groupes_du_site: dir.siteGroups
          .filter((g) => match(g.nom))
          .map((g) => ({
            nom: g.nom,
            membres: g.numeros.map(
              (n) => dir.contacts.find((c) => digitsOnly(c.numero) === digitsOnly(n))?.nom ?? n
            ),
          })),
        groupes_whatsapp: dir.waGroups
          .filter((g) => match(g.name))
          .map((g) => ({ nom: g.name, participants: g.participants })),
      })
    }

    case "lister_pieces_jointes": {
      const q = str(args.recherche).toLowerCase()
      const items = listAttachments().filter((a) => !q || a.nom.toLowerCase().includes(q))
      return text({
        total: items.length,
        pieces_jointes: items.slice(0, 200).map((a) => ({
          id: a.id,
          nom: a.nom,
          type: a.type,
          taille_ko: a.taille_ko,
          ajoute_le: a.ajoute_le,
          ...(a.utilise_par.length ? { utilise_par: a.utilise_par } : {}),
        })),
      })
    }

    case "ajouter_piece_jointe": {
      try {
        let saved
        if (str(args.url)) {
          saved = await saveAttachmentFromUrl(str(args.url), str(args.nom_fichier) || undefined)
        } else if (str(args.contenu_base64)) {
          const nom = str(args.nom_fichier)
          if (!nom) return text("nom_fichier est obligatoire avec contenu_base64.", true)
          const b64 = str(args.contenu_base64).replace(/^data:[^,]*,/, "").replace(/\s/g, "")
          saved = await saveAttachment(Buffer.from(b64, "base64"), nom)
        } else {
          return text("Fournir url OU contenu_base64 (+ nom_fichier).", true)
        }
        logAudit({ username: MCP_USER(), action: "upload_attachment", target: saved.filename, details: { source: "claude", nom: saved.original_name } })
        return text({
          ok: true,
          id: saved.filename,
          nom: saved.original_name,
          taille_ko: Math.round(saved.size / 1024),
          utilisation: "Passe cet id (ou ce nom) dans le champ piece_jointe de programmer_messages.",
        })
      } catch (err) {
        return text(`Échec : ${err instanceof Error ? err.message : String(err)}`, true)
      }
    }

    case "resultats_questions_rapides": {
      const [messages, dir] = await Promise.all([getMessages(), loadDirectory()])
      const sizes = new Map(dir.waGroups.map((g) => [g.id, Math.max(0, (g.participants ?? 1) - 1)]))
      const q = str(args.recherche).toLowerCase()
      const limite = Math.min(Math.max(Number(args.limite) || 10, 1), 50)
      const recaps = buildQuickRecaps(
        messages,
        getPollVotesMap(),
        (a) => labelFor(a, dir),
        (g) => sizes.get(g) ?? null
      ).filter((r) => !q || r.question.toLowerCase().includes(q))
      return text(
        recaps.slice(0, limite).map((r) => ({
          question: r.question,
          date: r.date,
          heure: r.heure,
          destinataires: r.envois,
          envoyes: r.envoyes,
          reponses: Object.fromEntries(r.counts.map((c) => [c.option, { nombre: c.count, qui: c.who }])),
          sans_reponse: r.sansReponse,
          ...(r.sansReponseGroupes ? { sans_reponse_membres_de_groupes: r.sansReponseGroupes } : {}),
        }))
      )
    }

    case "lister_modeles": {
      const q = str(args.recherche).toLowerCase()
      return text(
        listTemplates()
          .filter((t) => !q || t.nom.toLowerCase().includes(q))
          .map((t) => ({
            nom: t.nom,
            texte: t.contenu,
            ...(t.attachment_url
              ? { piece_jointe: t.attachment_filename || storedNameFromUrl(t.attachment_url) }
              : {}),
          }))
      )
    }

    case "lister_messages": {
      const [messages, dir] = await Promise.all([getMessages(), loadDirectory()])
      const statut = str(args.statut) || "a_venir"
      const du = args.du ? parseDate(str(args.du)) : null
      const au = args.au ? parseDate(str(args.au)) : null
      const q = str(args.recherche).toLowerCase()
      const limite = Math.min(Math.max(Number(args.limite) || 50, 1), 500)
      const rows = messages
        .filter((m) => {
          if (statut === "a_venir" && m.envoye) return false
          if (statut === "envoyes" && !m.envoye) return false
          if (statut === "erreurs" && !m.erreur) return false
          if (statut === "en_pause" && !m.pause) return false
          if (du && m.date_envoi < du) return false
          if (au && m.date_envoi > au) return false
          if (q) {
            const label = labelFor(m.destinataire, dir).toLowerCase()
            if (!m.message.toLowerCase().includes(q) && !label.includes(q)) return false
          }
          return true
        })
        .sort((a, b) =>
          `${a.date_envoi} ${a.heure_envoi ?? "10:00"}`.localeCompare(
            `${b.date_envoi} ${b.heure_envoi ?? "10:00"}`
          )
        )
      return text({
        total: rows.length,
        messages: rows.slice(0, limite).map((m) => ({
          id: m.id,
          date: m.date_envoi,
          heure: m.heure_envoi ?? "10:00",
          destinataire: labelFor(m.destinataire, dir),
          message: m.message,
          ...(m.type === "poll" ? { sondage: m.poll_options } : {}),
          ...(m.type === "event"
            ? {
                evenement: {
                  debut: m.event_start,
                  ...(m.event_end ? { fin: m.event_end } : {}),
                  ...(m.event_location ? { lieu: m.event_location } : {}),
                },
              }
            : {}),
          ...(m.attachment_filename ? { piece_jointe: m.attachment_filename } : {}),
          envoye: m.envoye,
          ...(m.pause ? { en_pause: true } : {}),
          ...(m.erreur ? { erreur: m.erreur } : {}),
        })),
      })
    }

    case "programmer_messages": {
      const items = Array.isArray(args.messages) ? (args.messages as Args[]) : []
      if (items.length === 0) return text("Aucun message fourni.", true)
      if (items.length > 500) return text("500 lignes maximum par appel.", true)
      const templates = listTemplates()
      const preErrors: string[][] = []
      const inputs: ScheduleInput[] = items.map((it) => {
        const sondage = it.sondage as Args | undefined
        const errs: string[] = []
        preErrors.push(errs)
        // Modèle : texte par défaut + pièce jointe par défaut.
        let tplText = ""
        let tplAtt: { url: string; filename: string } | undefined
        if (str(it.modele)) {
          const want = str(it.modele).trim().toLowerCase()
          const tpl =
            templates.find((t) => t.nom.toLowerCase() === want) ??
            templates.find((t) => t.nom.toLowerCase().includes(want))
          if (!tpl) errs.push(`modèle inconnu « ${str(it.modele)} » (voir lister_modeles)`)
          else {
            tplText = tpl.contenu
            if (tpl.attachment_url) {
              tplAtt = {
                url: tpl.attachment_url,
                filename: tpl.attachment_filename || storedNameFromUrl(tpl.attachment_url) || "fichier",
              }
            }
          }
        }
        let att = tplAtt
        if (str(it.piece_jointe)) {
          const r = resolveAttachment(str(it.piece_jointe))
          if ("error" in r) errs.push(r.error)
          else att = r
        }
        if (att && sondage) errs.push("un sondage ne peut pas avoir de pièce jointe")
        const ev = it.evenement as Args | undefined
        return {
          ...(ev && str(ev.debut)
            ? {
                evenement: {
                  debut: str(ev.debut),
                  fin: str(ev.fin) || undefined,
                  lieu: str(ev.lieu) || undefined,
                  description: str(ev.description) || undefined,
                },
              }
            : {}),
          ...(it.notifier_tous === true ? { notifier_tous: true } : {}),
          ...(it.question_rapide === true ? { question_rapide: true } : {}),
          ...(Number(it.relance_heures) > 0 ? { relance_heures: Number(it.relance_heures) } : {}),
          ...(att ? { attachment_url: att.url, attachment_filename: att.filename } : {}),
          date: str(it.date),
          heure: it.heure ? str(it.heure) : undefined,
          destinataires: Array.isArray(it.destinataires)
            ? (it.destinataires as unknown[]).map(str)
            : it.destinataires
              ? [str(it.destinataires)]
              : [],
          message: str(it.message) || tplText || (att ? " " : ""),
          ...(sondage && Array.isArray(sondage.choix)
            ? {
                sondage: {
                  choix: (sondage.choix as unknown[]).map(str),
                  multiple: sondage.multiple === true,
                },
              }
            : {}),
        }
      })
      const dir = await loadDirectory()
      const rows = prepareRows(inputs, dir, preErrors)
      const errors = rows
        .filter((r) => r.errors.length > 0)
        .map((r) => ({ ligne: r.index + 1, erreurs: r.errors }))
      const warnings = rows
        .filter((r) => r.warnings.length > 0)
        .map((r) => ({ ligne: r.index + 1, avertissements: r.warnings }))
      const total = rows.reduce((n, r) => n + r.addresses.length, 0)
      const resume = rows.map((r) => ({
        ligne: r.index + 1,
        date: r.date,
        heure: r.heure ?? "10:00",
        destinataires: r.labels,
        ...(r.attachment_filename ? { piece_jointe: r.attachment_filename } : {}),
        ...(r.type === "event" ? { evenement: r.event_start } : {}),
        ...(r.type === "poll" ? { sondage: r.poll_options } : {}),
      }))

      if (errors.length > 0) {
        return text(
          {
            cree: 0,
            message: "Rien n'a été créé : corrige les lignes en erreur puis relance.",
            erreurs: errors,
            ...(warnings.length ? { avertissements: warnings } : {}),
          },
          true
        )
      }
      if (args.verification_seule === true) {
        return text({
          verification: "OK",
          messages_qui_seraient_crees: total,
          resume,
          ...(warnings.length ? { avertissements: warnings } : {}),
        })
      }
      const res = await createPreparedRows(rows, dir, { username: MCP_USER(), source: "claude" })
      return text(
        {
          cree: res.created,
          ids: res.ids,
          resume,
          ...(res.failures.length
            ? { echecs: res.failures.map((f) => ({ ...f, ligne: f.index + 1 })) }
            : {}),
          ...(warnings.length ? { avertissements: warnings } : {}),
        },
        res.failures.length > 0 && res.created === 0
      )
    }

    case "modifier_message":
    case "mettre_en_pause": {
      const id = str(args.id)
      const messages = await getMessages()
      const target = messages.find((m) => m.id === id)
      if (!target) return text(`Message ${id} introuvable.`, true)
      if (target.envoye) return text("Ce message a déjà été envoyé.", true)
      const patch = fullRow(target)
      if (name === "mettre_en_pause") {
        patch.pause = args.pause === true
      } else {
        if (args.date !== undefined) {
          const d = parseDate(str(args.date))
          if (!d) return text("Date invalide.", true)
          if (d < nowLocalDateTime().slice(0, 10)) return text("Date passée.", true)
          patch.date_envoi = d
        }
        if (args.heure !== undefined) {
          const h = parseTime(str(args.heure))
          if (!h) return text("Heure invalide.", true)
          patch.heure_envoi = h
        }
        if (args.piece_jointe !== undefined) {
          if (target.type === "poll") return text("Un sondage ne peut pas avoir de pièce jointe.", true)
          if (str(args.piece_jointe) === "") {
            patch.attachment_url = ""
            patch.attachment_filename = ""
          } else {
            const att = resolveAttachment(str(args.piece_jointe))
            if ("error" in att) return text(att.error, true)
            patch.attachment_url = att.url
            patch.attachment_filename = att.filename
          }
        }
        if (args.message !== undefined) {
          const msg = str(args.message).trim()
          if (!msg || msg.length > 1500) return text("Texte vide ou trop long.", true)
          patch.message = msg
        }
      }
      const r = await putMessage(id, patch)
      if (!r.ok) return text(`Erreur : ${r.error}`, true)
      logAudit({
        username: MCP_USER(),
        action: "update_message",
        target: id,
        details: { source: "claude", ...(name === "mettre_en_pause" ? { pause: patch.pause } : {}) },
      })
      return text({ ok: true, id, date: patch.date_envoi, heure: patch.heure_envoi, pause: patch.pause })
    }

    case "supprimer_messages": {
      const ids = Array.isArray(args.ids) ? (args.ids as unknown[]).map(str) : []
      const messages = await getMessages()
      const byId = new Map(messages.map((m) => [m.id, m]))
      const out: { id: string; resultat: string }[] = []
      for (const id of ids) {
        const m = byId.get(id)
        if (!m) {
          out.push({ id, resultat: "introuvable" })
          continue
        }
        if (m.envoye) {
          out.push({ id, resultat: "déjà envoyé, conservé" })
          continue
        }
        const r = await deleteMessage(id)
        out.push({ id, resultat: r.ok ? "supprimé" : `erreur : ${r.error}` })
        if (r.ok) {
          logAudit({ username: MCP_USER(), action: "delete_message", target: id, details: { source: "claude" } })
        }
      }
      return text(out)
    }
  }
  return text(`Outil inconnu : ${name}`, true)
}

// ------------------------------------------------------------------ JSON-RPC

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Args }

async function handle(req: RpcRequest): Promise<unknown | null> {
  const isNotification = req.id === undefined || req.id === null
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result })
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id: req.id ?? null,
    error: { code, message },
  })

  switch (req.method) {
    case "initialize": {
      const asked = str(req.params?.protocolVersion)
      return reply({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "whatsapp-scheduler", title: "WhatsApp Scheduler", version: "1.0.0" },
        instructions:
          "Programmation de messages WhatsApp. Appelle lister_contacts avant programmer_messages pour utiliser les noms exacts. Dates en heure de Paris ; heure par défaut 10:00. Pour un gros lot, fais d'abord programmer_messages avec verification_seule=true et montre le résumé à l'utilisateur. Pièces jointes : réutilise celles de lister_pieces_jointes, ou ajoute un fichier avec ajouter_piece_jointe (URL https ou base64), puis passe son id dans piece_jointe. Modèles : lister_modeles puis champ modele.",
      })
    }
    case "ping":
      return reply({})
    case "tools/list":
      return reply({ tools: TOOLS })
    case "tools/call": {
      const name = str(req.params?.name)
      const args = (req.params?.arguments ?? {}) as Args
      try {
        return reply(await callTool(name, args))
      } catch (err) {
        return reply(text(`Erreur : ${err instanceof Error ? err.message : String(err)}`, true))
      }
    }
    default:
      if (isNotification) return null // notifications/initialized, etc.
      return fail(-32601, `Méthode non supportée : ${req.method}`)
  }
}

export async function POST(request: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params
  if (!tokenOk(token)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 }
    )
  }
  const batch = Array.isArray(body)
  const reqs = (batch ? body : [body]) as RpcRequest[]
  const responses = (await Promise.all(reqs.map(handle))).filter((r) => r !== null)
  if (responses.length === 0) return new Response(null, { status: 202 })
  return Response.json(batch ? responses : responses[0])
}

export async function GET() {
  // Pas de flux SSE côté serveur : le client utilise uniquement POST.
  return new Response(null, { status: 405, headers: { Allow: "POST" } })
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } })
}
