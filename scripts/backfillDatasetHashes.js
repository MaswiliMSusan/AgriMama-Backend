
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const DATA_DIR = path.resolve("data/agri-knowledge");
const MANIFEST_PATH = path.join(
  DATA_DIR,
  "ingested-manifest.json"
);

function calculateHash(buffer) {
  return createHash("sha256")
    .update(buffer)
    .digest("hex");
}

async function backfillHashes() {
  console.log("Starting dataset hash backfill...");

  const rawManifest = await fs.readFile(
    MANIFEST_PATH,
    "utf8"
  );

  const manifest = JSON.parse(rawManifest);

  if (!Array.isArray(manifest.history)) {
    manifest.history = [];
  }

  let updated = 0;
  let skipped = 0;
  let missing = 0;

  for (const [filename, details] of Object.entries(manifest)) {
    if (
      filename === "history" ||
      !details ||
      typeof details !== "object"
    ) {
      continue;
    }

    // Only backfill completed ingestions.
    if (details.status !== "completed") {
      skipped++;
      continue;
    }

    // Do not overwrite an existing hash.
    if (details.sha256) {
      skipped++;
      continue;
    }

    // Only accept simple filenames within the data directory.
    if (path.basename(filename) !== filename) {
      console.log(`Skipped unsafe filename: ${filename}`);
      skipped++;
      continue;
    }

    const filePath = path.join(DATA_DIR, filename);

    let buffer;

    try {
      buffer = await fs.readFile(filePath);
    } catch (error) {
      if (error.code === "ENOENT") {
        console.log(`Original file not found: ${filename}`);
        missing++;
        continue;
      }

      throw error;
    }

    const sha256 = calculateHash(buffer);

    // Update the latest dataset record.
    details.sha256 = sha256;

    // Update only the matching historical ingestion.
    // Do not assign today's file hash to older versions.
    if (details.ingestionId) {
      const historyRecord = manifest.history.find(
        (item) =>
          item.ingestionId === details.ingestionId
      );

      if (historyRecord) {
        historyRecord.sha256 = sha256;
      }
    }

    updated++;

    console.log(`Updated: ${filename}`);
    console.log(`SHA-256: ${sha256}`);
  }

  if (updated === 0) {
    console.log("No records needed updating.");
    console.log({ updated, skipped, missing });
    return;
  }

  // Create a backup before changing the manifest.
  const backupPath = `${MANIFEST_PATH}.backup-${Date.now()}`;

  await fs.copyFile(MANIFEST_PATH, backupPath);

  const tempPath = `${MANIFEST_PATH}.backfill.tmp`;

  await fs.writeFile(
    tempPath,
    JSON.stringify(manifest, null, 2),
    "utf8"
  );

  await fs.rename(tempPath, MANIFEST_PATH);

  console.log("\nBackfill completed successfully.");
  console.log({
    updated,
    skipped,
    missing,
    backupPath,
  });
}

backfillHashes().catch((error) => {
  console.error("Dataset hash backfill failed:", error);
  process.exitCode = 1;
});
