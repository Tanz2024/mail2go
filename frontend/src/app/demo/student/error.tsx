"use client";

import { RouteError } from "@/components/route-error";

export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="min-h-dvh bg-white px-5">
      <RouteError error={error} retry={retry} homeHref="/demo/student" labels={{ title: "This page couldn't load · Halaman tidak dapat dimuatkan", body: "Your parcels are safe and nothing was changed. Please try again. · Bungkusan anda selamat dan tiada apa-apa diubah. Sila cuba lagi.", retry: "Try again · Cuba lagi", home: "Your parcels · Bungkusan anda", reference: "Reference" }} />
    </main>
  );
}
