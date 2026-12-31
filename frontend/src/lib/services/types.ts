import type {
  CollectionRecord,
  HoldReason,
  ID,
  Notification,
  Parcel,
  PickupCredential,
  ReadyConfirmations,
  Result,
  StorageLocation,
  Student,
  ProxyRequest,
  ShelfSearchAttempt,
} from "@/lib/types";
import type { HandoverInput, PickupVerification, RegisterParcelInput } from "@/lib/domain/engine";
import type { ShelfRecommendation } from "@/lib/domain/shelf";
import type { ImportReport } from "@/lib/domain/import";

/**
 * Backend-agnostic service contracts.
 *
 * All methods are async so the mock (localStorage) implementation can be
 * swapped for Appwrite without touching UI code. In production every mutating
 * call below MUST be executed server-side (Appwrite Function) with the
 * caller's role derived from their session — never from client input.
 */

export interface ParcelRepository {
  list(): Promise<Parcel[]>;
  getById(id: ID): Promise<Parcel | null>;
  findByTracking(tracking: string): Promise<Parcel | null>;
  register(input: RegisterParcelInput): Promise<Result<{ parcel: Parcel }>>;
  startProcessing(id: ID): Promise<Result>;
  markReady(id: ID, confirmations: ReadyConfirmations): Promise<Result<{ credential: PickupCredential }>>;
  placeOnHold(id: ID, reason: HoldReason, note?: string): Promise<Result>;
  releaseHold(id: ID): Promise<Result>;
  /** `reason` is required by the API when correcting an existing recipient. */
  assignRecipient(id: ID, studentId: ID, reason?: string, evidence?: { method: string } & Record<string, unknown>): Promise<Result>;
  /** CSV bulk import: classify rows without writing anything. */
  previewImport(csv: string): Promise<Result<ImportReport>>;
  /** CSV bulk import: register matched rows, route unmatched rows to Exceptions. */
  importCsv(csv: string): Promise<Result<{ report: ImportReport }>>;
  recordShelfSearch(id: ID, input: { found: boolean; searchedLocationId?: ID; note?: string }): Promise<Result<{ attempt: ShelfSearchAttempt }>>;
}

export interface ProxyService {
  listForStudent(): Promise<ProxyRequest[]>;
  request(input: { parcelId: ID; proxyName: string; identityDetails?: string; expiresAt: string }): Promise<Result<{ request: ProxyRequest }>>;
  listForStaff(): Promise<ProxyRequest[]>;
  review(id: ID, input: { status: "approved" | "rejected"; reason?: string }): Promise<Result<{ request: ProxyRequest }>>;
  /** Student withdraws a pending or approved (unused) permission. */
  cancel(id: ID): Promise<Result<{ request: ProxyRequest }>>;
}

export interface StudentRepository {
  list(): Promise<Student[]>;
  getById(id: ID): Promise<Student | null>;
  search(query: string, limit?: number): Promise<Student[]>;
}

export interface StorageRepository {
  listLocations(centreId: ID): Promise<StorageLocation[]>;
  assign(parcelId: ID, locationId: ID): Promise<Result>;
  recommend(parcelId: ID): Promise<ShelfRecommendation[]>;
}

export interface NotificationService {
  listForStudent(studentId: ID): Promise<Notification[]>;
  markAllRead(studentId: ID): Promise<void>;
  sendReminder(parcelId: ID): Promise<Result>;
}

export interface PickupService {
  credentialForParcel(parcelId: ID): Promise<PickupCredential | null>;
  verify(code: string): Promise<Result<PickupVerification>>;
  confirmHandover(input: HandoverInput): Promise<Result<{ record: CollectionRecord }>>;
  /** Student: replace an expired pickup QR for their own ready parcel. */
  refresh(parcelId: ID): Promise<Result<{ credential: PickupCredential }>>;
}

export interface UniMailServices {
  parcels: ParcelRepository;
  students: StudentRepository;
  storage: StorageRepository;
  notifications: NotificationService;
  pickup: PickupService;
  proxy: ProxyService;
}
