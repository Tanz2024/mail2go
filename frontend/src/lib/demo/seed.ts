import type {
  AuditEvent,
  CollectionRecord,
  DemoData,
  Notification,
  Parcel,
  ParcelSize,
  PickupCredential,
  StorageLocation,
  Student,
} from "../types";

/** Bump whenever the seed shape changes so stale browser data is discarded. */
export const DEMO_DATA_VERSION = 6;

export const DEMO_STUDENT_ID = "stu-aina";
export const DEMO_STAFF_ID = "staff-rahman";

const UNI = "uni-demo";
const MAIN_CAMPUS = "campus-main";
const ANNEX_CAMPUS = "campus-annex";
export const ANGSANA = "centre-angsana";
const MELATI = "centre-melati";
const OVERFLOW = "centre-overflow";

const EMAIL_DOMAIN = "student.campus.example";

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function locationId(centreId: string, rack: string, level: number, slot: number) {
  return `${centreId}:${rack}-${pad(level)}-${pad(slot)}`;
}

function sizeForLevel(level: number, levels: number): ParcelSize {
  // Bottom level holds bulky parcels; the top level holds small items.
  if (level === 1) return "L";
  if (level === levels) return "S";
  return "M";
}

function buildLocations(): StorageLocation[] {
  const layouts: { centre: string; racks: string[]; levels: number; slots: number }[] = [
    { centre: ANGSANA, racks: ["A", "B", "C"], levels: 4, slots: 12 },
    { centre: MELATI, racks: ["M"], levels: 3, slots: 8 },
    { centre: OVERFLOW, racks: ["P", "Q"], levels: 3, slots: 8 },
  ];
  const out: StorageLocation[] = [];
  for (const l of layouts) {
    for (const rack of l.racks) {
      for (let level = 1; level <= l.levels; level++) {
        for (let slot = 1; slot <= l.slots; slot++) {
          out.push({
            id: locationId(l.centre, rack, level, slot),
            collectionCentreId: l.centre,
            rack,
            level,
            slot,
            size: sizeForLevel(level, l.levels),
            parcelId: null,
          });
        }
      }
    }
  }
  return out;
}

const students: Student[] = [
  ["stu-aina", "2023456789", "Nur Aina Sofea binti Azman", "Aina", "Kolej Kediaman 1"],
  ["stu-haziq", "2022123456", "Muhammad Haziq bin Rosli", "Haziq", "Kolej Kediaman 2"],
  ["stu-izzati", "2023112233", "Nurul Izzati binti Hamdan", "Izzati", "Kolej Kediaman 1"],
  ["stu-daniel", "2021998877", "Daniel Lim Wei Jie", "Daniel", "Kolej Kediaman 3"],
  ["stu-priya", "2022554433", "Priya a/p Rajendran", "Priya", "Kolej Kediaman 1"],
  ["stu-amir", "2024001122", "Amir Hakimi bin Zulkifli", "Amir", "Kolej Kediaman 2"],
  ["stu-siti", "2023667788", "Siti Khadijah binti Omar", "Siti", "Kolej Kediaman 4"],
  ["stu-farah", "2024334455", "Farah Nabila binti Ismail", "Farah", "Kolej Kediaman 1"],
  ["stu-arif", "2022778899", "Ahmad Arif bin Rahim", "Arif", "Kolej Kediaman 3"],
  ["stu-chloe", "2024556677", "Chloe Tan Hui Min", "Chloe", "Kolej Kediaman 1"],
].map(([id, num, name, preferred, residence]) => ({
  id,
  studentNumber: num,
  name,
  preferredName: preferred,
  email: `${num}@${EMAIL_DOMAIN}`,
  residence,
  universityId: UNI,
  campusId: MAIN_CAMPUS,
}));

