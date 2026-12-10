// Exécuté une fois au démarrage du serveur Next.js.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startBackupScheduler } = await import("./lib/backup")
    startBackupScheduler()
    const { startScheduler } = await import("./lib/scheduler")
    startScheduler()
  }
}
