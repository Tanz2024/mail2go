import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PERMISSIONS } from "../../../frontend/src/lib/domain/permissions";
import { createHandoverLink, requestAccountLink } from "./account-links";
import { deletionMode, deletionPlan, erasePerson, erasurePreview, runDeletion, type DeletionCounts } from "./deletion";
import { installationStatus, workerAlive } from "./status";
import { createPostgresConnection, verifyPostgresSchema, type PostgresConnection, type PostgresTransactionContext } from "./connection";

/**
 * Operator commands for a self-hosted PostgreSQL installation. With Docker:
 *
 *   docker compose run --rm manage help
 *
 * `migrate` uses POSTGRES_MIGRATION_URL (owner of the tables); everything else uses POSTGRES_RUNTIME_URL.
 * Every change is one transaction and is written to the audit log.
 */
const HELP = `Commands
  migrate                      create or update the database tables
  setup                        first organisation, site, collection point, shelves and administrator
      --name "Riverside Apartments" --site "Building A" --centre "Front desk"
      --admin-name "Full Name" --admin-email you@example.org
      [--address TEXT] [--hours TEXT] [--domain example.org] [--id org] [--racks A,B] [--levels 4]
  add-site                     another building or campus: --name NAME
  add-centre                   another collection point: --site ID --name NAME --address TEXT --hours TEXT [--racks A --levels 4]
  add-staff                    --name NAME --email ADDRESS --centre ID [--supervisor]
  move-staff                   work at another collection point from now on: --email ADDRESS --centre ID
  add-member                   someone who receives parcels: --name NAME --email ADDRESS --number ID --site ID
  link                         new one-time activation or password link: --email ADDRESS
  status                       database, worker and email at a glance; fails if something needs attention
  delete-old                   what is past its approved retention period; add --confirm DELETE to delete it
  erase-person                 what would be erased: --email ADDRESS; add --confirm ERASE to erase it
  list                         sites, collection points and their ids

add-staff, add-member, setup and link print a one-time link to pass on. Add --send to email it instead.`;

const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const slug = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || randomBytes(4).toString("hex");
class UsageError extends Error {}

type Args = Record<string, string | true>;
export function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new UsageError(`Unexpected "${argv[i]}". Put names with spaces in quotes.`);
    const [name, inline] = argv[i].slice(2).split(/=(.*)/s);
    if (inline !== undefined) out[name] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) out[name] = argv[++i];
    else out[name] = true;
  }
  return out;
}
const need = (args: Args, name: string) => {
  const value = args[name];
  if (typeof value !== "string" || !value.trim()) throw new UsageError(`--${name} is required.`);
  return value.trim();
};
const text = (args: Args, name: string, fallback: string) => (typeof args[name] === "string" && (args[name] as string).trim() ? (args[name] as string).trim() : fallback);
const address = (args: Args, name: string) => {
  const value = need(args, name).toLowerCase();
  if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(value)) throw new UsageError(`--${name} must be an email address.`);
  return value;
};

/** Same table and checksums as earlier releases, so an existing installation carries on where it is. */
export async function migrate(db: PostgresConnection, dir: string, log: (line: string) => void = console.log): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('mail2go_schema_migrations'))`);
    await tx.query(`CREATE TABLE IF NOT EXISTS mail2go_schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const recorded = new Map((await tx.query<{ name: string; checksum: string }>(`SELECT name,checksum FROM mail2go_schema_migrations`)).rows.map((r) => [r.name, r.checksum]));
    let applied = 0;
    for (const name of readdirSync(dir).filter((n) => /^\d{4}_/.test(n)).sort()) {
      const sql = readFileSync(join(dir, name, "migration.sql"));
      const checksum = sha256(sql);
      if (recorded.has(name)) {
        if (recorded.get(name) !== checksum) throw new Error(`Refusing: ${name} changed after it was applied.`);
        continue;
      }
      await tx.query(sql.toString("utf8"));
      await tx.query(`INSERT INTO mail2go_schema_migrations (name,checksum) VALUES ($1,$2)`, [name, checksum]);
      log(`applied ${name}`);
      applied++;
    }
    log(applied ? `${applied} migration(s) applied.` : "The database is up to date.");
    return applied;
  });
}

