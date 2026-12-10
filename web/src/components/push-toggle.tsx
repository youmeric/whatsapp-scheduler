"use client"

import { useEffect, useState, useTransition } from "react"
import { Bell, BellOff, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  getVapidKeyAction,
  subscribePushAction,
  testPushAction,
  unsubscribePushAction,
} from "@/app/(app)/profile/actions"

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/")
  const raw = window.atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i)
  return out
}

/** Active / coupe les notifications push sur CET appareil. */
export function PushToggle() {
  const [supported, setSupported] = useState<boolean | null>(null)
  const [sub, setSub] = useState<PushSubscription | null>(null)
  const [pending, start] = useTransition()

  useEffect(() => {
    const ok = "serviceWorker" in navigator && "PushManager" in window
    const p = ok
      ? navigator.serviceWorker
          .register("/sw.js", { scope: "/", updateViaCache: "none" })
          .then((reg) => reg.pushManager.getSubscription())
          .then((s) => {
            setSub(s)
            setSupported(true)
          })
      : Promise.reject(new Error("unsupported"))
    p.catch(() => setSupported(false))
  }, [])

  function enable() {
    start(async () => {
      try {
        const perm = await Notification.requestPermission()
        if (perm !== "granted") {
          toast.error("Notifications refusées par le navigateur.")
          return
        }
        const key = await getVapidKeyAction()
        const reg = await navigator.serviceWorker.ready
        const s = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(key),
        })
        const r = await subscribePushAction(JSON.stringify(s))
        if (r.error) {
          toast.error(r.error)
          return
        }
        setSub(s)
        await testPushAction()
        toast.success("Notifications activées sur cet appareil")
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Échec de l'activation")
      }
    })
  }

  function disable() {
    start(async () => {
      if (sub) {
        await unsubscribePushAction(sub.endpoint)
        await sub.unsubscribe().catch(() => {})
      }
      setSub(null)
      toast.success("Notifications coupées sur cet appareil")
    })
  }

  if (supported === null) return null
  if (!supported) {
    return (
      <p className="text-sm text-muted-foreground">
        Ce navigateur ne gère pas les notifications. Sur iPhone : ajoute d&apos;abord
        le site à l&apos;écran d&apos;accueil (Partager → Sur l&apos;écran d&apos;accueil),
        puis ouvre-le depuis l&apos;icône.
      </p>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {sub ? (
        <>
          <Button variant="outline" onClick={disable} disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <BellOff />}
            Couper sur cet appareil
          </Button>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await testPushAction()
                toast.success(`${r.sent} notification(s) envoyée(s)`)
              })
            }
          >
            Tester
          </Button>
        </>
      ) : (
        <Button onClick={enable} disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : <Bell />}
          Activer sur cet appareil
        </Button>
      )}
    </div>
  )
}
