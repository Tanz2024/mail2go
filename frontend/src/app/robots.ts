import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { organization } from "@/lib/organization";

export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/student/", "/staff/", "/demo/", "/login", "/register", "/activate", "/reset-password"] }],
    sitemap: `${organization().webUrl}/sitemap.xml`,
  };
}
