import { terms } from "@/lib/organization";
import Link from "next/link";
import { ArrowLeftIcon, HouseIcon, PackageIcon } from "@phosphor-icons/react/dist/ssr";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center bg-[#F7F9FC] px-5 py-12 text-[#241F2A]">
      <section className="w-full max-w-[440px] rounded-[28px] border border-[#E6EAF1] bg-white p-7 text-center shadow-[0_18px_50px_rgba(26,55,95,0.08)] sm:p-10">
        <div className="mx-auto grid size-16 place-items-center rounded-2xl bg-[#EDF4FF] text-brand">
          <PackageIcon size={30} weight="duotone" aria-hidden="true" />
        </div>
        <p className="mt-6 text-sm font-semibold uppercase tracking-[0.16em] text-brand">Error 404</p>
        <h1 className="mt-2 text-[28px] font-semibold tracking-[-0.04em]">Page not found</h1>
        <p className="mt-3 text-[15px] leading-6 text-[#6F6875]">{terms("We couldn’t find that Mail2Go page. Check the address or return to a safe starting point.")}</p>
        <div className="mt-7 grid gap-2.5 sm:grid-cols-2">
          <Link href="/" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white transition hover:bg-brand-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
            <HouseIcon size={18} aria-hidden="true" /> Home
          </Link>
          <Link href="/student/login" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#D8E1EE] px-4 text-sm font-semibold text-brand transition hover:bg-[#F3F7FD] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">{terms("Student sign in")}</Link>
        </div>
        <Link href="/" className="mt-5 inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-[#6F6875] hover:text-brand">
          <ArrowLeftIcon size={16} aria-hidden="true" />{terms(" Back to Mail2Go")}</Link>
      </section>
    </main>
  );
}
