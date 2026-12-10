import type { MetadataRoute } from "next"

// Application installable (« Ajouter à l'écran d'accueil ») sur téléphone et ordinateur.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "WhatsApp Scheduler",
    short_name: "Messages",
    description: "Programmez vos messages WhatsApp",
    start_url: "/messages",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#16a34a",
    lang: "fr",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      { name: "Nouveau message", url: "/messages/new" },
      { name: "Import en masse", url: "/messages/import" },
    ],
  }
}
