import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { InfoPage } from "@/components/landing/info-page";

export const metadata: Metadata = { title: terms("About Mail2Go"), description: terms("Learn what Mail2Go does for campus parcel tracking and collection."), alternates: { canonical: "/about" } };

export default function AboutPage() { return <InfoPage eyebrow="About Mail2Go" title="A clearer way to manage campus parcels." intro="Mail2Go helps university parcel centres keep students informed from registration through collection." sections={[
  { heading: "Built around readiness", body: "A courier delivery is not automatically a collection-ready parcel. Mail2Go gives staff a structured workflow to register, match, store and confirm parcels before students make a trip." },
  { heading: "Designed for students and staff", body: "Students can check a public tracking status and use an authenticated account to view eligible pickup details. Staff keep control of identity checks, storage and handover." },
  { heading: "A neutral campus service", body: "Mail2Go is presented as a parcel-management product. This site does not claim institutional approval, endorsement or partnership unless an organisation formally confirms it." },
]}/>; }
