import Link from "next/link"
import { redirect } from "next/navigation"
import { CircleCheck, Plus } from "lucide-react"
import { getSession } from "@/lib/auth"
import { getMessages, getRecipientsWithWaGroups } from "@/lib/data"
import { getPollVotesMap } from "@/lib/db"
import { getWaGroups } from "@/lib/bot"
import { digitsOnly } from "@/lib/phone"
import { buildQuickRecaps } from "@/lib/quick"
import { Button } from "@/components/ui/button"
import { QuickRecapCard } from "@/components/quick-recap-card"

export const dynamic = "force-dynamic"

export default async function QuestionsPage() {
  const session = await getSession()
  if (!session) redirect("/login")

  const [messages, recipients, groups] = await Promise.all([
    getMessages(),
    getRecipientsWithWaGroups(),
    getWaGroups(),
  ])
  const names = new Map(recipients.map((r) => [digitsOnly(r.numero), r.nom]))
  const sizes = new Map(groups.map((g) => [g.id, Math.max(0, (g.participants ?? 1) - 1)]))
  const recaps = buildQuickRecaps(
    messages,
    getPollVotesMap(),
    (a) => names.get(digitsOnly(a)) ?? digitsOnly(a),
    (g) => sizes.get(g) ?? null
  )

  return (
    <div className="flex flex-col gap-6 max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <CircleCheck className="size-6" /> Questions rapides
          </h1>
          <p className="text-sm text-muted-foreground">
            Une question envoyée à chacun en privé, une seule réponse à cocher, et
            le récap de toutes les réponses ici.
          </p>
        </div>
        <Button nativeButton={false} render={<Link href="/messages/new?type=quick" />}>
          <Plus /> Nouvelle question
        </Button>
      </div>

      {recaps.length === 0 ? (
        <p className="rounded-md border bg-muted/40 p-6 text-center text-sm text-muted-foreground">
          Aucune question rapide pour l&apos;instant. Crée-en une avec « Nouvelle
          question » (ou depuis « Nouveau message » → Question rapide).
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {recaps.map((r) => (
            <QuickRecapCard key={r.id} recap={r} />
          ))}
        </div>
      )}
    </div>
  )
}
