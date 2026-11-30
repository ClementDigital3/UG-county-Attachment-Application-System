const crypto = require("crypto");
const fs = require("fs");
const { Readable } = require("stream");
const { Pool } = require("pg");

const DEFAULT_DB_NAME = "attachment_application_system";
const SESSION_PRUNE_INTERVAL_MS = 15 * 60 * 1000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function toText(value) {
  return (value ?? "").toString();
}

function buildApplicationRecord(application) {
  const safeId = toText(application?.id || application?.placementNumber || crypto.randomUUID());
  return {
    id: safeId,
    placementNumber: toText(application?.placementNumber || safeId),
    fullName: toText(application?.fullName),
    email: toText(application?.email),
    idNumber: toText(application?.idNumber),
    institution: toText(application?.institution),
    appliedDepartment: toText(application?.appliedDepartment || application?.department),
    assignedDepartment: toText(application?.assignedDepartment),
    period: toText(application?.period),
    status: toText(application?.status),
    submittedAt: toText(application?.submittedAt),
    data: clonePlain(application)
  };
}

function buildDepartmentAdminRecord(admin) {
  const timestamp = new Date().toISOString();
  const username = toText(admin?.username).trim().toLowerCase();
  const dept = toText(admin?.department).trim().toLowerCase();
  const uniqueId = `${username}_${dept || Math.random().toString(36).substring(2, 9)}`;
  return {
    id: uniqueId,
    username,
    password: toText(admin?.password),
    role: toText(admin?.role || "department_admin"),
    department: toText(admin?.department),
    displayName: toText(admin?.displayName),
    isActive: admin?.isActive === false ? false : true,
    createdAt: toText(admin?.createdAt || timestamp),
    updatedAt: toText(admin?.updatedAt || timestamp)
  };
}

function getSessionExpiry(sessionData) {
  const expiresValue = sessionData?.cookie?.expires;
  if (expiresValue) {
    const dateValue = new Date(expiresValue);
    if (!Number.isNaN(dateValue.getTime())) {
      return dateValue.getTime();
    }
  }

  const maxAge = Number(sessionData?.cookie?.maxAge);
  if (Number.isFinite(maxAge) && maxAge > 0) {
    return Date.now() + maxAge;
  }

  return null;
}

// Uploaded file ids keep the 24-character hex format used by the old GridFS
// storage so that migrated records and new records look the same.
function createFileId() {
  return crypto.randomBytes(12).toString("hex");
}

function resolveConnectionConfig() {
  const connectionString = toText(process.env.DATABASE_URL).trim();
  const sslMode = toText(process.env.DATABASE_SSL).trim().toLowerCase();
  const ssl = sslMode === "true" || sslMode === "require"
    ? { rejectUnauthorized: false }
    : undefined;

  const config = {
    max: Number(process.env.DATABASE_POOL_MAX) || 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    ssl
  };

  // Without DATABASE_URL, pg falls back to the standard PGHOST, PGPORT,
  // PGUSER, PGPASSWORD and PGDATABASE environment variables.
  if (connectionString) {
    config.connectionString = connectionString;
  } else if (!process.env.PGDATABASE) {
    config.database = DEFAULT_DB_NAME;
  }

  return config;
}

