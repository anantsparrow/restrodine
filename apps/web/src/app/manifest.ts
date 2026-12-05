import type { MetadataRoute } from "next";

/** Lets staff install Restrodine on a counter PC, tablet or phone like an app, opening straight to their work. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Restrodine",
    short_name: "Restrodine",
    description: "POS, kitchen screen and restaurant management.",
    id: "/app",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0e7470",
    icons: [
      { src: "/app-icon/192", sizes: "192x192", type: "image/png" },
      { src: "/app-icon/512", sizes: "512x512", type: "image/png" },
      { src: "/app-icon/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "POS", url: "/app/pos" },
      { name: "Captain", url: "/captain" },
      { name: "Kitchen", url: "/app/kitchen" },
      { name: "Orders", url: "/app/orders" },
    ],
  };
}
