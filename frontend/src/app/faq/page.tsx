import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { InfoPage } from "@/components/landing/info-page";

export const metadata: Metadata = { title: "Frequently asked questions", description: terms("Answers about Mail2Go parcel tracking, readiness and collection."), alternates: { canonical: "/faq" } };

export default function FaqPage() { return <InfoPage eyebrow="FAQ" title="Questions about parcel collection?" intro="These general answers explain the Mail2Go workflow. Your parcel centre can confirm local opening hours and procedures." sections={[
  { heading: "When is a parcel ready?", body: "Only after staff have registered it, matched the recipient, assigned storage and completed the required physical checks. Wait for the ready notification before visiting." },
  { heading: "What should I bring?", body: "Bring your student identification and the pickup QR code shown in your authenticated Mail2Go account, when one has been issued." },
  { heading: "What if tracking cannot find my parcel?", body: "The parcel centre may not have registered it yet. Check the number carefully and contact centre staff if the issue continues." },
  { heading: "Can someone collect for me?", body: "Proxy collection depends on the centre's approved procedure. Contact staff before sending another person; do not share your login or QR credentials." },
]}/>; }
