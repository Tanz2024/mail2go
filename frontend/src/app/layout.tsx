import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { brandVariables, organization, terms } from "@/lib/organization";
import "./globals.css";

/** Built per request: names, colours and addresses come from the server's settings, not from the build. */
export function generateMetadata(): Metadata {
  const org = organization();
  const title = terms("Mail2Go — Campus Parcel Tracking & Collection");
  const description = terms("Track campus parcels, check collection readiness and collect packages securely with Mail2Go.");
  // The shared preview picture carries the Mail2Go name, so a renamed installation goes without it.
  const images = org.appName === "Mail2Go" ? [{ url: "/opengraph-image.png", width: 1200, height: 630, alt: "Mail2Go parcel tracking and collection" }] : [];
  return {
    metadataBase: new URL(org.webUrl),
    title: { default: title, template: `%s | ${org.appName}` },
    description,
    applicationName: org.appName,
    referrer: "strict-origin-when-cross-origin",
    openGraph: { type: "website", url: "/", siteName: org.appName, title, description, images },
    twitter: { card: images.length ? "summary_large_image" : "summary", title, description, images },
    robots: { index: true, follow: true },
    icons: {
      icon: [
        { url: "/favicon.ico" },
        { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
        { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      ],
      apple: "/apple-touch-icon.png",
    },
  };
}

export function generateViewport(): Viewport {
  return { themeColor: brandVariables(organization())["--brand"] ?? "#0756b5", width: "device-width", initialScale: 1, colorScheme: "light" };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Pages render per request so each gets its own script nonce (see proxy.ts) and the current settings.
  await connection();
  const org = organization();
  const site = { name: org.appName, url: org.webUrl };
  const structured = JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", ...site, name: org.name || org.appName, logo: `${org.webUrl}${org.logoUrl || "/icon.svg"}` },
      { "@type": "WebSite", ...site, description: terms("Campus parcel tracking and collection.") },
    ],
  }).replace(/</g, "\\u003c");
  return (
    <html lang={org.defaultLanguage} data-org={JSON.stringify(org)} style={brandVariables(org) as React.CSSProperties} className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <body className="min-h-dvh font-sans"><a className="skip-link" href="#main-content">Skip to content</a>{children}<script id="mail2go-structured-data" type="application/ld+json" dangerouslySetInnerHTML={{ __html: structured }} /></body>
    </html>
  );
}
