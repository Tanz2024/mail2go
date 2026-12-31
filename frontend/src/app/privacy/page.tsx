import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { InfoPage } from "@/components/landing/info-page";

export const metadata: Metadata = { title: terms("Privacy notice | Mail2Go"), description: terms("How Mail2Go handles account, parcel and collection information."), alternates: { canonical: "/privacy" } };

export default function PrivacyPage() { return <InfoPage eyebrow="Privacy notice" title="Your parcel information should be handled carefully." intro="This notice explains how Mail2Go handles parcel information." sections={[
  { heading: "Information we handle", body: "Mail2Go handles account identifiers, student or staff contact details, parcel tracking information, storage records, notifications and handover audit events to operate the campus parcel service." },
  { heading: "Purpose and access", body: "Data should be used only to operate parcel registration, readiness notifications, collection and support. Access should be limited by role and centre scope." },
  { heading: "Your privacy choices", body: "Access is limited by role and collection-centre scope. For questions about access, retention or deletion, contact the Mail2Go service administrator through your institution." },
]}/>; }
