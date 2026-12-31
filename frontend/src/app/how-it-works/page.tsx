import { terms } from "@/lib/organization";
import type { Metadata } from "next";
import { HowItWorksContent } from "@/components/landing/how-it-works-content";

export const metadata: Metadata = {
  title: terms("How campus parcel collection works"),
  description: terms("See how Mail2Go helps students track parcel readiness and collect packages securely."),
  alternates: { canonical: "/how-it-works" },
  openGraph: { title: terms("How campus parcel collection works | Mail2Go"), url: "/how-it-works", type: "article" },
};

export default function HowItWorks() {
  return <HowItWorksContent />;
}
