import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ImportMessagesForm } from "@/components/import-messages-form"

export default function ImportMessagesPage() {
  return (
    <div className="flex flex-col gap-6 max-w-5xl">
      <div className="flex flex-col gap-2">
        <Button
          nativeButton={false}
          render={<Link href="/messages" />}
          variant="ghost"
          size="sm"
          className="self-start -ml-2"
        >
          <ArrowLeft />
          Retour aux messages
        </Button>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Import en masse
          </h1>
          <p className="text-sm text-muted-foreground">
            Colle un tableau (depuis Claude, Excel ou Google Sheets) ou charge
            un fichier CSV. Rien n&apos;est créé avant ta validation.
          </p>
        </div>
      </div>
      <ImportMessagesForm />
    </div>
  )
}
