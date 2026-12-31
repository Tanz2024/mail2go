export async function request<T>(path: string): Promise<T> {
  const response = await fetch(`/api${path}`, { credentials: "include", headers: { "x-unimail-client": "web" } });
  const body = await response.json().catch(() => null) as T | { error?: { message?: string } } | null;
  if (!response.ok) throw new Error((body as { error?: { message?: string } } | null)?.error?.message ?? `Queue request failed (${response.status}).`);
  return body as T;
}
