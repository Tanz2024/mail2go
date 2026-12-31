"use client";

import Link from "next/link";
import { organization, terms } from "@/lib/organization";
import { PublicShell } from "./public-shell";

type InfoCopy = { eyebrow: string; title: string; intro: string; sections: { heading: string; body: string }[] };

const ms: Record<string, string> = {
  "About Mail2Go": "Tentang Mail2Go", "A clearer way to manage campus parcels.": "Cara yang lebih jelas untuk mengurus bungkusan kampus.", "Mail2Go helps university parcel centres keep students informed from registration through collection.": "Mail2Go membantu pusat bungkusan universiti memaklumkan pelajar dari pendaftaran hingga pengambilan.",
  "FAQ": "Soalan Lazim", "Questions about parcel collection?": "Ada soalan tentang pengambilan bungkusan?", "These general answers explain the Mail2Go workflow. Your parcel centre can confirm local opening hours and procedures.": "Jawapan umum ini menerangkan aliran kerja Mail2Go. Pusat bungkusan anda boleh mengesahkan waktu operasi dan prosedur setempat.",
  "Privacy notice": "Notis privasi", "Your parcel information should be handled carefully.": "Maklumat bungkusan anda perlu dikendalikan dengan teliti.", "This notice explains how Mail2Go handles parcel information.": "Notis ini menerangkan cara Mail2Go mengendalikan maklumat bungkusan.", "Information we handle": "Maklumat yang kami kendalikan", "Your privacy choices": "Pilihan privasi anda",
  "Terms of use": "Terma penggunaan", "Use Mail2Go responsibly.": "Gunakan Mail2Go dengan bertanggungjawab.", "The service owner and institution must approve final terms before a live beta.": "Pemilik perkhidmatan dan institusi mesti meluluskan terma akhir sebelum beta langsung.",
  "Contact": "Hubungi kami", "We can help you find the right next step.": "Kami boleh membantu anda menentukan langkah seterusnya.", "For a parcel-specific question, contact the parcel centre that registered or is expected to receive your package.": "Untuk soalan tentang bungkusan tertentu, hubungi pusat bungkusan yang mendaftarkan atau dijangka menerima bungkusan anda.",
  "Built around readiness": "Berpandukan status sedia diambil", "Designed for students and staff": "Direka untuk pelajar dan kakitangan", "A neutral campus service": "Perkhidmatan kampus yang neutral", "When is a parcel ready?": "Bilakah bungkusan sedia diambil?", "What should I bring?": "Apakah yang perlu dibawa?", "What if tracking cannot find my parcel?": "Bagaimana jika nombor penjejakan tidak dijumpai?", "Can someone collect for me?": "Bolehkah orang lain mengambilnya bagi pihak saya?", "What the service may process": "Perkara yang mungkin diproses", "Purpose and access": "Tujuan dan akses", "Owner review required": "Semakan pemilik diperlukan", "Account security": "Keselamatan akaun", "Parcel collection": "Pengambilan bungkusan", "Students": "Pelajar", "Staff": "Kakitangan", "Service information": "Maklumat perkhidmatan"
};