async function audit(tx: PostgresTransactionContext, action: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}) {
  await tx.query(`INSERT INTO audit_events (id,actor_id,action,entity_type,entity_id,metadata,event_hash) VALUES ($1,NULL,$2,$3,$4,$5::jsonb,$6)`, [id("audit"), action, entityType, entityId, JSON.stringify({ ...metadata, source: "manage" }), sha256(id("event"))]);
}

async function freeId(tx: PostgresTransactionContext, table: "campuses" | "collection_centres", wanted: string) {
  if ((await tx.query(`SELECT 1 FROM ${table} WHERE id=$1`, [wanted])).rows[0]) throw new UsageError(`"${wanted}" already exists. Choose another name.`);
  return wanted;
}

async function addSite(tx: PostgresTransactionContext, organisationId: string, name: string) {
  const siteId = await freeId(tx, "campuses", slug(name));
  await tx.query(`INSERT INTO campuses (id,university_id,code,name) VALUES ($1,$2,$1,$3)`, [siteId, organisationId, name]);
  await audit(tx, "site.created", "campus", siteId, { name });
  return siteId;
}

async function addCentre(tx: PostgresTransactionContext, siteId: string, args: Args, name: string) {
  if (!(await tx.query(`SELECT 1 FROM campuses WHERE id=$1`, [siteId])).rows[0]) throw new UsageError(`No site with id "${siteId}". Run "list" to see the ids.`);
  const centreId = await freeId(tx, "collection_centres", slug(`${siteId}-${name}`));
  await tx.query(`INSERT INTO collection_centres (id,campus_id,code,name,address,hours) VALUES ($1,$2,$1,$3,$4,$5)`, [centreId, siteId, name, text(args, "address", "Ask staff"), text(args, "hours", "Ask staff")]);
  const racks = text(args, "racks", "A").split(",").map((r) => r.trim().toUpperCase()).filter(Boolean), levels = Number(text(args, "levels", "4"));
  if (!racks.every((r) => /^[A-Z0-9]{1,4}$/.test(r)) || !Number.isInteger(levels) || levels < 1 || levels > 20) throw new UsageError("--racks takes short names such as A,B and --levels a number from 1 to 20.");
  // Shared shelves suit most places; administrators can add numbered slots later.
  for (const rack of racks) for (let level = 1; level <= levels; level++) {
    await tx.query(`INSERT INTO storage_locations (id,collection_centre_id,rack,level,slot,size_class,active,storage_kind,capacity) VALUES ($1,$2,$3,$4,0,'L',true,'shared_shelf',20)`, [`${centreId}:${rack}-${String(level).padStart(2, "0")}-shared`, centreId, rack, level]);
  }
  await audit(tx, "centre.created", "collection_centre", centreId, { name, siteId, shelves: racks.length * levels });
  return centreId;
}

async function addPerson(tx: PostgresTransactionContext, email: string, name: string, role: "staff" | "student") {
  if ((await tx.query(`SELECT 1 FROM users WHERE email=$1 UNION ALL SELECT 1 FROM legacy_auth_accounts WHERE lower(email)=$1`, [email])).rows[0]) throw new UsageError(`${email} already has an account.`);
  const userId = id("usr");
  await tx.query(`INSERT INTO users (id,email,display_name,status) VALUES ($1,$2,$3,'active')`, [userId, email, name.slice(0, 120)]);
  await tx.query(`INSERT INTO legacy_auth_accounts (id,email,password_hash,role,subject_id,disabled) VALUES ($1,$2,'!unactivated',$3,$4,false)`, [id("acct"), email, role, userId]);
  return userId;
}

