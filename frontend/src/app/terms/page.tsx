import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { InfoPage } from "@/components/landing/info-page";

export const metadata: Metadata = { title: "Terms of use", description: terms("Terms of use for Mail2Go."), alternates: { canonical: "/terms" } };

export default function TermsPage() { return <InfoPage eyebrow="Terms of use" title="Use Mail2Go responsibly." intro="The service owner and institution must approve final terms before a live beta." sections={[
  { heading: "Account security", body: "Use your own Mail2Go account, keep credentials private and report suspected compromise through the approved support route. Never share a pickup QR code." },
  { heading: "Parcel collection", body: "Collection remains subject to staff identity checks, centre opening hours and the centre's approved operating procedure. A tracking status is not proof of ownership." },
  { heading: "Owner review required", body: "Final terms should define service ownership, acceptable use, availability, liability, dispute handling, accessibility and governing requirements before launch." },
]}/>; }
