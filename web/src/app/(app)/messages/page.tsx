import { Suspense } from "react"
import Link from "next/link"
import { redirect } from "next/navigation"
import { CalendarDays, Plus, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { getMessages, getRecipientsWithWaGroups } from "@/lib/data"
import { getSession } from "@/lib/auth"
import { getMessageAcksMap, getPollVotesMap } from "@/lib/db"
import { MessagesTable } from "@/components/messages-table"
import { StatsCards } from "@/components/stats-cards"
import { DashboardCharts } from "@/components/dashboard-charts"

export default async function MessagesPage() {
  const session = await getSession()
  if (!session) redirect("/login")
  const [messages, recipients] = await Promise.all([
    getMessages(),
    getRecipientsWithWaGroups(),
  ])
  const acks = getMessageAcksMap()
  const pollVotes = getPollVotesMap()
  // Les envois de test restent dans la liste mais pas dans les statistiques.
  const realMessages = messages.filter((m) => !m.test)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Messages programmés
          </h1>
          <p className="text-sm text-muted-foreground">
            {realMessages.filter((m) => !m.envoye).length} à venir ·{" "}
            {realMessages.filter((m) => m.envoye).length} envoyés
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            nativeButton={false}
            render={<Link href="/messages/calendar" />}
            variant="outline"
          >
            <CalendarDays />
            Calendrier
          </Button>
          <Button
            nativeButton={false}
            render={<Link href="/messages/import" />}
            variant="outline"
          >
            <Upload />
            Importer
          </Button>
          <Button nativeButton={false} render={<Link href="/messages/new" />}>
            <Plus />
            Nouveau message
          </Button>
        </div>
      </div>

      <StatsCards messages={realMessages} />

      {/* Suspense required because MessagesTable uses useSearchParams. */}
      <Suspense fallback={null}>
        <MessagesTable
          messages={messages}
          recipients={recipients}
          acks={acks}
          pollVotes={pollVotes}
          currentUser={{ username: session.username, role: session.role }}
        />
      </Suspense>

      {/* Statistiques sous la liste : la liste reste visible sans défiler. */}
      <DashboardCharts messages={realMessages} recipients={recipients} />
    </div>
  )
}
