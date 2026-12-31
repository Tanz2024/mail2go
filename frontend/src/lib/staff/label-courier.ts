import { COURIERS, type Courier } from "@/lib/types";

/** The courier printed on a label, as one of the choices the parcel form and the API accept. */
export function labelCourier(printed: string): Courier {
  if (/spx|shopee/i.test(printed)) return "Shopee Express";
  if (/dhl\s*express/i.test(printed)) return "DHL Express";
  if (/amazon/i.test(printed)) return "Amazon Logistics";
  if (/dhl/i.test(printed)) return "DHL eCommerce";
  if (/lazada/i.test(printed)) return "Lazada Express";
  return COURIERS.find((c) => c.toLowerCase() === printed.toLowerCase()) ?? "Other";
}
