/** Conservative, local-only parsing for OCR output. OCR is never evidence. */
export type LabelFields = { name?: string; phone?: string; address?: string; studentId?: string; email?: string; reference?: string; tracking?: string; courier?: string; marketplace?: string; orderNumber?: string; residence?: string; ocrConfidence?: number };
const COURIERS = ["Pos Laju", "J&T Express", "SPX Express", "Ninja Van", "DHL Express", "DHL", "FedEx", "UPS", "USPS", "Royal Mail", "DPD", "Amazon", "Shopee Xpress", "Shopee Express", "GDEX", "City-Link", "Lazada Logistics", "TikTok Shop"];
const MARKETPLACES = ["Shopee", "Lazada", "TikTok Shop", "Temu", "AliExpress"];
const clean = (value: string) => value.replace(/\s+/g, " ").replace(/[|]+/g, " ").trim();
export function parseParcelLabel(text: string): LabelFields {
  const lines = text.split(/\r?\n/).map(clean).filter(Boolean), joined = lines.join(" ");
  const email = joined.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase();
  const phone = (joined.match(/(?:\+?6?0?1\d[\s-]?\d{3,4}[\s-]?\d{3,4})\b/) ?? joined.match(/\+\d{1,3}(?:[\s-]?\d{2,4}){2,4}\b/))?.[0].replace(/[\s-]/g, "");
  const reference = joined.match(/\bM2G[-\s]?[A-Z0-9]{6,}\b/i)?.[0]?.replace(/\s+/g, "-").toUpperCase();
  const orderNumber = joined.match(/\b(?:order(?:\s*no\.?)?|order\s*id|pesanan)\s*[:#-]?\s*([A-Z0-9-]{5,})\b/i)?.[1];
  const studentId = lines.filter((line) => !/\b(awb|tracking|waybill|consignment|order)\b/i.test(line)).map((line) => line.match(/\b\d{8,11}\b/)?.[0]).find(Boolean);
  const courier = COURIERS.find((name) => new RegExp(`\\b${name.replace(/[ -]/g, "[ -]?")}\\b`, "i").test(joined));
  const marketplace = MARKETPLACES.find((name) => new RegExp(name.replace(" ", "\\s*"), "i").test(joined));
  const tracking = lines.map((line) => line.replace(/[^A-Z0-9]/gi, "")).find((line) => line.length >= 10 && line.length <= 30 && /\d/.test(line) && (!studentId || line !== studentId));
  const markerIndex = lines.findIndex((line) => /^(to|recipient|ship to|deliver to|penerima)\b/i.test(line));
  const senderIndex = lines.findIndex((line) => /^(from|sender|ship from|return address|pengirim)\b/i.test(line));
  const nameLine = lines.find((line, index) => (markerIndex < 0 || index > markerIndex) && (senderIndex < 0 || index < senderIndex) && line.length >= 5 && line.length <= 80 && /[a-z]/i.test(line) && !/@/.test(line) && !/\b(M2G|tracking|awb|waybill|order|courier|address|phone|tel|pos laju|j&t|spx|ninja|dhl|fedex|ups|shopee|lazada|tiktok)\b/i.test(line) && line.split(" ").length >= 2);
  const residence = lines.find((line) => /\b(room|bilik|residence|kolej|hostel|blok|block|level|aras)\b/i.test(line));
  const addressLines = markerIndex >= 0 ? lines.slice(markerIndex + 1, senderIndex >= 0 ? senderIndex : lines.length).filter((line) => line !== nameLine && !/@/.test(line) && !/\b(?:phone|tel|order|tracking|awb)\b/i.test(line)).slice(0, 3) : [];
  const address = addressLines.length ? addressLines.join(", ") : undefined;
  return { ...(nameLine ? { name: nameLine } : {}), ...(phone ? { phone } : {}), ...(address ? { address } : {}), ...(studentId ? { studentId } : {}), ...(email ? { email } : {}), ...(reference ? { reference } : {}), ...(tracking ? { tracking } : {}), ...(courier ? { courier } : {}), ...(marketplace ? { marketplace } : {}), ...(orderNumber ? { orderNumber } : {}), ...(residence ? { residence } : {}) };
}
