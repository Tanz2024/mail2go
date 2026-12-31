import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { InfoPage } from "@/components/landing/info-page";

export const metadata: Metadata = { title: terms("Contact Mail2Go"), description: terms("Find the right support path for a Mail2Go parcel question."), alternates: { canonical: "/contact" } };

export default function ContactPage() { return <InfoPage eyebrow="Contact" title="We can help you find the right next step." intro="For a parcel-specific question, contact the parcel centre that registered or is expected to receive your package." sections={[
  { heading: "Students", body: "Keep your tracking number ready and contact the campus parcel centre if a parcel is missing, not ready or cannot be collected." },
  { heading: "Staff", body: "Use your approved staff workflow and internal support process for account, storage or handover issues. Do not include passwords or QR tokens in support messages." },
  { heading: "Service information", body: "Mail2Go does not publish a personal support address or promise a response time here. The centre operating the service should provide its own verified contact route." },
]}/>; }
