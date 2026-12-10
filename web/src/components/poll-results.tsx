"use client"

import { BarChart3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { digitsOnly } from "@/lib/phone"

export type PollVoteView = { voter: string; options: string[] }

/**
 * Résultats d'un sondage envoyé : nombre de voix par choix + qui a voté quoi.
 * Les votes arrivent du bot (onPollResponse) via /api/poll-vote.
 */
export function PollResultsButton({
  options,
  votes,
  nameByDigits,
}: {
  options: string[]
  votes: PollVoteView[]
  nameByDigits: Map<string, string>
}) {
  const counts = new Map<string, string[]>()
  for (const o of options) counts.set(o, [])
  for (const v of votes) {
    const who = nameByDigits.get(digitsOnly(v.voter)) ?? digitsOnly(v.voter)
    for (const o of v.options) {
      if (!counts.has(o)) counts.set(o, [])
      counts.get(o)!.push(who)
    }
  }
  const max = Math.max(1, ...[...counts.values()].map((l) => l.length))

  return (
    <Popover>
      <PopoverTrigger
        render={(props) => (
          <Button
            {...props}
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-xs"
            onClick={(e) => {
              e.stopPropagation()
              props.onClick?.(e)
            }}
            title="Résultats du sondage"
          >
            <BarChart3 className="size-3.5" />
            {votes.length} vote{votes.length > 1 ? "s" : ""}
          </Button>
        )}
      />
      <PopoverContent className="w-72" align="start">
        <div className="flex flex-col gap-3 text-sm">
          <p className="font-medium">
            {votes.length} votant{votes.length > 1 ? "s" : ""}
          </p>
          {[...counts.entries()].map(([opt, who]) => (
            <div key={opt} className="flex flex-col gap-1">
              <div className="flex justify-between gap-2">
                <span>{opt}</span>
                <span className="tabular-nums text-muted-foreground">{who.length}</span>
              </div>
              <div className="h-1.5 rounded bg-muted">
                <div
                  className="h-1.5 rounded bg-primary"
                  style={{ width: `${(who.length / max) * 100}%` }}
                />
              </div>
              {who.length > 0 && (
                <p className="text-xs text-muted-foreground">{who.join(", ")}</p>
              )}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
