
import { Op } from "sequelize";

import { CropCycle, Farm, Farmer } from "../../models/index.js";
import { authenticate } from "../../middleware/authenticate.js";

const STAFF_ROLES = ["admin", "staff"];
const ALLOWED_STATUSES = ["active", "completed"];

async function adminCropCycleRoutes(fastify) {
  // GET /api/admin/crop-cycles
  // List and search all crop cycles
  fastify.get(
    "/",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        // Use the authenticated user provided by authenticate middleware
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access crop cycles.",
          });
        }

        const {
          search = "",
          status = "",
          crop = "",
          page = "1",
          limit = "20",
        } = request.query;

        const searchTerm = String(search).trim();
        const statusFilter = String(status).trim();
        const cropFilter = String(crop).trim();

        const pageNumber = Number(page);
        const pageSize = Number(limit);

        if (
          !Number.isInteger(pageNumber) ||
          pageNumber < 1 ||
          !Number.isInteger(pageSize) ||
          pageSize < 1 ||
          pageSize > 100
        ) {
          return reply.code(400).send({
            success: false,
            message: "Invalid pagination parameters.",
          });
        }

        if (
          statusFilter &&
          !ALLOWED_STATUSES.includes(statusFilter)
        ) {
          return reply.code(400).send({
            success: false,
            message: "Invalid crop cycle status.",
          });
        }

        const where = {};

        if (statusFilter) {
          where.status = statusFilter;
        }

        if (cropFilter) {
          where.crop = {
            [Op.iLike]: `%${cropFilter}%`,
          };
        }

        const farmInclude = {
          model: Farm,
          as: "farm",
          attributes: ["id", "name", "farmerId"],
          required: Boolean(searchTerm),
          include: [
            {
              model: Farmer,
              as: "farmer",
              attributes: [
                "id",
                "name",
                "phone",
                "preferredLanguage",
              ],
              required: Boolean(searchTerm),
            },
          ],
        };

        if (searchTerm) {
          const term = `%${searchTerm}%`;

          where[Op.or] = [
            { "$farm.name$": { [Op.iLike]: term } },
            { "$farm->farmer.name$": { [Op.iLike]: term } },
            { "$farm->farmer.phone$": { [Op.iLike]: term } },
          ];
        }

        const offset = (pageNumber - 1) * pageSize;

        const { count, rows } = await CropCycle.findAndCountAll({
          where,
          include: [farmInclude],
          order: [
            ["plantingDate", "DESC"],
            ["createdAt", "DESC"],
          ],
          limit: pageSize,
          offset,
          distinct: true,
        });

        // Calculate overall status counts, independent of filters
        const summaryRows = await CropCycle.findAll({
          attributes: [
            "status",
            [
              CropCycle.sequelize.fn(
                "COUNT",
                CropCycle.sequelize.col("id")
              ),
              "count",
            ],
          ],
          group: ["status"],
          raw: true,
        });

        const summaryCounts = {
          active: 0,
          completed: 0,
        };

        for (const item of summaryRows) {
          if (Object.prototype.hasOwnProperty.call(summaryCounts, item.status)) {
            summaryCounts[item.status] = Number(item.count);
          }
        }

        return reply.send({
          success: true,
          pagination: {
            total: count,
            page: pageNumber,
            limit: pageSize,
            totalPages: Math.ceil(count / pageSize),
          },
          summary: {
            totalCropCycles:
              summaryCounts.active + summaryCounts.completed,
            active: summaryCounts.active,
            completed: summaryCounts.completed,
          },
          filters: {
            search: searchTerm,
            status: statusFilter,
            crop: cropFilter,
          },
          cropCycles: rows,
        });
      } catch (error) {
        fastify.log.error(
          error,
          "Failed to retrieve admin crop cycles"
        );

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve crop cycles.",
        });
      }
    }
  );

  // GET /api/admin/crop-cycles/:id
  // Retrieve one crop cycle with its farm and farmer details
  fastify.get(
    "/:id",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access crop cycles.",
          });
        }

        const { id } = request.params;

        const cropCycle = await CropCycle.findByPk(id, {
          include: [
            {
              model: Farm,
              as: "farm",
              attributes: [
                "id",
                "name",
                "farmerId",
                "sizeAcres",
                "latitude",
                "longitude",
              ],
              include: [
                {
                  model: Farmer,
                  as: "farmer",
                  attributes: [
                    "id",
                    "name",
                    "phone",
                    "preferredLanguage",
                  ],
                },
              ],
            },
          ],
        });

        if (!cropCycle) {
          return reply.code(404).send({
            success: false,
            message: "Crop cycle not found.",
          });
        }

        return reply.send({
          success: true,
          cropCycle,
        });
      } catch (error) {
        fastify.log.error(
          error,
          "Failed to retrieve crop cycle"
        );

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve crop cycle.",
        });
      }
    }
  );
}

export default adminCropCycleRoutes;
