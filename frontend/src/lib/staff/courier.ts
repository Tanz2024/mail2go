import type { Courier } from "@/lib/types";

/**
 * Best-effort courier guess from common Malaysian tracking-number shapes.
 * Only a suggestion: the officer can always change it, and unknown shapes
 * return null (the field keeps its previous value).
 */
const RULES: [RegExp, Courier][] = [
  [/^SPX/, "Shopee Express"],
  [/^(NV|NLMY)/, "Ninja Van"],
  [/^LEX/, "Lazada Express"],
  [/^JT/, "J&T Express"],
  [/^CTY/, "City-Link"],
  [/^[A-Z]{2}\d{9}MY$/, "Pos Laju"],
];

export function guessCourier(tracking: string): Courier | null {
  const t = tracking.replace(/[\s-]+/g, "").toUpperCase();
  return RULES.find(([re]) => re.test(t))?.[1] ?? null;
}
