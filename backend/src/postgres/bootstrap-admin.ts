import { createHash, randomBytes } from "node:crypto";
import { requestAccountLink } from "./account-links";
import { createPostgresConnection, verifyPostgresSchema } from "./connection";

/**
 * One-time, audited creation of the FIRST administrator. Run on the server by an operator:
 *
 *   POSTGRES_RUNTIME_URL=… node backend/dist/backend/src/postgres/bootstrap-admin.js \
 *     --email admin@<institution> --name "Full Name" --centre <collection_centre_id>
 *
 * - Refuses if any active admin.staff.manage grant already exists (later admins are approved in the app).
 * - Creates no password: the account starts unusable and an activation link is queued to the address
 *   (or, with --sso, the person signs in through the institutional provider instead).
 * - Grants are scoped to the centre's campus, not the whole university.
 */
const PERMISSIONS = ["admin.staff.manage", "admin.identity.manage", "admin.storage.manage", "audit.view"];
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email")?.trim().toLowerCase(), name = arg("name")?.trim(), centreId = arg("centre")?.trim();
  const sso = process.argv.includes("--sso");
  if (!email || !email.includes("@") || !name || !centreId) throw new Error("Usage: bootstrap-admin --email <address> --name <full name> --centre <collection_centre_id> [--sso]");
  const db = createPostgresConnection(process.env.POSTGRES_RUNTIME_URL);
  await db.connect();
  try {
    await verifyPostgresSchema(db);
    await db.transaction(async (tx) => {
      if ((await tx.query(`SELECT 1 FROM permission_grants WHERE permission='admin.staff.manage' AND revoked_at IS NULL LIMIT 1`)).rows[0]) throw new Error("An administrator already exists. Approve further administrators in the app.");
      const centre = (await tx.query<{ campus_id: string }>(`SELECT campus_id FROM collection_centres WHERE id=$1 AND active`, [centreId])).rows[0];
      if (!centre) throw new Error(`No active collection centre with id ${centreId}.`);
      if ((await tx.query(`SELECT 1 FROM users WHERE email=$1`, [email])).rows[0]) throw new Error("A user with that email already exists; refusing to change it.");
      const userId = id("usr");
      await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, name]);
      await tx.query(`INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ($1,'supervisor',$2)`, [userId, centreId]);
      await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, centre.campus_id]);
      await tx.query(`INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ($1,$2,now())`, [userId, centreId]);
      await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,$3,'staff',$4,false)`, [id("acct"), email, sso ? "!sso-only" : "!unactivated", userId]);
      for (const p of PERMISSIONS) await tx.query(`INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ($1,$2,$3,'campus',$4,'bootstrap',$5)`, [id("grant"), userId, p, centre.campus_id, `operator:${process.env.SUDO_USER ?? process.env.USER ?? "unknown"}`]);
      await tx.query(`INSERT INTO audit_events (id,actor_id,collection_centre_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,NULL,$2,'admin.bootstrap','identity',$3,$4::jsonb,$5)`, [id("audit"), centreId, userId, JSON.stringify({ permissions: PERMISSIONS, scope: centre.campus_id, operator: process.env.SUDO_USER ?? process.env.USER ?? "unknown" }), createHash("sha256").update(id("event")).digest("hex")]);
    });
    if (!sso) await requestAccountLink(db, email);
    console.log(sso ? `Administrator ${email} created. They sign in with the institutional account.` : `Administrator ${email} created. An activation link was queued to that address (the worker sends it).`);
  } finally {
    await db.close();
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
