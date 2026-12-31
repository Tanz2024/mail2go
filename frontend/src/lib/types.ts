/**
 * UniMail domain types.
 *
 * These types are deliberately independent of any UI component or storage
 * technology. The mock (localStorage) implementation and the future Appwrite
 * implementation both speak these types.
 */

export type ID = string;
/** ISO-8601 timestamp string. */
export type ISODate = string;

export interface Tenanted {
  /** Multi-university isolation key (future: Appwrite team / document permission). */
  universityId?: ID;
  campusId?: ID;
}

export interface University {
  id: ID;
  name: string;
  shortName: string;
  emailDomain: string;
}

export interface Campus {
  id: ID;
  universityId: ID;
  name: string;
}

export interface CollectionCentre extends Tenanted {
  id: ID;
  name: string;
  shortName: string;
  address: string;
  hours: string;
  closedDates?: string[];
  acceptsOversized?: boolean;
  acceptsPerishable?: boolean;
}

export interface Student extends Tenanted {
  id: ID;
  studentNumber: string;
  name: string;
  preferredName: string;
  email: string;
  phone?: string;
  residence?: string;
}

export interface Staff extends Tenanted {
  id: ID;
  name: string;
  role: "parcel_officer" | "supervisor";
  collectionCentreId: ID;
}

export const PARCEL_STATUSES = ["received", "processing", "on_hold", "ready", "collected", "returned"] as const;
export type ParcelStatus = (typeof PARCEL_STATUSES)[number];

export type ParcelSize = "S" | "M" | "L";

export const COURIERS = [
  "Pos Laju",
  "J&T Express",
  "Shopee Express",
  "Ninja Van",
  "DHL eCommerce",
  "City-Link",
  "Lazada Express",
  "DHL Express",
  "FedEx",
  "UPS",
  "USPS",
  "Royal Mail",
  "DPD",
  "Amazon Logistics",
  "Other",
] as const;
export type Courier = (typeof COURIERS)[number];

export type HoldReason =
  | "missing_on_shelf"
  | "wrong_recipient"
  | "damaged"
  | "unmatched_recipient"
  | "other";

export interface Parcel extends Tenanted {
  id: ID;
  trackingNumber: string;
  courier: Courier;
  size: ParcelSize;
  /** null = unmatched delivery (label could not be matched to a student). */
  studentId: ID | null;
  /** Name as printed on the label — kept for unmatched parcels and audit. */
  labelName: string;
  collectionCentreId: ID;
  status: ParcelStatus;
  storageLocationId: ID | null;
  notes?: string;
  holdReason?: HoldReason;
  holdNote?: string;
  receivedAt: ISODate;
  processingAt?: ISODate;
  readyAt?: ISODate;
  collectedAt?: ISODate;
  /** Set only by the authorised return-to-sender workflow (never by a timer). */
  returnedAt?: ISODate;
  /** Optional handling category, checked against the centre policy at registration. */
  category?: ParcelCategory;
  updatedAt: ISODate;
}

export const PARCEL_CATEGORIES = ["standard", "document", "fragile", "perishable", "high_value", "restricted"] as const;
export type ParcelCategory = (typeof PARCEL_CATEGORIES)[number];

export const STORAGE_KINDS = ["individual_slot", "shared_shelf"] as const;
/**
 * individual_slot: one parcel at a time (the default; every existing location).
 * shared_shelf: several parcels up to a configured parcel-count capacity.
 */
export type StorageKind = (typeof STORAGE_KINDS)[number];

export interface StorageLocation {
  id: ID;
  collectionCentreId: ID;
  rack: string;
  level: number;
  /** Position on the level. Shared shelves use 0 (the whole level section). */
  slot: number;
  /** Capacity class: the location fits parcels of this size or smaller. */
  size: ParcelSize;
  /**
   * The occupant of an individual slot. Always null for shared shelves, whose
   * occupancy is derived from active parcels' `storageLocationId`.
   */
  parcelId: ID | null;
  /** Absent = "individual_slot" (backward compatible). */
  kind?: StorageKind;
  /** Shared shelves: maximum active parcels (a policy count, not a volume). */
  capacity?: number;
  /** Disabled locations keep existing parcels but take no new ones. */
  disabled?: boolean;
  /** Optional descriptive name shown to staff. */
  label?: string;
}

export interface PickupCredential {
  id: ID;
  parcelId: ID;
  studentId: ID;
  /** Short human-enterable code, also encoded in the QR. DEMO ONLY — not a secure token. */
  code: string;
  issuedAt: ISODate;
  /** After this instant the code is rejected; the student must refresh it. */
  expiresAt?: ISODate;
  redeemedAt?: ISODate;
  revokedAt?: ISODate;
}

export type NotificationKind = "received" | "processing" | "ready" | "collected" | "reminder" | "on_hold" | "proxy_approved" | "proxy_rejected";

export interface SimulatedEmail {
  to: string;
  subject: string;
  body: string;
}

export interface Notification {
  id: ID;
  studentId: ID;
  parcelId: ID;
  kind: NotificationKind;
  title: string;
  message: string;
  createdAt: ISODate;
  read: boolean;
  /** Present only when a (simulated) email was generated. Never actually sent. */
  email?: SimulatedEmail;
}

