import crypto from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/i;

export const CURRENT_KEY_VERSION = 1;

export const parseEncryptionKey = (rawKey) => {
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    throw new Error("CREDENTIALS_ENCRYPTION_KEY is missing");
  }

  const trimmed = rawKey.trim();

  if (HEX_64_PATTERN.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 32) {
    return decoded;
  }

  throw new Error(
    "CREDENTIALS_ENCRYPTION_KEY must be a 32-byte key (64-char hex or base64)"
  );
};

export const encryptSecretObject = (data, key, keyVersion = CURRENT_KEY_VERSION) => {
  const keyBuf = Buffer.isBuffer(key) ? key : parseEncryptionKey(key);
  if (keyBuf.length !== 32) {
    throw new Error("Encryption key must be exactly 32 bytes");
  }

  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuf, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES
  });

  const plaintext = JSON.stringify(data);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final()
  ]);
  const authTag = cipher.getAuthTag();

  return {
    encryptedData: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyVersion
  };
};

export const decryptSecretObject = ({ encryptedData, iv, authTag }, key) => {
  const keyBuf = Buffer.isBuffer(key) ? key : parseEncryptionKey(key);
  if (keyBuf.length !== 32) {
    throw new Error("Encryption key must be exactly 32 bytes");
  }

  const ivBuf = Buffer.from(iv, "base64");
  const authTagBuf = Buffer.from(authTag, "base64");
  const cipherBuf = Buffer.from(encryptedData, "base64");

  if (ivBuf.length !== IV_LENGTH_BYTES) {
    throw new Error("Invalid credential IV length");
  }
  if (authTagBuf.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error("Invalid credential auth tag length");
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, keyBuf, ivBuf, {
    authTagLength: AUTH_TAG_LENGTH_BYTES
  });
  decipher.setAuthTag(authTagBuf);

  const decrypted = Buffer.concat([
    decipher.update(cipherBuf),
    decipher.final()
  ]);

  return JSON.parse(decrypted.toString("utf8"));
};
