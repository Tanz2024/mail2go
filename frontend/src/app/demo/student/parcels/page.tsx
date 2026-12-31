import { redirect } from "next/navigation";

export default async function ParcelsPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const { filter } = await searchParams;
  redirect(filter ? `/student?section=parcels&filter=${encodeURIComponent(filter)}` : "/student?section=parcels");
}
