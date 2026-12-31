import type { DemoData, ID } from "../types";

export interface OperationsMetrics {
  registered: number;
  matchedOnIntake: number;
  intakeExceptionRate: number | null;
  averageRegistrationToProcessingMinutes: number | null;
  averageReadyToCollectionMinutes: number | null;
  wrongHandoverRate: number | null;
  overdueCollectionRate: number | null;
  firstShelfSearchRate: number | null;
}

const minutes = (from?: string, to?: string) => from && to ? Math.max(0, (Date.parse(to) - Date.parse(from)) / 60000) : null;
const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** Transparent operational indicators. Unknown measures remain null rather than being invented. */
export function operationsMetrics(data: DemoData, centreId?: ID, now = new Date()): OperationsMetrics {
  const parcels = data.parcels.filter((p) => !centreId || p.collectionCentreId === centreId);
  const registered = parcels.length;
  const matchedOnIntake = parcels.filter((p) => !!p.studentId).length;
  const processingTimes = parcels.map((p) => minutes(p.receivedAt, p.processingAt)).filter((v): v is number => v !== null);
  const collectionTimes = parcels.map((p) => minutes(p.readyAt, p.collectedAt)).filter((v): v is number => v !== null);
  const readyParcels = parcels.filter((p) => p.readyAt);
  const overdue = readyParcels.filter((p) => (Date.parse(p.collectedAt ?? now.toISOString()) - Date.parse(p.readyAt!)) / 86400000 > 7 && p.status !== "collected");
  const verified = data.audit.filter((a) => a.action === "pickup.verified" && (!a.parcelId || parcels.some((p) => p.id === a.parcelId))).length;
  const rejected = data.audit.filter((a) => a.action === "pickup.rejected" && (!a.parcelId || parcels.some((p) => p.id === a.parcelId))).length;
  const attempts = data.shelfSearches.filter((a) => parcels.some((p) => p.id === a.parcelId));
  return {
    registered,
    matchedOnIntake,
    intakeExceptionRate: registered ? (registered - matchedOnIntake) / registered : null,
    averageRegistrationToProcessingMinutes: average(processingTimes),
    averageReadyToCollectionMinutes: average(collectionTimes),
    wrongHandoverRate: verified + rejected ? rejected / (verified + rejected) : null,
    overdueCollectionRate: readyParcels.length ? overdue.length / readyParcels.length : null,
    firstShelfSearchRate: attempts.length ? attempts.filter((a) => a.found).length / attempts.length : null,
  };
}