export async function addStaff(tx: PostgresTransactionContext, input: { email: string; name: string; centreId: string; supervisor: boolean }) {
  const centre = (await tx.query<{ campus_id: string }>(`SELECT campus_id FROM collection_centres WHERE id=$1 AND active`, [input.centreId])).rows[0];
  if (!centre) throw new UsageError(`No collection point with id "${input.centreId}". Run "list" to see the ids.`);
  const userId = await addPerson(tx, input.email, input.name, "staff");
  await tx.query(`INSERT INTO staff_profiles (user_id,role,collection_centre_id) VALUES ($1,$2,$3)`, [userId, input.supervisor ? "supervisor" : "counter_staff", input.centreId]);
  await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, centre.campus_id]);
  await tx.query(`INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) VALUES ($1,$2,now())`, [userId, input.centreId]);
  await audit(tx, "staff.created", "identity", userId, { centreId: input.centreId, supervisor: input.supervisor });
  return userId;
}

/** Sessions end, so nobody keeps working with the previous collection point on screen. Grants are not changed. */
export async function moveStaff(tx: PostgresTransactionContext, email: string, centreId: string) {
  const person = (await tx.query<{ id: string }>(`SELECT u.id FROM users u JOIN staff_profiles sp ON sp.user_id=u.id WHERE lower(u.email::text)=$1 FOR UPDATE OF sp`, [email])).rows[0];
  if (!person) throw new UsageError(`No member of staff with the address ${email}.`);
  const centre = (await tx.query<{ campus_id: string }>(`SELECT campus_id FROM collection_centres WHERE id=$1 AND active`, [centreId])).rows[0];
  if (!centre) throw new UsageError(`No collection point with id "${centreId}". Run "list" to see the ids.`);
  await tx.query(`UPDATE staff_profiles SET collection_centre_id=$2 WHERE user_id=$1`, [person.id, centreId]);
  await tx.query(`UPDATE centre_memberships SET valid_until=now() WHERE user_id=$1 AND collection_centre_id<>$2 AND (valid_until IS NULL OR valid_until>now())`, [person.id, centreId]);
  await tx.query(`INSERT INTO centre_memberships (user_id,collection_centre_id,valid_from) SELECT $1,$2,now() WHERE NOT EXISTS (SELECT 1 FROM centre_memberships WHERE user_id=$1 AND collection_centre_id=$2 AND (valid_until IS NULL OR valid_until>now()))`, [person.id, centreId]);
  await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) SELECT $1,$2,now() WHERE NOT EXISTS (SELECT 1 FROM campus_memberships WHERE user_id=$1 AND campus_id=$2 AND (valid_until IS NULL OR valid_until>now()))`, [person.id, centre.campus_id]);
  await tx.query(`DELETE FROM legacy_auth_sessions s USING legacy_auth_accounts la WHERE la.id=s.account_id AND la.subject_id=$1`, [person.id]);
  await audit(tx, "staff.moved", "identity", person.id, { centreId });
}

export async function addMember(tx: PostgresTransactionContext, input: { email: string; name: string; number: string; siteId: string }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/.test(input.number)) throw new UsageError("--number may use letters, digits and . _ / - (no spaces)");
  if (!(await tx.query(`SELECT 1 FROM campuses WHERE id=$1`, [input.siteId])).rows[0]) throw new UsageError(`No site with id "${input.siteId}". Run "list" to see the ids.`);
  if ((await tx.query(`SELECT 1 FROM student_profiles WHERE student_number=$1`, [input.number])).rows[0]) throw new UsageError(`Number ${input.number} is already in use.`);
  const userId = await addPerson(tx, input.email, input.name, "student");
  await tx.query(`INSERT INTO student_profiles (user_id,student_number,current_status,identity_source,campus_id,onboarded_at) VALUES ($1,$2,'active','provisioned',$3,now())`, [userId, input.number, input.siteId]);
  await tx.query(`INSERT INTO campus_memberships (user_id,campus_id,valid_from) VALUES ($1,$2,now())`, [userId, input.siteId]);
  await tx.query(`INSERT INTO eligibility_records (id,student_user_id,campus_id,source,status,valid_from,checked_at) VALUES ($1,$2,$3,'operator','active',now(),now())`, [id("elig"), userId, input.siteId]);
  await audit(tx, "member.created", "identity", userId, { siteId: input.siteId });
  return userId;
}

async function handOver(db: PostgresConnection, email: string, send: boolean) {
  if (send) {
    await requestAccountLink(db, email);
    return console.log(`A one-time link for ${email} is queued; the worker emails it.`);
  }
  const url = await db.transaction((tx) => createHandoverLink(tx, email));
  console.log(`\nOne-time link for ${email}. Pass it on privately; it works once:\n\n  ${url}\n`);
}

async function setup(db: PostgresConnection, args: Args) {
  const name = need(args, "name"), site = need(args, "site"), centre = need(args, "centre"), adminName = need(args, "admin-name"), adminEmail = address(args, "admin-email");
  const organisationId = text(args, "id", process.env.UNIMAIL_REGISTRATION_UNIVERSITY_ID || "org");
  const ids = await db.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('mail2go_setup'))`);
    if ((await tx.query(`SELECT 1 FROM universities LIMIT 1`)).rows[0]) throw new UsageError(`This installation is already set up. Use "list", "add-site", "add-centre", "add-staff" or "add-member".`);
    const domain = text(args, "domain", (process.env.UNIMAIL_MEMBER_EMAIL_DOMAINS ?? "").split(",")[0].trim() || adminEmail.split("@")[1]).toLowerCase();
    await tx.query(`INSERT INTO universities (id,code,name,email_domain) VALUES ($1,$1,$2,$3)`, [organisationId, name, domain]);
    const siteId = await addSite(tx, organisationId, site);
    const centreId = await addCentre(tx, siteId, args, centre);
    const adminId = await addStaff(tx, { email: adminEmail, name: adminName, centreId, supervisor: true });
    for (const permission of PERMISSIONS) await tx.query(`INSERT INTO permission_grants (id,user_id,permission,scope_type,scope_id,source,granted_by) VALUES ($1,$2,$3,'university',$4,'bootstrap','operator')`, [id("grant"), adminId, permission, organisationId]);
    await audit(tx, "admin.bootstrap", "identity", adminId, { permissions: PERMISSIONS, scope: organisationId });
    return { siteId, centreId };
  });
  console.log(`Organisation "${name}" is ready.\n  organisation id    ${organisationId}\n  site id            ${ids.siteId}\n  collection point   ${ids.centreId}`);
  if (process.env.UNIMAIL_REGISTRATION_UNIVERSITY_ID !== organisationId) console.log(`Set UNIMAIL_REGISTRATION_UNIVERSITY_ID=${organisationId} so that people can register themselves.`);
  await handOver(db, adminEmail, args.send === true);
}

