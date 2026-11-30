#!/usr/bin/env node
/*
 * Reset every staff account to DEFAULT_ACCOUNT_PASSWORD and sign everyone out.
 *
 * Covers the HR account, all developer accounts and all department admin
 * accounts. Use it to clean credentials or to recover when locked out, then
 * change each password again in the admin console.
 *
 * Usage (from the app folder, with .env in place):
 *   npm run reset-passwords -- --yes
 */
require("dotenv").config();

const { createDatabase } = require("../database");
const { hashPassword } = require("../passwords");

async function main() {
  if (!process.argv.includes("--yes")) {
    console.log("This resets ALL staff account passwords to DEFAULT_ACCOUNT_PASSWORD and signs everyone out.");
    console.log("Run again with --yes to continue:  npm run reset-passwords -- --yes");
    process.exit(1);
  }

  const defaultPassword = (process.env.DEFAULT_ACCOUNT_PASSWORD || "").toString();
  if (defaultPassword.length < 8) {
    throw new Error("Set DEFAULT_ACCOUNT_PASSWORD in .env (at least 8 characters) first.");
  }

  const notInitialized = () => {
    throw new Error("The database has not been set up yet. Start the app once first.");
  };
  const db = await createDatabase({
    createDefaultSettings: notInitialized,
    createDefaultDepartmentAdmins: notInitialized
  });

  try {
    const timestamp = new Date().toISOString();

    const admins = await db.readDepartmentAdmins();
    await db.writeDepartmentAdmins(admins.map((admin) => ({
      ...admin,
      password: hashPassword(defaultPassword),
      updatedAt: timestamp
    })));
    console.log(`Department/HR admin accounts reset: ${admins.length}`);

    const settings = await db.readSettings();
    settings.hrAccount = {
      ...(settings.hrAccount || {}),
      username: settings.hrAccount?.username || process.env.HR_USERNAME || "hr_admin",
      password: hashPassword(defaultPassword),
      updatedAt: timestamp
    };
    const developers = Array.isArray(settings.developerAccounts) ? settings.developerAccounts : [];
    if (developers.length) {
      settings.developerAccounts = developers.map((dev) => ({
        ...dev,
        password: hashPassword(defaultPassword),
        updatedAt: timestamp
      }));
    }
    settings.updatedAt = timestamp;
    await db.writeSettings(settings);
    console.log(`Main HR account reset: ${settings.hrAccount.username}`);
    console.log(`Developer accounts reset: ${developers.length}`);

    const { rowCount } = await db.pool.query("DELETE FROM sessions");
    console.log(`Signed out sessions: ${rowCount}`);
    console.log("Done. Log in with DEFAULT_ACCOUNT_PASSWORD and change each password in the admin console.");
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error("Password reset failed:", error.message);
  process.exit(1);
});
