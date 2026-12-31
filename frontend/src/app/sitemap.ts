import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { organization } from "@/lib/organization";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const base = organization().webUrl;

  return [
    { url: base, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/how-it-works`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/about`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/faq`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/contact`, changeFrequency: "monthly", priority: 0.5 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/terms`, changeFrequency: "yearly", priority: 0.3 },
  ];
}
