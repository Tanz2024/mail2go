import { createHash, randomBytes } from "node:crypto";
import type { PostgresConnection, PostgresTransactionContext } from "./connection";

export interface VerifiedCredentialActor {
  actorId: string;
  studentUserId: string;
  /** Set only by the future authenticated authorization boundary. */
  verified: true;
}

export interface IssueCredentialInput extends VerifiedCredentialActor {
  parcelId: string;
  expiresAt: Date;
}

export interface IssuedCredential { credentialId: string; token: string; expiresAt: Date; }

export interface RedeemCredentialInput {
  token: string;
  staffUserId: string;
  identityMethod: string;
  collectionCentreId: string;
  proxyName?: string;
  proxyAuthorizationRef?: string;
}

const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const opaqueToken = () => randomBytes(32).toString("base64url");
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const auditHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

function requireVerified(actor: VerifiedCredentialActor) {
  if (!actor.verified || !actor.actorId || !actor.studentUserId) throw new Error("Verified authorization context is required.");
}

async function audit(tx: PostgresTransactionContext, actorId: string, action: string, entityId: string, metadata: Record<string, unknown>) {
  await tx.query(`INSERT INTO audit_events (id, actor_id, action, entity_type, entity_id, metadata, event_hash) VALUES ($1,$2,$3,'pickup_credential',$4,$5::jsonb,$6)`, [id("audit"), actorId, action, entityId, JSON.stringify(metadata), auditHash()]);
}

export async function issuePickupCredential(db: PostgresConnection, input: IssueCredentialInput): Promise<IssuedCredential> {
  requireVerified(input);
  const token = opaqueToken();
  const hash = tokenHash(token);
  const credentialId = id("cred");
  return db.transaction((tx) => issuePickupCredentialInTransaction(tx, input, token, hash, credentialId));
}

export async function issuePickupCredentialInTransaction(tx: PostgresTransactionContext, input: IssueCredentialInput, token = opaqueToken(), hash = tokenHash(token), credentialId = id("cred")): Promise<IssuedCredential> {
  requireVerified(input);
  const parcel = await tx.query<{ id: string; student_user_id: string; status: string }>(`SELECT id, student_user_id, status FROM parcels WHERE id=$1 FOR UPDATE`, [input.parcelId]);
  const row = parcel.rows[0];
  if (!row || row.student_user_id !== input.studentUserId || row.status !== "ready") throw new Error("Parcel is not eligible for credential issuance.");
  await tx.query(`UPDATE pickup_credentials SET revoked_at=now() WHERE parcel_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL`, [input.parcelId]);
  await tx.query(`INSERT INTO pickup_credentials (id, parcel_id, student_user_id, token_hash, issued_at, expires_at) VALUES ($1,$2,$3,$4,now(),$5)`, [credentialId, input.parcelId, input.studentUserId, hash, input.expiresAt]);
  await audit(tx, input.actorId, "pickup.credential_issued", credentialId, { parcelId: input.parcelId, rotation: true });
  return { credentialId, token, expiresAt: input.expiresAt };
}

export async function revokePickupCredential(db: PostgresConnection, actor: VerifiedCredentialActor, credentialId: string): Promise<void> {
  requireVerified(actor);
  await db.transaction(async (tx) => {
    const result = await tx.query<{ id: string; student_user_id: string }>(`UPDATE pickup_credentials SET revoked_at=now() WHERE id=$1 AND student_user_id=$2 AND revoked_at IS NULL AND redeemed_at IS NULL RETURNING id`, [credentialId, actor.studentUserId]);
    if (!result.rows[0]) throw new Error("Credential is not revocable.");
    await audit(tx, actor.actorId, "pickup.credential_revoked", credentialId, {});
  });
}

export async function redeemPickupCredential(db: PostgresConnection, input: RedeemCredentialInput, now = new Date()): Promise<void> {
  const hash = tokenHash(input.token);
  await db.transaction(async (tx) => {
    // Parcel row first, then the credential: the same lock order as recipient corrections.
    await tx.query(`SELECT 1 FROM parcels WHERE id=(SELECT parcel_id FROM pickup_credentials WHERE token_hash=$1) FOR UPDATE`, [hash]);
    const result = await tx.query<{ id: string; parcel_id: string; student_user_id: string; expires_at: Date | string; revoked_at: Date | null; redeemed_at: Date | null }>(`SELECT id, parcel_id, student_user_id, expires_at, revoked_at, redeemed_at FROM pickup_credentials WHERE token_hash=$1 FOR UPDATE`, [hash]);
    const credential = result.rows[0];
    if (!credential || credential.revoked_at || credential.redeemed_at || new Date(credential.expires_at) <= now) throw new Error("Credential is invalid, expired, revoked, or already redeemed.");
    const parcel = await tx.query<{ status: string; storage_location_id: string | null; student_user_id: string | null }>(`SELECT status, storage_location_id, student_user_id FROM parcels WHERE id=$1 FOR UPDATE`, [credential.parcel_id]);
    if (parcel.rows[0]?.status !== "ready") throw new Error("Parcel is not eligible for redemption.");
    // The code must belong to the parcel's CURRENT recipient (a corrected parcel's old code is dead).
    if (parcel.rows[0].student_user_id !== credential.student_user_id) throw new Error("Credential does not belong to the parcel's current recipient.");
    const updated = await tx.query<{ id: string }>(`UPDATE pickup_credentials SET redeemed_at=$2 WHERE id=$1 AND redeemed_at IS NULL AND revoked_at IS NULL RETURNING id`, [credential.id, now]);
    if (!updated.rows.length) throw new Error("Credential redemption race lost.");
    await tx.query(`UPDATE parcels SET status='collected', collected_at=$2, storage_location_id=NULL, updated_at=$2 WHERE id=$1`, [credential.parcel_id, now]);
    await tx.query(`INSERT INTO handover_records (id, parcel_id, credential_id, student_user_id, staff_user_id, collection_centre_id, identity_method, proxy_name, proxy_authorization_ref, collected_at) SELECT $1,p.id,$2,p.student_user_id,$3,p.collection_centre_id,$4,$5,$6,$7 FROM parcels p WHERE p.id=$8`, [id("handover"), credential.id, input.staffUserId, input.identityMethod, input.proxyName ?? null, input.proxyAuthorizationRef ?? null, now, credential.parcel_id]);
    await audit(tx, input.staffUserId, "pickup.credential_redeemed", credential.id, { parcelId: credential.parcel_id, identityMethod: input.identityMethod });
  });
}

export { tokenHash as hashPickupToken };
