import { ImageResponse } from "next/og";
import { brandVariables, organization } from "@/lib/organization";

const SIZES = new Set([180, 192, 512]);

/** First letter of the product name on the brand colour; maskable variant keeps it in the safe zone. */
export async function GET(req: Request, { params }: { params: Promise<{ size: string }> }) {
  const size = Number((await params).size);
  if (!SIZES.has(size)) return new Response("Not found", { status: 404 });
  const org = organization();
  const maskable = new URL(req.url).searchParams.has("maskable");
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: brandVariables(org)["--brand"] ?? "#3b2a4a", color: "#ffffff", fontSize: size * (maskable ? 0.42 : 0.56), fontWeight: 700, letterSpacing: -size * 0.02 }}>
        {org.appName[0].toUpperCase()}
      </div>
    ),
    { width: size, height: size },
  );
}
