import { redirect } from "next/navigation";

export default async function PickupPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/student?parcel=${encodeURIComponent(id)}&qr=1`);
}
