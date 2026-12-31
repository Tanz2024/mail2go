import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { brandVariables, organization, terms } from "@/lib/organization";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  await connection();
  const org = organization();
  return {
    name: terms("Mail2Go — Campus Parcel Management"),
    short_name: org.appName,
    description: terms("Campus parcel tracking and collection."),
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: brandVariables(org)["--brand"] ?? "#0756B5",
    icons: [
      { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/maskable-icon-512x512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
