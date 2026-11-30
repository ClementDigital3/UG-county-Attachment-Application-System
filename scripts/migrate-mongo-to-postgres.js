#!/usr/bin/env node
/*
 * One-time copy of the old MongoDB data into PostgreSQL.
 *
 * Copies settings, department admins, applications, the pending SMS queue and
 * every uploaded/generated document stored in GridFS. File ids are kept, so the
 * document links inside each application keep working. Sessions are not copied;
 * staff simply sign in again.
 *
 * Usage:
 *   MONGODB_URI=... DATABASE_URL=... npm run migrate:mongo
 *
 * The script can be re-run safely: settings, admins and applications are replaced
 * with the MongoDB copy, and files/SMS that already exist are skipped.
 */
require("dotenv").config();

const { createDatabase } = require("../database");

async function readGridFsFile(bucket, fileId) {
  const chunks = [];
  await new Promise((resolve, reject) => {
    bucket.openDownloadStream(fileId)
      .on("data", (chunk) => chunks.push(chunk))
      .on("error", reject)
      .on("end", resolve);
  });
  return Buffer.concat(chunks);
}

async function main() {
  let mongodb;
  try {
    mongodb = require("mongodb");
  } catch (_error) {
    throw new Error("The mongodb package is not installed. Run `npm install mongodb` first.");
  }

  const mongoUri = (process.env.MONGODB_URI || process.env.MONGO_URI || "").trim();
  const mongoDbName = (process.env.MONGODB_DB_NAME || "attachment_application_system").trim();
  if (!mongoUri) {
    throw new Error("Set MONGODB_URI to the MongoDB database you are migrating from.");
  }

  const mongoClient = new mongodb.MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });
  await mongoClient.connect();
  const mongo = mongoClient.db(mongoDbName);
  console.log(`Connected to MongoDB database "${mongoDbName}".`);

  const pg = await createDatabase({
    createDefaultSettings: () => ({}),
    createDefaultDepartmentAdmins: () => []
  });
  console.log(`Connected to PostgreSQL database "${pg.databaseName}".`);

  try {
    const settingsRow = await mongo.collection("settings").findOne({ _id: "portal_settings" });
    if (settingsRow?.value) {
      await pg.writeSettings(settingsRow.value);
      console.log("Settings: copied.");
    } else {
      console.log("Settings: none found in MongoDB, skipped.");
    }

    const admins = await mongo.collection("department_admins").find({}).toArray();
    if (admins.length) {
      await pg.writeDepartmentAdmins(admins);
    }
    console.log(`Department admins: ${admins.length} copied.`);

    const applicationRows = await mongo.collection("applications")
      .find({}, { projection: { data: 1 } })
      .toArray();
    const applications = applicationRows.map((row) => row.data).filter(Boolean);
    await pg.restoreApplications(applications);
    console.log(`Applications: ${applications.length} copied.`);

    const smsRows = await mongo.collection("pending_sms").find({}).toArray();
    let smsCopied = 0;
    for (const sms of smsRows) {
      const result = await pg.pool.query(
        `INSERT INTO pending_sms (id, recipient, message, application_id, status, queued_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          String(sms._id),
          String(sms.to || ""),
          String(sms.message || ""),
          String(sms.applicationId || ""),
          String(sms.status || "pending"),
          String(sms.queuedAt || ""),
          String(sms.updatedAt || "")
        ]
      );
      smsCopied += result.rowCount;
    }
    console.log(`Pending SMS: ${smsCopied} copied (${smsRows.length - smsCopied} already present).`);

    const bucket = new mongodb.GridFSBucket(mongo, { bucketName: "application_files" });
    const fileCursor = mongo.collection("application_files.files").find({});
    let filesCopied = 0;
    let filesSkipped = 0;
    let filesFailed = 0;

    for await (const fileDoc of fileCursor) {
      const fileId = fileDoc._id.toString();
      const exists = await pg.pool.query("SELECT 1 FROM stored_files WHERE id = $1", [fileId]);
      if (exists.rowCount) {
        filesSkipped += 1;
        continue;
      }

      try {
        const content = await readGridFsFile(bucket, fileDoc._id);
        const metadata = fileDoc.metadata || {};
        await pg.pool.query(
          `INSERT INTO stored_files (id, filename, original_name, content_type, folder, extension, size, content, uploaded_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            fileId,
            String(fileDoc.filename || fileId),
            String(metadata.originalName || fileDoc.filename || fileId),
            String(fileDoc.contentType || metadata.contentType || "application/octet-stream"),
            String(metadata.folder || "applications"),
            String(metadata.extension || ""),
            content.length,
            content,
            fileDoc.uploadDate || new Date()
          ]
        );
        filesCopied += 1;
        if (filesCopied % 50 === 0) {
          console.log(`  ...${filesCopied} files copied so far`);
        }
      } catch (error) {
        filesFailed += 1;
        console.error(`  Failed to copy file ${fileId}: ${error.message}`);
      }
    }
    console.log(`Files: ${filesCopied} copied, ${filesSkipped} already present, ${filesFailed} failed.`);

    console.log("Migration finished.");
    if (filesFailed) {
      process.exitCode = 1;
    }
  } finally {
    await mongoClient.close();
    await pg.close();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exit(1);
});
