/**
 * Re-encrypts stored Twilio credentials from OBP_CREDENTIALS_PREVIOUS_KEYS
 * to the current primary OBP_CREDENTIALS_KEY in a single atomic transaction.
 *
 * Usage:
 *   1. Keep the old key(s) in OBP_CREDENTIALS_PREVIOUS_KEYS="v1:<old-hex>"
 *   2. Set the new primary key in OBP_CREDENTIALS_KEY="v2:<new-hex>"
 *   3. Run: npm run credentials:rotate
 *   4. Restart app and worker, verify Diagnostics, then remove OBP_CREDENTIALS_PREVIOUS_KEYS.
 */
import { eq } from "drizzle-orm";
import { installationTelecomConfig } from "../db/schema";
import { getDb } from "../lib/db";
import {
  decryptCredential,
  encryptCredential,
  getCredentialVaultStatus,
  getPrimaryKeyVersion,
} from "../lib/security/credential-vault";

async function main() {
  const status = getCredentialVaultStatus();
  if (!status.configured) {
    throw new Error(status.errorMessage ?? "OBP_CREDENTIALS_KEY is missing or invalid.");
  }
  const targetVersion = getPrimaryKeyVersion();
  const db = await getDb();
  const [row] = await db
    .select()
    .from(installationTelecomConfig)
    .where(eq(installationTelecomConfig.id, 1))
    .limit(1);

  if (!row) {
    console.log("No app-managed Twilio credentials found. Nothing to rotate.");
    return;
  }

  const updates: Partial<typeof installationTelecomConfig.$inferInsert> = {
    keyVersion: targetVersion,
    updatedAt: new Date(),
  };

  if (row.encryptedAuthToken) {
    const plain = decryptCredential(row.encryptedAuthToken, "auth_token");
    updates.encryptedAuthToken = encryptCredential(plain, "auth_token").ciphertext;
  }
  if (row.encryptedApiKeySecret) {
    const plain = decryptCredential(row.encryptedApiKeySecret, "api_key_secret");
    updates.encryptedApiKeySecret = encryptCredential(plain, "api_key_secret").ciphertext;
  }
  if (row.encryptedVoiceApiKeySecret) {
    const plain = decryptCredential(row.encryptedVoiceApiKeySecret, "voice_api_key_secret");
    updates.encryptedVoiceApiKeySecret = encryptCredential(plain, "voice_api_key_secret").ciphertext;
  }

  await db
    .update(installationTelecomConfig)
    .set(updates)
    .where(eq(installationTelecomConfig.id, 1));

  console.log(`Rotated stored credentials to encryption key version v${targetVersion}.`);
}

main().catch((error) => {
  console.error("Key rotation failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
