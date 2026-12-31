import { EMAIL_PREVIEW_FIXTURE, enabledEmailKinds, reminderPolicy, renderParcelEmail, type ParcelEmailData, type ParcelNotificationKind } from "../../backend/src/postgres/notifications";

const data: ParcelEmailData = { studentName: 'Aina "<b>"', courier: "J&T Express", trackingNumber: "MY<1>&2", centreName: "Mail Room A", centreAddress: "Block A", centreHours: "Mon–Fri 9–5", campusName: "Campus A", holdReason: "damaged", collectedAt: new Date("2026-10-22T03:00:00Z") };
const kinds: ParcelNotificationKind[] = ["received", "ready", "hold", "released", "collected", "reminder"];

describe("parcel email templates", () => {
  it("renders every fictional preview fixture with status branding and safe escaping", () => {
    for (const kind of kinds) {
      const e = renderParcelEmail(kind, { ...EMAIL_PREVIEW_FIXTURE, studentName: "Aina <script>", trackingNumber: "TEST-M2G-<1>" });
      expect(e.html).toContain("Mail2Go");
      expect(e.html).toContain("border-radius:999px");
      expect(e.html).not.toContain("<script>");
      expect(e.html).toContain("&lt;script&gt;");
      expect(e.text).toContain("TEST-M2G-<1>");
    }
  });
  it.each(kinds)("%s: plain text and HTML carry the tracking number, centre and campus, with escaped HTML", (kind) => {
    const e = renderParcelEmail(kind, data, "https://web.example/student");
    for (const part of [e.text, e.subject]) expect(part).toContain("MY<1>&2");
    expect(e.text).toContain("Mail Room A");
    expect(e.text).toContain("Campus: Campus A");
    expect(e.html).toContain("MY&lt;1&gt;&amp;2");
    expect(e.html).not.toContain("<b>");
    expect(e.html).toContain('href="https://web.example/student"');
    expect(e.subject).not.toMatch(/[\r\n]/);
  });

  it("only Ready and reminders show address and opening hours; Received says it is not ready", () => {
    const ready = renderParcelEmail("ready", data);
    expect(ready.text).toContain("Opening hours: Mon–Fri 9–5");
    expect(ready.text).toContain("show your pickup QR code at the counter");
    expect(ready.text).toContain("student ID only if requested");
    expect(ready.text).not.toContain("Bring your student ID card");
    expect(ready.html).toContain("background:#0756B5");
    expect(renderParcelEmail("received", data).text).not.toContain("Opening hours");
    expect(renderParcelEmail("received", data).text).toMatch(/not ready for collection yet/);
  });

  it("subjects cannot inject headers", () => {
    expect(renderParcelEmail("ready", { ...data, trackingNumber: "A\r\nBcc: x@evil" }).subject).not.toMatch(/[\r\n]/);
  });

  it("event and reminder configuration", () => {
    expect([...enabledEmailKinds({})]).toHaveLength(6);
    expect([...enabledEmailKinds({ UNIMAIL_PARCEL_EMAIL_EVENTS: "ready,collected,bogus" })].sort()).toEqual(["collected", "ready"]);
    expect(reminderPolicy({})).toEqual({ enabled: false, stagesHours: [] });
    expect(reminderPolicy({ UNIMAIL_REMINDERS_ENABLED: "true", UNIMAIL_REMINDER_HOURS: "72, 24,x" })).toEqual({ enabled: true, stagesHours: [24, 72] });
    expect(reminderPolicy({ UNIMAIL_REMINDER_HOURS: "24" }).enabled).toBe(false);
  });
});