/**
 * How the recipient's identity was confirmed at the counter.
 * - student_id_card: staff compared the physical card to the record (optionally the last 4 digits).
 * - mobile_student_id: an institution-approved mobile ID was shown (visual check only; no card validation API).
 * - manual_attestation: an authorised staff member attests identity by another approved procedure (restricted).
 * - authorized_proxy: an approved collection permission was presented.
 */
export const IDENTITY_METHODS = ["student_id_card", "mobile_student_id", "manual_attestation", "authorized_proxy"] as const;
export type IdentityMethod = (typeof IDENTITY_METHODS)[number];

/** Minimum verification metadata kept with a handover. No card images, full card numbers or biometrics. */
export interface VerificationRecord {
  /** Whether a pickup QR/code was presented (false = controlled "no phone / no QR" exception). */
  credentialPresented: boolean;
  /** Last 4 digits typed by staff matched the student number (the digits themselves are not stored). */
  idLast4Matched?: boolean;
  /** Reason for a QR-unavailable exception or manual attestation. */
  exceptionReason?: string;
  /** Staff member who made the manual attestation (same as staffId today; kept explicit for audit). */
  attestedBy?: ID;
}

export interface CollectionRecord {
  id: ID;
  parcelId: ID;
  credentialId: ID;
  studentId: ID;
  staffId: ID;
  identityMethod: IdentityMethod;
  proxyName?: string;
  proxyAuthorizationRef?: string;
  collectedAt: ISODate;
  storageLocationLabel: string;
  verification?: VerificationRecord;
}

export type ProxyRequestStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled" | "used";
export interface ProxyRequest {
  id: ID;
  parcelId: ID;
  studentId: ID;
  proxyName: string;
  identityDetails?: string;
  /** Returned only after staff approval; never used as a parcel QR. */
  authorizationCode?: string;
  expiresAt: ISODate;
  status: ProxyRequestStatus;
  createdAt: ISODate;
  reviewedAt?: ISODate;
  reviewedBy?: ID;
  rejectionReason?: string;
  cancelledAt?: ISODate;
  /** Set when the approved collector picked the parcel up (single use). */
  usedAt?: ISODate;
  collectionId?: ID;
}

export interface ShelfSearchAttempt {
  id: ID;
  parcelId: ID;
  staffId: ID;
  startedAt: ISODate;
  found: boolean;
  searchedLocationId?: ID;
  note?: string;
}

export type AuditAction =
  | "parcel.registered"
  | "parcel.bulk_imported"
  | "system.fixture_migrated"
  | "parcel.status_changed"
  | "parcel.storage_assigned"
  | "parcel.recipient_changed"
  | "parcel.ready"
  | "pickup.verified"
  | "pickup.rejected"
  | "pickup.collected"
  | "notification.reminder"
  | "proxy.requested"
  | "proxy.approved"
  | "proxy.rejected"
  | "proxy.cancelled"
  | "proxy.used"
  | "parcel.shelf_searched"
  | "pickup.exception_collected"
  | "policy.changed"
  | "unclaimed.reminder"
  | "unclaimed.escalated"
  | "return.requested"
  | "return.authorized"
  | "return.completed"
  | "return.cancelled"
  | "storage.created"
  | "storage.updated";

export interface AuditEvent {
  id: ID;
  at: ISODate;
  actorId: ID;
  action: AuditAction;
  parcelId?: ID;
  detail: string;
}

export interface ReadyConfirmations {
  studentConfirmed: boolean;
  locationConfirmed: boolean;
  physicallyPresent: boolean;
}

export type Role = "student" | "staff";

/** Whole demo dataset. In production each collection lives in its own Appwrite collection. */
export interface DemoData {
  version: number;
  university: University;
  campuses: Campus[];
  centres: CollectionCentre[];
  students: Student[];
  staff: Staff[];
  parcels: Parcel[];
  locations: StorageLocation[];
  credentials: PickupCredential[];
  notifications: Notification[];
  collections: CollectionRecord[];
  proxyRequests: ProxyRequest[];
  shelfSearches: ShelfSearchAttempt[];
  audit: AuditEvent[];
  /** Versioned centre policies (append-only history). Absent = safe defaults. */
  policies?: import("./domain/policy").CentrePolicyVersion[];
  /** Return-to-sender cases (review → authorised → returned). */
  returns?: import("./domain/unclaimed").ReturnCase[];
  /** Idempotency ledger for scheduled actions (reminders, escalations). */
  scheduledActions?: import("./domain/unclaimed").ScheduledActionRecord[];
}

export type Result<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; error: DomainError };

export type DomainErrorCode =
  | "VALIDATION"
  | "DUPLICATE_TRACKING"
  | "UNKNOWN_STUDENT"
  | "NOT_FOUND"
  | "INVALID_TRANSITION"
  | "READINESS_INCOMPLETE"
  | "LOCATION_UNAVAILABLE"
  | "CREDENTIAL_UNKNOWN"
  | "ALREADY_COLLECTED"
  | "NOT_READY"
  | "CREDENTIAL_REVOKED"
  | "CREDENTIAL_EXPIRED"
  | "UNAUTHORIZED"
  | "SESSION_EXPIRED"
  | "FORBIDDEN"
  | "POLICY_VIOLATION"
  | "RATE_LIMITED"
  | "NETWORK";

export interface DomainError {
  code: DomainErrorCode;
  message: string;
}
