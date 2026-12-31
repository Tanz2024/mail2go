// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Ports from 4000 that fetch refuses to contact (fetch.spec.whatwg.org, "bad port"). A server there never looks ready. */
const REFUSED = [4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080];

it("test scripts choose their ports from ranges that fetch can reach", () => {
  const ranges = readdirSync("scripts").filter((f) => f.endsWith("-test.sh")).flatMap((file) => {
    const text = readFileSync(path.join("scripts", file), "utf8");
    // Further servers of a script listen at a fixed distance from the first: port+1, portA+300.
    const distances = [0, ...[...text.matchAll(/\b(?:port|portA|base)\s*\+\s*(\d+)/g)].map((m) => Number(m[1]))];
    return [...text.matchAll(/(\d{4,5})\s*\+\s*\(\s*(?:process\.pid|\$\$)\s*%\s*(\d+)/g)].flatMap((m) => distances.map((d) => ({ file, from: Number(m[1]) + d, to: Number(m[1]) + d + Number(m[2]) })));
  });
  expect(ranges.length).toBeGreaterThan(10);
  expect(ranges.filter((r) => REFUSED.some((p) => p >= r.from && p < r.to))).toEqual([]);
});
