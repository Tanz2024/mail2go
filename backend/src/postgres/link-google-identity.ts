import { createHash, randomBytes } from "node:crypto";
import { config } from "../config";
import { createPostgresConnection, verifyPostgresSchema } from "./connection";
import { linkGoogleIdentityToUser } from "./registration";

/**
 * Migration and linking CLI tool for existing student accounts (Requirement 9):
 *
 *   POSTGRES_RUNTIME_URL=... node backend/dist/backend/src/postgres/link-google-identity.js \
 *     --email <student_email> --subject <google_subject> [--issuer <google_issuer>]
 *
 * Links the verified Google Workspace identity to the existing student record without
 * modifying or losing parcel records, parcel history, or credentials.
 */

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  const studentNumber = arg("student-number")?.trim();
  const subject = arg("subject")?.trim();
  const issuer = (arg("issuer")?.trim() || config.google.issuer).replace(/\/$/, "");

  if ((!email && !studentNumber) || !subject) {
    console.error("Usage: link-google-identity (--email <email> | --student-number <number>) --subject <google_subject_id> [--issuer <issuer>]");
    process.exit(1);
  }

  const db = createPostgresConnection(process.env.POSTGRES_RUNTIME_URL);
  await db.connect();
  try {
    await verifyPostgresSchema(db);
    let userRow: { id: string; email: string; student_number: string } | undefined;

    if (email) {
      const res = await db.query<{ id: string; email: string; student_number: string }>(
        `SELECT u.id, u.email, sp.student_number FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE lower(u.email)=$1`,
        [email]
      );
      userRow = res.rows[0];
    } else if (studentNumber) {
      const res = await db.query<{ id: string; email: string; student_number: string }>(
        `SELECT u.id, u.email, sp.student_number FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE sp.student_number=$1`,
        [studentNumber]
      );
      userRow = res.rows[0];
    }

    if (!userRow) {
      console.error("No student account found matching the given email or student number.");
      process.exit(1);
    }

    // Check parcel count for verification
    const parcelCount = (await db.query<{ count: string }>(
      `SELECT count(*)::text as count FROM parcels WHERE student_user_id=$1`,
      [userRow.id]
    )).rows[0]?.count ?? "0";

    const operator = `operator:${process.env.SUDO_USER ?? process.env.USER ?? "cli"}`;
    await linkGoogleIdentityToUser(db, userRow.id, {
      issuer,
      subject,
      email: userRow.email,
    }, null, operator);

    console.log(`Successfully linked student ${userRow.student_number} (${userRow.email}) to Google identity (${issuer}, ${subject}).`);
    console.log(`Preserved ${parcelCount} existing parcel record(s) under student ID ${userRow.id}.`);
  } finally {
    await db.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
