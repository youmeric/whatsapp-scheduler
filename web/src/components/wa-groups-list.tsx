"use client"

import { useTransition } from "react"
import { Loader2, RefreshCw, Users } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { refreshWaGroupsAction } from "@/app/(app)/whatsapp/actions"

export function WaGroupsList({
  groups,
}: {
  groups: { id: string; name: string; participants: number | null }[]
}) {
  const [pending, start] = useTransition()
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Users className="size-4" /> Groupes WhatsApp ({groups.length})
          </CardTitle>
          <CardDescription>
            Ils apparaissent dans le choix des destinataires (préfixés 👥) et
            sont utilisables dans l&apos;import et depuis Claude.
          </CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await refreshWaGroupsAction()
              if (r.error) toast.error(r.error)
              else toast.success(`${r.count} groupe(s)`)
            })
          }
        >
          {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          Actualiser
        </Button>
      </CardHeader>
      <CardContent>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Aucun groupe (bot déconnecté, ou le compte n&apos;est dans aucun groupe).
          </p>
        ) : (
          <ul className="divide-y text-sm">
            {groups.map((g) => (
              <li key={g.id} className="flex items-center justify-between py-2">
                <span>{g.name}</span>
                <span className="text-xs text-muted-foreground">
                  {g.participants != null ? `${g.participants} membres` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
