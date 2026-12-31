import { connection } from "next/server";
import { organization } from "@/lib/organization";

/**
 * Web app manifest for the staff area only, so "Add to Home Screen" opens
 * straight into /staff. There is deliberately no service worker: nothing
 * (tokens, pickup codes, student data) is cached for offline use, and every
 * action still needs a live server response.
 */
export async function GET() {
  await connection();
  const name = `${organization().appName} Staff`;
  return Response.json(
    {
      name,
      short_name: name,
      description: "Register parcels, assign shelves and hand over collections at the parcel counter.",
      id: "/staff",
      start_url: "/staff",
      scope: "/staff",
      display: "standalone",
      orientation: "portrait",
      background_color: "#ffffff",
      theme_color: "#ffffff",
      icons: [
        { src: "/staff-icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "/staff-icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "/staff-icon/512?maskable=1", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    },
    { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" } },
  );
}
