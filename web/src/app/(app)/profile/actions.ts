"use server"

import { getSession } from "@/lib/auth"
import { logAudit } from "@/lib/audit"
import {
  deletePushSubscription,
  savePushSubscription,
  setUserPhone,
  updateOwnPassword,
} from "@/lib/db"
import { normalizePhone } from "@/lib/phone"
import { getVapidPublicKey, sendPush } from "@/lib/push"

export type ChangePasswordState = {
  ok?: boolean
  error?: string
} | null

export async function changePasswordAction(
  _prev: ChangePasswordState,
  formData: FormData
): Promise<ChangePasswordState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }

  const current = String(formData.get("current_password") ?? "")
  const next = String(formData.get("new_password") ?? "")
  const confirm = String(formData.get("confirm_password") ?? "")

  if (!current || !next || !confirm) {
    return { error: "Tous les champs sont requis." }
  }
  if (next !== confirm) {
    return { error: "Les deux nouveaux mots de passe ne correspondent pas." }
  }
  if (next === current) {
    return { error: "Le nouveau mot de passe doit différer de l'actuel." }
  }
  if (next.length < 4) {
    return { error: "Mot de passe trop court (min 4 caractères)." }
  }

  const result = updateOwnPassword(session.id, current, next)
  if (!result.ok) return { error: result.error }

  logAudit({
    username: session.username,
    action: "change_password",
    target: String(session.id),
  })
  return { ok: true }
}

// ---------- Numéro WhatsApp perso (pour « M'envoyer un test ») ----------

export type PhoneState = { ok?: boolean; error?: string } | null

export async function setPhoneAction(
  _prev: PhoneState,
  formData: FormData
): Promise<PhoneState> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }
  const raw = String(formData.get("phone") ?? "").trim()
  if (!raw) {
    setUserPhone(session.username, null)
    return { ok: true }
  }
  const digits = normalizePhone(raw)
  if (!digits) return { error: "Numéro invalide." }
  setUserPhone(session.username, digits)
  return { ok: true }
}

// ---------- Notifications push ----------

export async function getVapidKeyAction(): Promise<string> {
  const session = await getSession()
  if (!session) return ""
  return getVapidPublicKey()
}

export async function subscribePushAction(
  subscriptionJson: string
): Promise<{ ok?: boolean; error?: string }> {
  const session = await getSession()
  if (!session) return { error: "Session expirée." }
  try {
    const sub = JSON.parse(subscriptionJson) as { endpoint?: unknown }
    if (typeof sub.endpoint !== "string" || !sub.endpoint.startsWith("https://")) {
      return { error: "Abonnement invalide." }
    }
    savePushSubscription(session.username, sub.endpoint, subscriptionJson)
    return { ok: true }
  } catch {
    return { error: "Abonnement invalide." }
  }
}

export async function unsubscribePushAction(endpoint: string): Promise<void> {
  const session = await getSession()
  if (!session) return
  deletePushSubscription(endpoint)
}

export async function testPushAction(): Promise<{ sent: number }> {
  const session = await getSession()
  if (!session) return { sent: 0 }
  const sent = await sendPush(
    {
      title: "🔔 Notifications actives",
      body: "Tu seras prévenu si le bot WhatsApp se déconnecte.",
      url: "/messages",
    },
    { username: session.username }
  )
  return { sent }
}