async function list(db: PostgresConnection) {
  const rows = (await db.query<{ org: string; org_name: string; site: string; site_name: string; centre: string | null; centre_name: string | null; shelves: string }>(
    `SELECT u.id AS org,u.name AS org_name,c.id AS site,c.name AS site_name,cc.id AS centre,cc.name AS centre_name,(SELECT count(*) FROM storage_locations s WHERE s.collection_centre_id=cc.id AND s.active) AS shelves
       FROM universities u JOIN campuses c ON c.university_id=u.id LEFT JOIN collection_centres cc ON cc.campus_id=c.id ORDER BY u.name,c.name,cc.name`)).rows;
  if (!rows.length) return console.log(`Nothing yet. Run "setup" first.`);
  console.table(rows.map((r) => ({ organisation: r.org_name, "site id": r.site, site: r.site_name, "collection point id": r.centre, "collection point": r.centre_name, shelves: Number(r.shelves) })));
}

export async function run(argv: string[]) {
  const [command = "help", ...rest] = argv;
  if (["help", "--help", "-h"].includes(command)) return console.log(HELP);
  const args = parseArgs(rest);
  const url = command === "migrate" ? process.env.POSTGRES_MIGRATION_URL || process.env.POSTGRES_RUNTIME_URL : process.env.POSTGRES_RUNTIME_URL;
  const db = createPostgresConnection(url);
  await db.connect();
  try {
    if (command === "migrate") return void (await migrate(db, text(args, "dir", process.env.MIGRATIONS_DIR || "backend/prisma/migrations-postgres")));
    await verifyPostgresSchema(db);
    const send = args.send === true;
    if (command === "setup") return await setup(db, args);
    if (command === "list") return await list(db);
    if (command === "status") {
      if (args.worker === true) { if (!(await workerAlive(db))) throw new Error("The worker is not reporting."); return; }
      const { problems, facts } = await installationStatus(db);
      for (const [name, value] of Object.entries(facts)) console.log(`${name.padEnd(22)}${value}`);
      if (problems.length) throw new Error(`\nNeeds attention:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
      return console.log("\nEverything looks fine.");
    }
    if (command === "delete-old") {
      const show = (counts: DeletionCounts) => Object.entries(counts).map(([name, n]) => `  ${name.replace(/_/g, " ").padEnd(20)}${n}`).join("\n");
      const plan = await deletionPlan(db);
      if (args.confirm !== "DELETE") return console.log(`Past the approved period and not under a hold:\n${show(plan)}\nNothing was deleted. Deletion on this server is "${deletionMode()}".`);
      return console.log(`Deleted:\n${show(await runDeletion(db, null, { expected: plan }))}`);
    }
    if (command === "erase-person") {
      const email = address(args, "email"), preview = await erasurePreview(db, email);
      if (preview.blockedBy.length) throw new Error(`Cannot erase yet:\n${preview.blockedBy.map((b) => `  - ${b}`).join("\n")}`);
      if (args.confirm !== "ERASE") return console.log(`Would erase one ${preview.role} and remove their name from ${preview.closedParcels} closed parcel(s).\nNothing was erased. This cannot be undone; add --confirm ERASE to do it.`);
      await erasePerson(db, null, email, preview.userId);
      return console.log("Erased. Backups made before now still contain this person until they are replaced.");
    }
    if (command === "link") return await handOver(db, address(args, "email"), send);
    if (command === "add-site") {
      const organisation = (await db.query<{ id: string }>(`SELECT id FROM universities ORDER BY created_at LIMIT 1`)).rows[0];
      if (!organisation) throw new UsageError(`Run "setup" first.`);
      return console.log(`Site id: ${await db.transaction((tx) => addSite(tx, organisation.id, need(args, "name")))}`);
    }
    if (command === "add-centre") return console.log(`Collection point id: ${await db.transaction((tx) => addCentre(tx, need(args, "site"), args, need(args, "name")))}`);
    if (command === "add-staff") {
      const email = address(args, "email");
      await db.transaction((tx) => addStaff(tx, { email, name: need(args, "name"), centreId: need(args, "centre"), supervisor: args.supervisor === true }));
      return await handOver(db, email, send);
    }
    if (command === "move-staff") {
      await db.transaction((tx) => moveStaff(tx, address(args, "email"), need(args, "centre")));
      return console.log("Moved. They need to sign in again.");
    }
    if (command === "add-member") {
      const email = address(args, "email");
      await db.transaction((tx) => addMember(tx, { email, name: need(args, "name"), number: need(args, "number"), siteId: need(args, "site") }));
      return await handOver(db, email, send);
    }
    throw new UsageError(`Unknown command "${command}".`);
  } finally {
    await db.close();
  }
}

if (require.main === module) run(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  if (error instanceof UsageError) console.error(`\n${HELP}`);
  process.exit(1);
});
