import { brandVariables, contrastWithWhite, courierChoices, organizationErrors, readOrganization, resetOrganization, terms, termsDeep, tt } from "@/lib/organization";
import { contentSecurityPolicy } from "@/lib/security-headers";

const org = (env: Record<string, string>) => readOrganization(env);
afterEach(() => resetOrganization());

describe("organisation settings", () => {
  it("changes nothing for a university called Mail2Go", () => {
    const text = "Mail2Go: bring your student ID to the campus centre. Pelajar universiti.";
    expect(terms(text, org({}))).toBe(text);
  });

  it("uses the words of each kind of organisation, in both languages, with the right article", () => {
    const flat = org({ UNIMAIL_ORG_TYPE: "apartment", UNIMAIL_APP_NAME: "ParcelDesk" });
    expect(terms("A student at a university opens UniMail on Campus.", flat)).toBe("A resident at a residence opens ParcelDesk on Building.");
    expect(terms("Pelajar di kampus", flat)).toBe("Penduduk di bangunan");
    const office = org({ UNIMAIL_ORG_TYPE: "office" });
    expect(terms("Match a student", office)).toBe("Match an employee");
    expect(terms("Students share this name", office)).toBe("Employees share this name");
    expect(terms("a student", org({ UNIMAIL_ORG_TYPE: "apartment", UNIMAIL_MEMBER_TERM: "tenant" }))).toBe("a tenant");
  });

  it("drops the institution from email wording, which only makes sense for a university", () => {
    const flat = org({ UNIMAIL_ORG_TYPE: "condominium" });
    expect(terms("University email address", flat)).toBe("Email address");
    expect(terms("Check your university inbox for a link.", flat)).toBe("Check your inbox for a link.");
    expect(terms("Enter your university student email address.", flat)).toBe("Enter your email address.");
    expect(terms("Alamat e-mel universiti", flat)).toBe("Alamat e-mel");
  });

  it("leaves words inside other words and inserted values alone", () => {
    resetOrganization(org({ UNIMAIL_ORG_TYPE: "office" }));
    const name = "Student Union";
    expect(tt`Hello ${name}, a student parcel arrived`).toBe("Hello Student Union, an employee parcel arrived");
    expect(terms("studentship")).toBe("studentship");
    expect(termsDeep({ a: "student", f: (n: number) => `${n} students` }).f(2)).toBe("2 employees");
  });

  it("darkens an unreadable brand colour and refuses anything but #RRGGBB", () => {
    const vars = brandVariables(org({ UNIMAIL_BRAND_COLOR: "#FFD400" }));
    expect(contrastWithWhite(vars["--brand"])).toBeGreaterThanOrEqual(4.5);
    expect(brandVariables(org({ UNIMAIL_BRAND_COLOR: "red;background:url(x)" }))).toEqual({});
    expect(brandVariables(org({}))).toEqual({});
  });

  it("accepts logos from this site only and falls back from invalid values", () => {
    for (const bad of ["https://cdn.example/x.png", "//cdn.example/x.png", "javascript:alert(1)", "/a b\"onerror="]) expect(org({ UNIMAIL_LOGO_URL: bad }).logoUrl).toBe("");
    expect(org({ UNIMAIL_LOGO_URL: "/branding/logo.svg" }).logoUrl).toBe("/branding/logo.svg");
    expect(org({ UNIMAIL_TIME_ZONE: "Mars/Base" }).timeZone).toBe("UTC");
    expect(organizationErrors({ UNIMAIL_TIME_ZONE: "Mars/Base", UNIMAIL_COURIERS: "UPS, Pigeon" })).toHaveLength(2);
  });

  it("offers the chosen couriers, Other, and one already picked from a label", () => {
    resetOrganization(org({ UNIMAIL_COURIERS: "ups, Royal Mail" }));
    expect(courierChoices(null)).toEqual(["UPS", "Royal Mail", "Other"]);
    expect(courierChoices("DPD")).toContain("DPD");
  });
});

describe("content security policy", () => {
  it("allows only this site and scripts carrying the page's nonce", () => {
    const policy = contentSecurityPolicy({ nonce: "abc", https: true });
    const script = policy.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toBe("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("upgrade-insecure-requests");
    expect(policy).not.toMatch(/https?:|\*/);
    expect(contentSecurityPolicy({ nonce: "abc", https: false })).not.toContain("upgrade-insecure-requests");
  });
});
