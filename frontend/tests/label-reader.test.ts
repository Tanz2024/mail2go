import { describe, expect, it } from "vitest";
import { labelCourier } from "@/lib/staff/label-courier";
import { parseParcelLabel } from "@/lib/staff/label-reader";

describe("parcel label OCR parser", () => {
  it("extracts conservative recipient evidence and logistics fields", () => {
    expect(parseParcelLabel(`Pos Laju\nNur Aina Sofea binti Azman\n2023456789\nM2G-V6FPDR38\naina@student.example.edu\nAWB MY1234567890\nKolej Angsana Room 12`)).toMatchObject({
      name: "Nur Aina Sofea binti Azman", studentId: "2023456789", reference: "M2G-V6FPDR38", email: "aina@student.example.edu", courier: "Pos Laju", residence: "Kolej Angsana Room 12",
    });
  });

  it("does not fabricate missing identity fields", () => {
    expect(parseParcelLabel("Ninja Van\nAWB 123456789012")).toEqual({ courier: "Ninja Van", tracking: "AWB123456789012" });
  });

  it("leaves ambiguous or noisy names for staff matching", () => {
    const fields = parseParcelLabel("Recipient\nAlex Tan / Alex Lim\nTracking 998877665544");
    expect(fields.name).toBe("Alex Tan / Alex Lim");
    expect(fields.studentId).toBeUndefined();
  });

  it.each([
    ["DHL", "To\nJason Hope\n012-3456789\nBlock A, Kolej Angsana\nDHL AWB 123456789012", "DHL"],
    ["Shopee Xpress", "Shopee\nRecipient\nNur Aina Sofea binti Azman\nOrder ID SPX-ABCD1234\nSPX Express 998877665544", "SPX Express"],
    ["J&T", "Penerima\nAlex Tan\n2023456789\nJ&T Express JT1234567890\nLazada", "J&T Express"],
    ["TikTok Shop", "Ship To\nSiti Khadijah\nsiti@student.example.edu\nTikTok Shop\nOrder: TT123456", "TikTok Shop"],
  ])("recognises representative %s labels without assigning ownership", (_layout, text, courier) => {
    const fields = parseParcelLabel(text);
    expect(fields.courier).toBe(courier);
    expect(fields.name).toBeTruthy();
    expect(fields).not.toHaveProperty("studentUserId");
  });
});

describe("labelCourier", () => {
  it.each([["SPX Express", "Shopee Express"], ["Shopee Xpress", "Shopee Express"], ["DHL", "DHL eCommerce"], ["Lazada Logistics", "Lazada Express"], ["Pos Laju", "Pos Laju"], ["J&T Express", "J&T Express"], ["GDEX", "Other"], ["FedEx", "FedEx"], ["DHL Express", "DHL Express"], ["Amazon", "Amazon Logistics"]])("maps %s to the form choice %s", (printed, choice) => {
    expect(labelCourier(printed)).toBe(choice);
  });
});
