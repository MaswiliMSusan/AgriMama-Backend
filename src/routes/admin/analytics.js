
import { Op } from "sequelize";

import sequelize from "../../config/database.js";
import {
  Farmer,
  Farm,
  CropCycle,
  FarmerObservation,
} from "../../models/index.js";

import { authenticate } from "../../middleware/authenticate.js";

const STAFF_ROLES = ["admin", "staff"];

function parseDateRange(query) {
  const { from, to } = query;

  const isValidDate = (value) =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) &&
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;

  if ((from && !isValidDate(from)) || (to && !isValidDate(to))) {
    return { error: "Dates must use the YYYY-MM-DD format." };
  }

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const defaultTo = today.toISOString().slice(0, 10);
  const defaultFromDate = new Date(today);
  defaultFromDate.setUTCDate(defaultFromDate.getUTCDate() - 29);
  const defaultFrom = defaultFromDate.toISOString().slice(0, 10);

  const start = from || defaultFrom;
  const end = to || defaultTo;

  if (start > end) {
    return { error: "'from' date must be on or before the 'to' date." };
  }

  const startDate = new Date(`${start}T00:00:00.000Z`);
  const endExclusive = new Date(`${end}T00:00:00.000Z`);
  endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

  const dayCount = Math.round(
    (endExclusive.getTime() - startDate.getTime()) / 86400000
  );

  if (dayCount > 366) {
    return { error: "Please select a date range of 366 days or fewer." };
  }

  return {
    from: start,
    to: end,
    startDate,
    endExclusive,
    dayCount,
  };
}

function normalizeGroupedRows(rows, key) {
  return rows.map((row) => ({
    [key]: row[key] || "Unknown",
    total: Number(row.total || 0),
  }));
}

async function adminAnalyticsRoutes(fastify) {
  // GET /api/admin/analytics/overview
  fastify.get(
    "/overview",
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access analytics.",
          });
        }

        const range = parseDateRange(request.query);

        if (range.error) {
          return reply.code(400).send({
            success: false,
            message: range.error,
          });
        }

        const dateWhere = {
          [Op.gte]: range.startDate,
          [Op.lt]: range.endExclusive,
        };

        const [
          totalFarmers,
          newFarmers,
          totalFarms,
          acreageResult,
          totalCropCycles,
          activeCropCycles,
          totalObservations,
          periodObservations,
          farmerRegistrations,
          observationTrends,
          cropDistribution,
          observationCategories,
          observationSources,
          observationLanguages,
        ] = await Promise.all([
          Farmer.count(),

          Farmer.count({
            where: { createdAt: dateWhere },
          }),

          Farm.count(),

          Farm.sum("sizeAcres"),

          CropCycle.count(),

          CropCycle.count({
            where: { status: "active" },
          }),

          FarmerObservation.count(),

          FarmerObservation.count({
            where: { observedAt: dateWhere },
          }),

          Farmer.findAll({
            attributes: [
              [sequelize.fn("DATE", sequelize.col("created_at")), "date"],
              [sequelize.fn("COUNT", sequelize.col("id")), "total"],
            ],
            where: { createdAt: dateWhere },
            group: [sequelize.fn("DATE", sequelize.col("created_at"))],
            order: [
              [sequelize.fn("DATE", sequelize.col("created_at")), "ASC"],
            ],
            raw: true,
          }),

          FarmerObservation.findAll({
            attributes: [
              [sequelize.fn("DATE", sequelize.col("observed_at")), "date"],
              [sequelize.fn("COUNT", sequelize.col("id")), "total"],
            ],
            where: { observedAt: dateWhere },
            group: [sequelize.fn("DATE", sequelize.col("observed_at"))],
            order: [
              [sequelize.fn("DATE", sequelize.col("observed_at")), "ASC"],
            ],
            raw: true,
          }),

          CropCycle.findAll({
            attributes: [
              "crop",
              [sequelize.fn("COUNT", sequelize.col("CropCycle.id")), "total"],
            ],
            group: ["crop"],
            order: [
              [sequelize.fn("COUNT", sequelize.col("CropCycle.id")), "DESC"],
            ],
            raw: true,
          }),

          FarmerObservation.findAll({
            attributes: [
              "category",
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "total",
              ],
            ],
            where: { observedAt: dateWhere },
            group: ["category"],
            order: [
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "DESC",
              ],
            ],
            raw: true,
          }),

          FarmerObservation.findAll({
            attributes: [
              "source",
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "total",
              ],
            ],
            where: { observedAt: dateWhere },
            group: ["source"],
            order: [
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "DESC",
              ],
            ],
            raw: true,
          }),

          FarmerObservation.findAll({
            attributes: [
              "language",
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "total",
              ],
            ],
            where: {
              observedAt: dateWhere,
              language: {
                [Op.not]: null,
                [Op.ne]: "",
              },
            },
            group: ["language"],
            order: [
              [
                sequelize.fn("COUNT", sequelize.col("FarmerObservation.id")),
                "DESC",
              ],
            ],
            raw: true,
          }),
        ]);

        const registrationMap = new Map(
          farmerRegistrations.map((row) => [
            String(row.date).slice(0, 10),
            Number(row.total),
          ])
        );

        const observationMap = new Map(
          observationTrends.map((row) => [
            String(row.date).slice(0, 10),
            Number(row.total),
          ])
        );

        const dailyTrends = [];

        for (let index = 0; index < range.dayCount; index += 1) {
          const date = new Date(range.startDate);
          date.setUTCDate(date.getUTCDate() + index);

          const dateKey = date.toISOString().slice(0, 10);

          dailyTrends.push({
            date: dateKey,
            farmerRegistrations: registrationMap.get(dateKey) || 0,
            observations: observationMap.get(dateKey) || 0,
          });
        }

        return reply.send({
          success: true,

          period: {
            from: range.from,
            to: range.to,
            days: range.dayCount,
          },

          summary: {
            totalFarmers,
            newFarmers,
            totalFarms,
            totalAcreageAcres: Number(acreageResult || 0),
            totalCropCycles,
            activeCropCycles,
            totalObservations,
            observationsInPeriod: periodObservations,
          },

          trends: dailyTrends,

          distributions: {
            crops: normalizeGroupedRows(cropDistribution, "crop"),
            observationCategories: normalizeGroupedRows(
              observationCategories,
              "category"
            ),
            observationSources: normalizeGroupedRows(
              observationSources,
              "source"
            ),
            observationLanguages: normalizeGroupedRows(
              observationLanguages,
              "language"
            ),
          },
        });
      } catch (error) {
        fastify.log.error(error, "Failed to load admin analytics");

        return reply.code(500).send({
          success: false,
          message: "Unable to load analytics.",
        });
      }
    }
  );
}

export default adminAnalyticsRoutes;
