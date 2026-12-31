import { organization } from "@/lib/organization";

/**
 * The product name or the organisation's own logo. Size and weight come from the caller, so it fits the
 * header, the sign-in screens and the footer alike.
 */
export function BrandMark({ inverted = false }: { inverted?: boolean }) {
  const org = organization();
  if (org.logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- operator-supplied file of unknown size, served as is
    return <img src={org.logoUrl} alt={org.appName} className="inline-block h-[1.6em] w-auto max-w-[12rem] object-contain align-middle" />;
  }
  if (org.appName !== "Mail2Go") return <>{org.appName}</>;
  return <>Mail<span className="text-accent">2</span><span className={inverted ? undefined : "text-brand-2"}>Go</span></>;
}
