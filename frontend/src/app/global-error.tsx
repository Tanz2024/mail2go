"use client";

import { terms } from "@/lib/organization";
// Renders its own document (global styles aren't loaded here), so styles are inline.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif", background: "#fff", color: "#3f3746" }}>
        <main role="alert" style={{ maxWidth: 420, margin: "0 auto", padding: "64px 20px", textAlign: "center" }}>
          <title>{terms("Mail2Go")}</title>
          <h1 style={{ fontSize: 22, margin: 0 }}>{terms("Mail2Go couldn't load")}</h1>
          <p style={{ fontSize: 15, lineHeight: 1.5, color: "#6a6371" }}>Nothing was changed. Please try again. · Tiada apa-apa diubah. Sila cuba lagi.</p>
          <button type="button" onClick={() => retry()} style={{ minHeight: 48, padding: "0 20px", border: 0, borderRadius: 12, background: "#06458F", color: "#fff", fontSize: 15, fontWeight: 600 }}>Try again · Cuba lagi</button>
        </main>
      </body>
    </html>
  );
}
