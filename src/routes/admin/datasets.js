
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

import { authenticate } from "../../middleware/authenticate.js";
import { ingestAgriMamaDocument } from "../../services/ai/knowledgeIngest.js";

const DATA_DIR = path.resolve("data/agri-knowledge");
const MANIFEST_PATH = path.join(DATA_DIR, "ingested-manifest.json");

const SUPPORTED_TYPES = {
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

function isRestricted(filename) {
  return /kalro.*restricted|restricted.*review.only/i.test(filename);
}

function calculateFileHash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function loadManifest() {
  try {
    return JSON.parse(await fs.readFile(MANIFEST_PATH, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function saveManifest(manifest) {
  await fs.mkdir(DATA_DIR, { recursive: true });

  const tempPath = `${MANIFEST_PATH}.tmp`;

  await fs.writeFile(
    tempPath,
    JSON.stringify(manifest, null, 2),
    "utf8"
  );

  await fs.rename(tempPath, MANIFEST_PATH);
}

function getUploader(user) {
  return {
    id: user?.id || user?.userId || null,
    name: user?.name || null,
    email: user?.email || null,
  };
}

function getDatasetRecords(manifest) {
  return Object.entries(manifest)
    .filter(
      ([key, value]) =>
        key !== "history" &&
        value &&
        typeof value === "object"
    )
    .map(([filename, details]) => ({
      filename,
      ...details,
    }));
}

function sortByDate(records) {
  return records.sort(
    (a, b) =>
      new Date(
        b.checkedAt || b.ingestedAt || b.uploadedAt || 0
      ) -
      new Date(
        a.checkedAt || a.ingestedAt || a.uploadedAt || 0
      )
  );
}

// Callback-style Fastify hook.
function requireAdmin(request, reply, done) {
  request.log.info(
    { role: request.authUser?.role },
    "UPLOAD: Checking administrator role"
  );

  if (request.authUser?.role !== "admin") {
    const error = new Error("Administrator access is required.");
    error.statusCode = 403;
    return done(error);
  }

  done();
}

function findDuplicate(manifest, fileHash) {
  const history = Array.isArray(manifest.history)
    ? manifest.history
    : [];

  // Include the latest filename records for compatibility
  // with existing manifest entries.
  const latestRecords = getDatasetRecords(manifest);

  const records = [...history, ...latestRecords];

  return records.find(
    (record) =>
      record.sha256 === fileHash &&
      ["completed", "pending"].includes(record.status)
  );
}

export default async function adminDatasetRoutes(app) {
  // All endpoints require authentication.
  app.addHook("preHandler", authenticate);

  // GET /api/admin/datasets
  app.get("/", async (request, reply) => {
    try {
      const manifest = await loadManifest();
      const datasets = sortByDate(getDatasetRecords(manifest));

      return {
        success: true,
        total: datasets.length,
        datasets,
      };
    } catch (error) {
      request.log.error(
        { err: error },
        "DATASETS: Could not load manifest"
      );

      return reply.code(500).send({
        success: false,
        message: "Could not load datasets.",
      });
    }
  });

  // GET /api/admin/datasets/history
  app.get("/history", async (request, reply) => {
    try {
      const manifest = await loadManifest();

      const history = Array.isArray(manifest.history)
        ? manifest.history
        : getDatasetRecords(manifest);

      return {
        success: true,
        total: history.length,
        history: sortByDate([...history]),
      };
    } catch (error) {
      request.log.error(
        { err: error },
        "DATASETS: Could not load history"
      );

      return reply.code(500).send({
        success: false,
        message: "Could not load ingestion history.",
      });
    }
  });

  // POST /api/admin/datasets/upload
  // Administrator-only upload.
  app.post(
    "/upload",
    {
      preHandler: requireAdmin,
    },
    async (request, reply) => {
      let historyRecord = null;
      let filename = null;

      try {
        request.log.info("UPLOAD: Handler started");

        const file = await request.file();

        if (!file) {
          return reply.code(400).send({
            success: false,
            message: "Please select a dataset file.",
          });
        }

        filename = path.basename(
          file.filename.replace(/\\/g, "/")
        );

        const extension = path.extname(filename).toLowerCase();
        const contentType = SUPPORTED_TYPES[extension];

        if (!contentType) {
          return reply.code(415).send({
            success: false,
            message: "Unsupported file type. Upload CSV, TXT or MD files.",
          });
        }

        if (isRestricted(filename)) {
          return reply.code(403).send({
            success: false,
            message: "Restricted material cannot be ingested.",
          });
        }

        const buffer = await file.toBuffer();
        const content = buffer.toString("utf8");

        if (!content.trim()) {
          return reply.code(400).send({
            success: false,
            message: "File is empty.",
          });
        }

        // Calculate SHA-256 fingerprint of the uploaded content.
        const fileHash = calculateFileHash(buffer);

        request.log.info(
          { filename, sha256: fileHash },
          "UPLOAD: File fingerprint calculated"
        );

        // Check existing ingestion records before sending to AI Sandbox.
        const manifest = await loadManifest();

        const duplicate = findDuplicate(manifest, fileHash);

        if (duplicate) {
          const isCompleted = duplicate.status === "completed";

          request.log.warn(
            {
              filename,
              existingFilename: duplicate.filename,
              ingestionId: duplicate.ingestionId,
              status: duplicate.status,
            },
            "UPLOAD: Duplicate dataset detected"
          );

          return reply.code(409).send({
            success: false,
            duplicate: true,
            message: isCompleted
              ? "This dataset has already been ingested."
              : "An identical dataset is currently being ingested.",
            existingDataset: {
              filename: duplicate.filename,
              ingestionId: duplicate.ingestionId || null,
              status: duplicate.status,
              uploadedAt: duplicate.uploadedAt || null,
            },
          });
        }

        const now = new Date().toISOString();
        const ingestionId = randomUUID();

        historyRecord = {
          ingestionId,
          filename,
          sha256: fileHash,
          status: "pending",
          uploadedAt: now,
          uploader: getUploader(request.authUser),
          fileSize: buffer.length,
          contentType,
        };

        // Save pending attempt before calling AI Sandbox.
        if (!Array.isArray(manifest.history)) {
          manifest.history = [];
        }

        manifest.history.unshift(historyRecord);

        manifest[filename] = {
          ...historyRecord,
          checkedAt: now,
        };

        await saveManifest(manifest);

        request.log.info(
          { filename, ingestionId },
          "UPLOAD: Sending dataset to AI Sandbox"
        );

        const result = await ingestAgriMamaDocument({
          filename,
          content,
          contentType,
        });

        request.log.info(
          { status: result.status, id: result.id },
          "UPLOAD: AI Sandbox responded"
        );

        const completedAt = new Date().toISOString();

        const completedRecord = {
          ...historyRecord,
          status: result.status || "pending",
          checkedAt: completedAt,
          ingestedAt:
            result.status === "completed"
              ? completedAt
              : null,
          aiSandboxId: result.id || null,
          vectorStoreId: result.vector_store_id || null,
          fileId: result.file_id || null,
          ingestionResult: result,
        };

        const updatedManifest = await loadManifest();

        if (!Array.isArray(updatedManifest.history)) {
          updatedManifest.history = [];
        }

        const historyIndex = updatedManifest.history.findIndex(
          (item) => item.ingestionId === ingestionId
        );

        if (historyIndex >= 0) {
          updatedManifest.history[historyIndex] = completedRecord;
        } else {
          updatedManifest.history.unshift(completedRecord);
        }

        updatedManifest[filename] = completedRecord;

        await saveManifest(updatedManifest);

        const success = result.status === "completed";

        return reply.code(success ? 201 : 502).send({
          success,
          message: success
            ? "Dataset ingested successfully."
            : "Dataset ingestion did not complete.",
          dataset: completedRecord,
        });
      } catch (error) {
        request.log.error(
          { err: error, filename },
          "UPLOAD: Ingestion failed"
        );

        if (historyRecord) {
          try {
            const manifest = await loadManifest();
            const failedAt = new Date().toISOString();

            const failedRecord = {
              ...historyRecord,
              status: "failed",
              checkedAt: failedAt,
              error: error.message,
            };

            if (!Array.isArray(manifest.history)) {
              manifest.history = [];
            }

            const historyIndex = manifest.history.findIndex(
              (item) =>
                item.ingestionId === historyRecord.ingestionId
            );

            if (historyIndex >= 0) {
              manifest.history[historyIndex] = failedRecord;
            } else {
              manifest.history.unshift(failedRecord);
            }

            manifest[filename] = failedRecord;

            await saveManifest(manifest);
          } catch (manifestError) {
            request.log.error(
              { err: manifestError },
              "UPLOAD: Could not save failed ingestion status"
            );
          }
        }

        return reply.code(error.statusCode || 500).send({
          success: false,
          message: "Dataset ingestion failed.",
          error: error.message,
        });
      }
    }
  );
}
