const crypto = require("crypto");

const PASSWORD_HASH_PREFIX = "scrypt";

function isPasswordHash(value) {
  return (value || "").toString().startsWith(`${PASSWORD_HASH_PREFIX}$`);
}

function hashPassword(value) {
  const plain = (value || "").toString();
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = crypto.scryptSync(plain, salt, 64).toString("hex");
  return `${PASSWORD_HASH_PREFIX}$${salt}$${derivedKey}`;
}

function verifyPassword(plainText, storedValue) {
  const plain = (plainText || "").toString();
  const stored = (storedValue || "").toString();

  if (!stored) {
    return false;
  }

  if (!isPasswordHash(stored)) {
    return plain === stored;
  }

  const [, salt, expectedHex] = stored.split("$");
  if (!salt || !expectedHex) {
    return false;
  }

  const actualHex = crypto.scryptSync(plain, salt, 64).toString("hex");
  const expectedBuffer = Buffer.from(expectedHex, "hex");
  const actualBuffer = Buffer.from(actualHex, "hex");

  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

module.exports = {
  PASSWORD_HASH_PREFIX,
  isPasswordHash,
  hashPassword,
  verifyPassword
};