const msBody: Record<string, string> = {
  "Built around readiness": "Penghantaran kurier tidak semestinya bermakna bungkusan sedia diambil. Mail2Go membantu kakitangan mendaftar, memadankan, menyimpan dan mengesahkan bungkusan sebelum pelajar datang.",
  "Designed for students and staff": "Pelajar boleh menyemak status dan melihat butiran pengambilan melalui akaun yang disahkan. Kakitangan mengawal semakan identiti, penyimpanan dan serahan.",
  "A neutral campus service": "Mail2Go ialah produk pengurusan bungkusan. Laman ini tidak mendakwa kelulusan atau sokongan institusi tanpa pengesahan rasmi.",
  "When is a parcel ready?": "Bungkusan sedia selepas didaftarkan, dipadankan dengan penerima, disimpan dan disahkan secara fizikal. Tunggu pemberitahuan sedia sebelum datang.",
  "What should I bring?": "Bawa pengenalan pelajar dan kod QR pengambilan dalam akaun Mail2Go yang disahkan, jika telah dikeluarkan.",
  "What if tracking cannot find my parcel?": "Pusat bungkusan mungkin belum mendaftarkannya. Semak nombor dan hubungi kakitangan jika masalah berterusan.",
  "Can someone collect for me?": "Pengambilan wakil bergantung pada prosedur pusat yang diluluskan. Hubungi kakitangan dahulu dan jangan kongsi log masuk atau kod QR.",
  "What the service may process": "Mail2Go mungkin memproses pengenal akaun, maklumat hubungan, penjejakan bungkusan, rekod simpanan, pemberitahuan dan audit serahan.", "Information we handle": "Mail2Go mengendalikan pengenal akaun, maklumat hubungan, penjejakan bungkusan, rekod simpanan, pemberitahuan dan audit serahan untuk mengurus perkhidmatan bungkusan kampus.",
  "Purpose and access": "Data hendaklah digunakan untuk operasi bungkusan, pemberitahuan, pengambilan dan sokongan. Akses dihadkan mengikut peranan dan pusat.",
  "Owner review required": "Pemilik perkhidmatan mesti meluluskan asas undang-undang, tempoh penyimpanan, permintaan data, pemproses, hubungan insiden dan pemadaman sebelum data sebenar digunakan.", "Your privacy choices": "Akses dihadkan mengikut peranan dan pusat kutipan. Untuk soalan tentang akses, penyimpanan atau pemadaman, hubungi pentadbir perkhidmatan Mail2Go melalui institusi anda.",
  "Account security": "Gunakan akaun sendiri, simpan kelayakan dengan selamat dan laporkan pencerobohan. Jangan kongsi kod QR.",
  "Parcel collection": "Pengambilan tertakluk pada semakan identiti, waktu operasi dan prosedur pusat. Status penjejakan bukan bukti pemilikan.",
  "Students": "Sediakan nombor penjejakan dan hubungi pusat kampus jika bungkusan hilang, belum sedia atau tidak dapat diambil.", "Staff": "Gunakan aliran kerja dan proses sokongan yang diluluskan. Jangan sertakan kata laluan atau token QR dalam mesej.", "Service information": "Pusat yang mengendalikan perkhidmatan hendaklah menyediakan saluran hubungan yang disahkan."
};

export function InfoPage({ eyebrow, title, intro, sections }: InfoCopy) {
  return <PublicShell>{(bm) => { const translate = (value: string) => terms(bm ? (ms[value] ?? value) : value); const email = organization().supportEmail; return <article className="um-container max-w-4xl py-14 sm:py-20">
    <p className="um-eyebrow">{translate(eyebrow)}</p>
    <h1 className="um-display mt-3 max-w-3xl">{translate(title)}</h1>
    <p className="um-lead mt-5 max-w-2xl">{translate(intro)}</p>
    <div className="mt-12 space-y-9">
      {sections.map((section) => <section key={section.heading} aria-labelledby={translate(section.heading).replaceAll(" ", "-").toLowerCase()}>
        <h2 id={translate(section.heading).replaceAll(" ", "-").toLowerCase()} className="um-h2">{translate(section.heading)}</h2>
        <p className="mt-3 max-w-3xl text-[15px] leading-7 text-[#514A59]">{terms(bm ? (msBody[section.heading] ?? section.body) : section.body)}</p>
      </section>)}
    </div>
    <p className="mt-12 text-sm text-[#6F6878]">{bm ? "Perlukan bantuan?" : "Need help?"} <Link href="/contact" className="font-medium text-brand underline">{bm ? "Hubungi pusat bungkusan" : "Contact the parcel centre"}</Link>{email && <> · <a href={`mailto:${email}`} className="font-medium text-brand underline">{email}</a></>}.</p>
  </article>; }}</PublicShell>;
}
