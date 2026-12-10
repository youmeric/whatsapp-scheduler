import { redirect } from "next/navigation"
import { getSession } from "@/lib/auth"
import { isAdminOrAbove } from "@/lib/db"
import { getBotBase, getWaGroups } from "@/lib/bot"
import { WhatsappStatusPanel } from "@/components/whatsapp-status-panel"
import { WaGroupsList } from "@/components/wa-groups-list"

export const dynamic = "force-dynamic"

export default async function WhatsappPage() {
  const session = await getSession()
  if (!session) redirect("/login")
  if (!isAdminOrAbove(session.role)) redirect("/messages")

  const configured = !!getBotBase()
  const groups = configured ? await getWaGroups() : []

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          État de la connexion du bot, QR code à scanner et groupes WhatsApp
          disponibles comme destinataires.
        </p>
      </div>
      {configured ? (
        <>
          <WhatsappStatusPanel />
          <WaGroupsList groups={groups} />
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
