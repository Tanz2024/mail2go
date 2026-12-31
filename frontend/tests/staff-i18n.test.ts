// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { MS, translateStaff } from "@/lib/staff/i18n";
import { HOLD_REASON_LABEL } from "@/lib/domain/engine";
import { SIZE_LABEL, STATUS_LABEL } from "@/lib/domain/format";

const SRC = resolve(__dirname, "../src");
const STAFF_SOURCES = ["app/demo/staff", "components/staff", "components/parcel/status-badge.tsx"];

function files(path: string): string[] {
  const full = join(SRC, path);
  if (statSync(full).isFile()) return [full];
  return readdirSync(full).flatMap((f) => files(join(path, f)));
}

const keysInSource = () => {
  const keys = new Set<string>();
  for (const f of STAFF_SOURCES.flatMap(files).filter((f) => f.endsWith(".tsx"))) {
    for (const m of readFileSync(f, "utf8").matchAll(/\btk?\(\s*("(?:[^"\\]|\\.)*")/g)) keys.add(JSON.parse(m[1]));
  }
  return keys;
};

describe("staff Bahasa Melayu", () => {
  it("translates every staff string", () => {
    const shown = [...keysInSource(), ...Object.values(SIZE_LABEL), ...Object.values(HOLD_REASON_LABEL), ...Object.values(STATUS_LABEL), "occupied", "too small", "free", "sent", "pending", "failed"];
    const missing = shown.filter((k) => !(k in MS));
    expect(missing).toEqual([]);
  });

  it("keeps the same placeholders in both languages", () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const broken = Object.entries(MS).filter(([en, ms]) => names(en).join() !== names(ms).join());
    expect(broken).toEqual([]);
  });

  it("fills placeholders and falls back to English for unknown text", () => {
    expect(translateStaff("Scanned {code}", true, { code: "SPX1" })).toBe("Diimbas SPX1");
    expect(translateStaff("Scanned {code}", false, { code: "SPX1" })).toBe("Scanned SPX1");
    expect(translateStaff("Some new label", true)).toBe("Some new label");
  });
});