function describeDatabaseName(config) {
  if (config.connectionString) {
    try {
      const name = new URL(config.connectionString).pathname.replace(/^\//, "");
      if (name) {
        return decodeURIComponent(name);
      }
    } catch (_error) {
      // Fall through to the defaults below.
    }
  }

  return toText(process.env.PGDATABASE || config.database || DEFAULT_DB_NAME);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  id TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS department_admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  password TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'department_admin',
  department TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_department_admins_department_username
  ON department_admins (department, username);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  placement_number TEXT NOT NULL DEFAULT '',
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  id_number TEXT NOT NULL DEFAULT '',
  institution TEXT NOT NULL DEFAULT '',
  applied_department TEXT NOT NULL DEFAULT '',
  assigned_department TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL DEFAULT '',
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications (status);
CREATE INDEX IF NOT EXISTS idx_applications_department ON applications (applied_department);
CREATE INDEX IF NOT EXISTS idx_applications_tracking ON applications (placement_number);
CREATE INDEX IF NOT EXISTS idx_applications_email ON applications (email);
CREATE INDEX IF NOT EXISTS idx_applications_id_number ON applications (id_number);
CREATE INDEX IF NOT EXISTS idx_applications_submitted_placement
  ON applications (submitted_at DESC, placement_number DESC);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  expires_at BIGINT,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS stored_files (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  folder TEXT NOT NULL DEFAULT 'applications',
  extension TEXT NOT NULL DEFAULT '',
  size BIGINT NOT NULL DEFAULT 0,
  content BYTEA NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pending_sms (
  id TEXT PRIMARY KEY,
  recipient TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  application_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  queued_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pending_sms_status_queued ON pending_sms (status, queued_at);
`;

const UPSERT_APPLICATION_SQL = `
INSERT INTO applications (
  id, placement_number, full_name, email, id_number, institution,
  applied_department, assigned_department, period, status, submitted_at, data, updated_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
ON CONFLICT (id) DO UPDATE SET
  placement_number = EXCLUDED.placement_number,
  full_name = EXCLUDED.full_name,
  email = EXCLUDED.email,
  id_number = EXCLUDED.id_number,
  institution = EXCLUDED.institution,
  applied_department = EXCLUDED.applied_department,
  assigned_department = EXCLUDED.assigned_department,
  period = EXCLUDED.period,
  status = EXCLUDED.status,
  submitted_at = EXCLUDED.submitted_at,
  data = EXCLUDED.data,
  updated_at = now()
`;

function applicationParams(record) {
  return [
    record.id,
    record.placementNumber,
    record.fullName,
    record.email,
    record.idNumber,
    record.institution,
    record.appliedDepartment,
    record.assignedDepartment,
    record.period,
    record.status,
    record.submittedAt,
    JSON.stringify(record.data)
  ];
}

const UPSERT_DEPARTMENT_ADMIN_SQL = `
INSERT INTO department_admins (
  id, username, password, role, department, display_name, is_active, created_at, updated_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (id) DO UPDATE SET
  username = EXCLUDED.username,
  password = EXCLUDED.password,
  role = EXCLUDED.role,
  department = EXCLUDED.department,
  display_name = EXCLUDED.display_name,
  is_active = EXCLUDED.is_active,
  created_at = EXCLUDED.created_at,
  updated_at = EXCLUDED.updated_at
`;

function departmentAdminParams(record) {
  return [
    record.id,
    record.username,
    record.password,
    record.role,
    record.department,
    record.displayName,
    record.isActive,
    record.createdAt,
    record.updatedAt
  ];
}

async function createDatabase({
  createDefaultSettings,
  createDefaultDepartmentAdmins
}) {
  const config = resolveConnectionConfig();
  const databaseName = describeDatabaseName(config);
  const pool = new Pool(config);

  pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL pool error:", error);
  });

  await pool.query(SCHEMA_SQL);

  async function withTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function writeSettings(settings) {
    await pool.query(
      `INSERT INTO settings (id, value, updated_at) VALUES ('portal_settings', $1, now())
       ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(clonePlain(settings))]
    );
  }

  async function readSettings() {
    const { rows } = await pool.query("SELECT value FROM settings WHERE id = 'portal_settings'");
    const value = rows[0]?.value;
    if (!isPlainObject(value)) {
      const defaults = createDefaultSettings();
      await writeSettings(defaults);
      return defaults;
    }

    return clonePlain(value);
  }

  async function writeDepartmentAdmins(admins) {
    const records = (Array.isArray(admins) ? admins : [])
      .map((admin) => buildDepartmentAdminRecord(admin))
      .filter((admin) => admin.username);

    await withTransaction(async (client) => {
      await client.query("DELETE FROM department_admins");
      for (const record of records) {
        await client.query(UPSERT_DEPARTMENT_ADMIN_SQL, departmentAdminParams(record));
      }
    });
  }

  async function readDepartmentAdmins() {
    const { rows } = await pool.query(
      `SELECT username, password, role, department, display_name, is_active, created_at, updated_at
       FROM department_admins
       ORDER BY department ASC, username ASC`
    );

    return rows.map((row) => ({
      username: row.username,
      password: row.password,
      role: row.role,
      department: row.department,
      displayName: row.display_name,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  async function writeApplications(applications) {
    const incomingList = Array.isArray(applications) ? applications : [];
    const changed = [];

    for (const app of incomingList) {
      if (!app) continue;

      const originalStateStr = app.__originalState;
      const currentStateStr = JSON.stringify(app);

      if (!originalStateStr || originalStateStr !== currentStateStr) {
        changed.push({ app, record: buildApplicationRecord(app), currentStateStr });
      }
    }

    if (!changed.length) {
      return;
    }

    await withTransaction(async (client) => {
      for (const { record } of changed) {
        await client.query(UPSERT_APPLICATION_SQL, applicationParams(record));
      }
    });

    // Only mark records as synced once the transaction has committed.
    for (const { app, currentStateStr } of changed) {
      Object.defineProperty(app, "__originalState", {
        value: currentStateStr,
        writable: true,
        enumerable: false,
        configurable: true
      });
    }
  }

  async function readApplications() {
    const { rows } = await pool.query(
      "SELECT data FROM applications ORDER BY submitted_at DESC, placement_number DESC"
    );

    return rows
      .map((row) => clonePlain(row.data))
      .filter(Boolean);
  }

  async function restoreApplications(applications) {
    const records = (Array.isArray(applications) ? applications : [])
      .filter(Boolean)
      .map((application) => buildApplicationRecord(application));

    await withTransaction(async (client) => {
      await client.query("DELETE FROM applications");
      for (const record of records) {
        await client.query(UPSERT_APPLICATION_SQL, applicationParams(record));
      }
    });
  }

  async function pruneExpiredSessions(now = Date.now()) {
    await pool.query(
      "DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at <= $1",
      [now]
    );
  }

  async function readSession(sid) {
    const { rows } = await pool.query(
      "SELECT data, expires_at FROM sessions WHERE sid = $1",
      [toText(sid)]
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    const expiresAt = row.expires_at === null ? null : Number(row.expires_at);
    if (expiresAt && expiresAt > 0 && expiresAt <= Date.now()) {
      await deleteSession(sid);
      return null;
    }

    return clonePlain(row.data);
  }

  async function writeSession(sid, sessionData) {
    await pool.query(
      `INSERT INTO sessions (sid, expires_at, data, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (sid) DO UPDATE SET
         expires_at = EXCLUDED.expires_at,
         data = EXCLUDED.data,
         updated_at = now()`,
      [toText(sid), getSessionExpiry(sessionData), JSON.stringify(clonePlain(sessionData || {}))]
    );
  }

  async function deleteSession(sid) {
    await pool.query("DELETE FROM sessions WHERE sid = $1", [toText(sid)]);
  }

  async function writeStoredFile({
    localPath,
    filename,
    originalName,
    mimeType,
    folder,
    extension
  }) {
    const safeLocalPath = toText(localPath).trim();
    if (!safeLocalPath || !fs.existsSync(safeLocalPath)) {
      throw new Error("Stored file source path was not found.");
    }

    const content = await fs.promises.readFile(safeLocalPath);
    const fileId = createFileId();
    const entry = {
      storage: "database",
      fileId,
      filename: toText(filename || originalName || fileId),
      originalName: toText(originalName || filename || fileId),
      mimeType: toText(mimeType || "application/octet-stream"),
      size: content.length,
      extension: toText(extension)
    };

    await pool.query(
      `INSERT INTO stored_files (id, filename, original_name, content_type, folder, extension, size, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        fileId,
        entry.filename,
        entry.originalName,
        entry.mimeType,
        toText(folder || "applications"),
        entry.extension,
        entry.size,
        content
      ]
    );

    return entry;
  }

  async function openStoredFile(fileId) {
    const normalizedId = toText(fileId).trim();
    if (!normalizedId) {
      return null;
    }

    const { rows } = await pool.query(
      "SELECT filename, content_type, size, content FROM stored_files WHERE id = $1",
      [normalizedId]
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      fileDocument: {
        filename: row.filename,
        contentType: row.content_type,
        length: Number(row.size || 0)
      },
      stream: Readable.from([row.content])
    };
  }

  async function deleteStoredFile(fileId) {
    const normalizedId = toText(fileId).trim();
    if (!normalizedId) {
      return false;
    }

    const result = await pool.query("DELETE FROM stored_files WHERE id = $1", [normalizedId]);
    return result.rowCount > 0;
  }

  async function queuePendingSms(sms) {
    const timestamp = new Date().toISOString();
    const record = {
      _id: toText(sms.id || crypto.randomUUID()),
      to: toText(sms.to).trim(),
      message: toText(sms.message).trim(),
      applicationId: toText(sms.applicationId).trim(),
      status: "pending",
      queuedAt: timestamp,
      updatedAt: timestamp
    };

    await pool.query(
      `INSERT INTO pending_sms (id, recipient, message, application_id, status, queued_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record._id,
        record.to,
        record.message,
        record.applicationId,
        record.status,
        record.queuedAt,
        record.updatedAt
      ]
    );

    return record;
  }

  async function getPendingSmsList() {
    const { rows } = await pool.query(
      `SELECT id, recipient, message, application_id, status, queued_at, updated_at
       FROM pending_sms
       WHERE status = 'pending'
       ORDER BY queued_at ASC`
    );

    return rows.map((row) => ({
      _id: row.id,
      to: row.recipient,
      message: row.message,
      applicationId: row.application_id,
      status: row.status,
      queuedAt: row.queued_at,
      updatedAt: row.updated_at
    }));
  }

  async function deletePendingSms(id) {
    await pool.query("DELETE FROM pending_sms WHERE id = $1", [toText(id)]);
  }

  async function initializeDefaults() {
    const [settingsResult, adminCountResult] = await Promise.all([
      pool.query("SELECT 1 FROM settings WHERE id = 'portal_settings'"),
      pool.query("SELECT COUNT(*)::int AS count FROM department_admins")
    ]);

    if (!settingsResult.rowCount) {
      await writeSettings(createDefaultSettings());
    }

    if (!adminCountResult.rows[0]?.count) {
      await writeDepartmentAdmins(createDefaultDepartmentAdmins());
    }
  }

  await initializeDefaults();

  // MongoDB removed expired sessions with a TTL index; PostgreSQL needs a sweep.
  pruneExpiredSessions().catch((error) => console.error("Failed to prune sessions:", error));
  const pruneTimer = setInterval(() => {
    pruneExpiredSessions().catch((error) => console.error("Failed to prune sessions:", error));
  }, SESSION_PRUNE_INTERVAL_MS);
  pruneTimer.unref();

  async function close() {
    clearInterval(pruneTimer);
    await pool.end();
  }

  return {
    pool,
    databaseName,
    close,
    readSettings,
    writeSettings,
    readDepartmentAdmins,
    writeDepartmentAdmins,
    readApplications,
    writeApplications,
    restoreApplications,
    queuePendingSms,
    getPendingSmsList,
    deletePendingSms,
    readSession,
    writeSession,
    deleteSession,
    pruneExpiredSessions,
    writeStoredFile,
    openStoredFile,
    deleteStoredFile
  };
}

module.exports = {
  createDatabase,
  SCHEMA_SQL
};
