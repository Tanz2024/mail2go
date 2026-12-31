import { redirect } from "next/navigation";

export default async function StudentParcelDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/student?parcel=${encodeURIComponent(id)}&section=parcels`);
}