export function createSeedData(now: Date = new Date()): DemoData {
  const t = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();
  const H = 60;
  const D = 24 * H;

  const locations = buildLocations();
  const occupy = (locId: string, parcelId: string) => {
    const loc = locations.find((l) => l.id === locId);
    if (!loc) throw new Error(`Seed location missing: ${locId}`);
    loc.parcelId = parcelId;
    return locId;
  };
  const loc = (rack: string, level: number, slot: number, centre = ANGSANA) =>
    locationId(centre, rack, level, slot);

  const base = { universityId: UNI, campusId: MAIN_CAMPUS, collectionCentreId: ANGSANA };

  const parcels: Parcel[] = [
    {
      ...base,
      id: "p-001",
      trackingNumber: "MY123456789",
      courier: "Pos Laju",
      size: "S",
      studentId: "stu-aina",
      labelName: "Aina Sofea",
      status: "processing",
      storageLocationId: occupy(loc("B", 4, 12), "p-001"),
      receivedAt: t(2 * H + 10),
      processingAt: t(95),
      updatedAt: t(95),
    },
    {
      ...base,
      id: "p-002",
      trackingNumber: "JT7788123456",
      courier: "J&T Express",
      size: "M",
      studentId: "stu-aina",
      labelName: "Nur Aina Sofea",
      status: "collected",
      storageLocationId: null,
      receivedAt: t(8 * D),
      processingAt: t(8 * D - 30),
      readyAt: t(7 * D),
      collectedAt: t(6 * D),
      updatedAt: t(6 * D),
    },
    {
      ...base,
      id: "p-003",
      trackingNumber: "SPXMY041234567",
      courier: "Shopee Express",
      size: "M",
      studentId: "stu-aina",
      labelName: "AINA SOFEA AZMAN",
      status: "received",
      storageLocationId: null,
      receivedAt: t(35),
      updatedAt: t(35),
    },
    {
      ...base,
      id: "p-013",
      trackingNumber: "MY998877665",
      courier: "Pos Laju",
      size: "S",
      studentId: "stu-aina",
      labelName: "Nur Aina Sofea",
      status: "ready",
      storageLocationId: occupy(loc("B", 4, 3), "p-013"),
      receivedAt: t(6 * H),
      processingAt: t(5 * H),
      readyAt: t(4 * H),
      updatedAt: t(4 * H),
    },
    {
      ...base,
      id: "p-004",
      trackingNumber: "NV2210334455",
      courier: "Ninja Van",
      size: "M",
      studentId: "stu-haziq",
      labelName: "Haziq Rosli",
      status: "ready",
      storageLocationId: occupy(loc("A", 2, 3), "p-004"),
      receivedAt: t(D + 3 * H),
      processingAt: t(D + 2 * H),
      readyAt: t(D),
      updatedAt: t(D),
    },
    {
      ...base,
      id: "p-005",
      trackingNumber: "ER123456785MY",
      courier: "Pos Laju",
      size: "L",
      studentId: "stu-izzati",
      labelName: "Nurul Izzati",
      status: "ready",
      storageLocationId: occupy(loc("A", 1, 2), "p-005"),
      receivedAt: t(9 * D + 4 * H),
      processingAt: t(9 * D + 3 * H),
      readyAt: t(9 * D),
      updatedAt: t(9 * D),
    },
    {
      ...base,
      id: "p-006",
      trackingNumber: "5012345678",
      courier: "DHL eCommerce",
      size: "S",
      studentId: "stu-daniel",
      labelName: "Daniel Lim",
      status: "processing",
      storageLocationId: occupy(loc("C", 4, 1), "p-006"),
      receivedAt: t(4 * H),
      processingAt: t(3 * H),
      updatedAt: t(3 * H),
    },
    {
      ...base,
      id: "p-007",
      trackingNumber: "CTY900112233",
      courier: "City-Link",
      size: "M",
      studentId: "stu-priya",
      labelName: "Priya Rajendran",
      status: "on_hold",
      holdReason: "damaged",
      holdNote: "Outer box torn — awaiting courier inspection.",
      storageLocationId: occupy(loc("C", 2, 5), "p-007"),
      receivedAt: t(2 * D),
      processingAt: t(2 * D - 20),
      updatedAt: t(D + 5 * H),
    },
    {
      ...base,
      id: "p-008",
      trackingNumber: "LEX55667788",
      courier: "Lazada Express",
      size: "M",
      studentId: null,
      labelName: "A. Rahim (no student ID on label)",
      status: "received",
      storageLocationId: null,
      notes: "Label smudged. Possibly Ahmad Arif bin Rahim?",
      receivedAt: t(5 * H),
      updatedAt: t(5 * H),
    },
    {
      ...base,
      id: "p-009",
      trackingNumber: "SPXMY039988776",
      courier: "Shopee Express",
      size: "S",
      studentId: "stu-amir",
      labelName: "Amir Hakimi",
      status: "collected",
      storageLocationId: null,
      receivedAt: t(D + 6 * H),
      processingAt: t(D + 5 * H),
      readyAt: t(D + 4 * H),
      collectedAt: t(80),
      updatedAt: t(80),
    },
    {
      ...base,
      collectionCentreId: MELATI,
      id: "p-010",
      trackingNumber: "JT6655443322",
      courier: "J&T Express",
      size: "M",
      studentId: "stu-siti",
      labelName: "Siti Khadijah",
      status: "ready",
      storageLocationId: occupy(loc("M", 2, 4, MELATI), "p-010"),
      receivedAt: t(D + 2 * H),
      processingAt: t(D + H),
      readyAt: t(20 * H),
      updatedAt: t(20 * H),
    },
    {
      ...base,
      id: "p-011",
      trackingNumber: "NV2210998811",
      courier: "Ninja Van",
      size: "L",
      studentId: "stu-farah",
      labelName: "Farah Nabila",
      status: "received",
      storageLocationId: null,
      receivedAt: t(50),
      updatedAt: t(50),
    },
    {
      ...base,
      id: "p-012",
      trackingNumber: "ER998877665MY",
      courier: "Pos Laju",
      size: "S",
      studentId: "stu-chloe",
      labelName: "Chloe Tan",
      status: "ready",
      storageLocationId: occupy(loc("B", 4, 2), "p-012"),
      receivedAt: t(6 * H),
      processingAt: t(5 * H),
      readyAt: t(4 * H),
      updatedAt: t(4 * H),
    },
  ];

  const credentials: PickupCredential[] = [
    { id: "cred-002", parcelId: "p-002", studentId: "stu-aina", code: "UM-K7QF-3XPA", issuedAt: t(7 * D), redeemedAt: t(6 * D) },
    { id: "cred-013", parcelId: "p-013", studentId: "stu-aina", code: "UM-AINA-8Q4K", issuedAt: t(4 * H) },
    { id: "cred-004", parcelId: "p-004", studentId: "stu-haziq", code: "UM-H4ZQ-9RMT", issuedAt: t(D) },
    { id: "cred-005", parcelId: "p-005", studentId: "stu-izzati", code: "UM-N2VB-6WKE", issuedAt: t(9 * D) },
    { id: "cred-009", parcelId: "p-009", studentId: "stu-amir", code: "UM-A8MR-2CJD", issuedAt: t(D + 4 * H), redeemedAt: t(80) },
    { id: "cred-010", parcelId: "p-010", studentId: "stu-siti", code: "UM-S5TX-7HLN", issuedAt: t(20 * H) },
    { id: "cred-012", parcelId: "p-012", studentId: "stu-chloe", code: "UM-C3YP-8GUB", issuedAt: t(4 * H) },
  ];

  const notifications: Notification[] = [
    {
      id: "n-001",
      studentId: "stu-aina",
      parcelId: "p-001",
      kind: "processing",
      title: "We're getting your parcel ready",
      message: "MY123456789 (Pos Laju) is being sorted at Main Parcel Centre. No need to visit yet — we'll email you when it's ready.",
      createdAt: t(95),
      read: false,
    },
    {
      id: "n-002",
      studentId: "stu-aina",
      parcelId: "p-003",
      kind: "received",
      title: "Parcel arrived at the centre",
      message: "SPXMY041234567 (Shopee Express) has been registered. It isn't ready for collection yet.",
      createdAt: t(35),
      read: false,
    },
    {
      id: "n-003",
      studentId: "stu-aina",
      parcelId: "p-002",
      kind: "collected",
      title: "Parcel collected",
      message: "JT7788123456 was collected at Main Parcel Centre. Thanks for using UniMail!",
      createdAt: t(6 * D),
      read: true,
    },
    {
      id: "n-004",
      studentId: "stu-aina",
      parcelId: "p-002",
      kind: "ready",
      title: "Your parcel is ready for collection",
      message: "JT7788123456 is ready at Main Parcel Centre. Show your pickup QR and student ID at the counter.",
      createdAt: t(7 * D),
      read: true,
      email: {
        to: `2023456789@${EMAIL_DOMAIN}`,
        subject: "Your parcel is ready for collection — JT7788123456",
      body: "Hi Aina, your parcel is ready at Main Parcel Centre. Open UniMail to show your pickup QR. Bring your student ID.",
      },
    },
  ];

  const collections: CollectionRecord[] = [
    {
      id: "col-002",
      parcelId: "p-002",
      credentialId: "cred-002",
      studentId: "stu-aina",
      staffId: DEMO_STAFF_ID,
      identityMethod: "student_id_card",
      collectedAt: t(6 * D),
      storageLocationLabel: "Rack A · Level 03 · Slot 07",
    },
    {
      id: "col-009",
      parcelId: "p-009",
      credentialId: "cred-009",
      studentId: "stu-amir",
      staffId: DEMO_STAFF_ID,
      identityMethod: "student_id_card",
      collectedAt: t(80),
      storageLocationLabel: "Rack B · Level 04 · Slot 05",
    },
  ];

  const audit: AuditEvent[] = parcels.map((p, i) => ({
    id: `a-seed-${i}`,
    at: p.receivedAt,
    actorId: DEMO_STAFF_ID,
    action: "parcel.registered",
    parcelId: p.id,
    detail: `Registered ${p.trackingNumber} (${p.courier})`,
  }));

  return {
    version: DEMO_DATA_VERSION,
    university: { id: UNI, name: "Example University (demo)", shortName: "Example", emailDomain: EMAIL_DOMAIN },
    campuses: [
      { id: MAIN_CAMPUS, universityId: UNI, name: "Main Campus" },
      { id: ANNEX_CAMPUS, universityId: UNI, name: "Annex (demo)" },
    ],
    centres: [
      {
        id: ANGSANA,
        universityId: UNI,
        campusId: MAIN_CAMPUS,
        name: "Main Parcel Centre",
        shortName: "Main centre",
        address: "1 College Road (demo address)",
        hours: "Not published in this demo",
      },
      {
        id: MELATI,
        universityId: UNI,
        campusId: MAIN_CAMPUS,
        name: "Residential College Mail Room (demo)",
        shortName: "College mail room",
        address: "Annex building (demo location)",
        hours: "Not published in this demo",
      },
      {
        id: OVERFLOW,
        universityId: UNI,
        campusId: ANNEX_CAMPUS,
        name: "Overflow Store (demo)",
        shortName: "Overflow store",
        address: "Annex building (demo location)",
        hours: "Not published in this demo",
      },
    ],
    students,
    staff: [
      { id: DEMO_STAFF_ID, name: "Encik Rahman", role: "parcel_officer", collectionCentreId: ANGSANA, universityId: UNI, campusId: MAIN_CAMPUS },
      // Synthetic accounts with explicitly granted admin permissions (API seed only; see backend Store.seedDemoGrants).
      { id: "staff-supervisor", name: "Puan Salmah (synthetic supervisor)", role: "supervisor", collectionCentreId: ANGSANA, universityId: UNI, campusId: MAIN_CAMPUS },
      { id: "staff-admin", name: "System administrator (synthetic)", role: "supervisor", collectionCentreId: ANGSANA, universityId: UNI, campusId: MAIN_CAMPUS },
      { id: "staff-overflow", name: "Encik Faris (synthetic, overflow store)", role: "parcel_officer", collectionCentreId: OVERFLOW, universityId: UNI, campusId: ANNEX_CAMPUS },
    ],
    parcels,
    locations,
    credentials,
    notifications,
    collections,
    proxyRequests: [],
    shelfSearches: [],
    audit,
  };
}
