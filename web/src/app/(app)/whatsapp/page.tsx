import { redirect } from "next/navigation"
import { getSession } from "@/lib/auth"
import { isAdminOrAbove } from "@/lib/db"
import { getBotBase, getBotStatus, getWaGroups } from "@/lib/bot"
import { ContactCardSender } from "@/components/contact-card-sender"
import { listRecipientGroups } from "@/lib/db"
import { WhatsappStatusPanel } from "@/components/whatsapp-status-panel"
import { WaGroupsList } from "@/components/wa-groups-list"
import { StorageCard } from "@/components/storage-card"
import { getSetting } from "@/lib/db"
import { getMessages, getRecipients } from "@/lib/data"
import { isSqliteStorage } from "@/lib/store"

export const dynamic = "force-dynamic"

export default async function WhatsappPage() {
  const session = await getSession()
  if (!session) redirect("/login")
  if (!isAdminOrAbove(session.role)) redirect("/messages")

  const configured = !!getBotBase()
  const groups = configured ? await getWaGroups() : []
  const sqlite = isSqliteStorage()
  const status = configured ? await getBotStatus() : { me: undefined }
  const [messages, recipients] = sqlite
    ? await Promise.all([getMessages(), getRecipients()])
    : [[], []]

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          État de la connexion du bot, QR code à scanner et groupes WhatsApp
          disponibles comme destinataires.
        </p>
      </div>
      <StorageCard
        sqlite={sqlite}
        messages={messages.length}
        pending={messages.filter((m) => !m.envoye).length}
        recipients={recipients.length}
        importInfo={sqlite ? getSetting("sheet_import_done") : null}
        canReimport={!!process.env.N8N_WEBHOOK_BASE?.trim()}
      />
      {configured ? (
        <>
          <WhatsappStatusPanel />
          <WaGroupsList groups={groups} />
          {sqlite && (
            <ContactCardSender
              defaultName={getSetting("contact_card_name") ?? status.me?.name ?? "Bot CT Courzieu"}
              defaultIntro={
                getSetting("contact_card_intro") ??
                "Bonjour 👋 Ce numéro est celui des messages automatiques de la caserne. Enregistre-le dans tes contacts (bouton ci-dessous) pour savoir que c'est nous !"
              }
              contactsCount={recipients.length}
              siteGroups={listRecipientGroups().map((g) => ({
                id: g.id,
                nom: g.nom,
                n: g.numeros.split(",").filter(Boolean).length,
              }))}
              waGroups={groups.map((g) => ({ id: g.id, name: g.name }))}
              botNumber={status.me?.number ?? null}
            />
          )}
        </>
      ) : (
        <p className="rounded-md border bg-muted/40 p-4 text-sm">
          Bot non configuré : renseigne <code>BOT_URL</code> (ex.{" "}
          <code>http://192.168.1.125:3000</code>) et <code>BOT_API_KEY</code>{" "}
          dans <code>.env.production</code>, puis redémarre le site.
        </p>
      )}
    </div>
  )
}
