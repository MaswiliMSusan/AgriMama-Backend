
import { Op } from "sequelize";

import { Farm, Farmer, CropCycle } from "../../models/index.js";
import { authenticate } from "../../middleware/authenticate.js";

const STAFF_ROLES = ["admin", "staff"];

async function adminFarmRoutes(fastify) {
  // --------------------------------------------------
  // GET /api/admin/farms
  // Admin farm directory with search and pagination
  // --------------------------------------------------

  fastify.get(
    "/",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to manage farms.",
          });
        }

        const search = String(request.query.search || "").trim();
        const page = Number(request.query.page || 1);
        const limit = Number(request.query.limit || 20);

        if (
          !Number.isInteger(page) ||
          page < 1 ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100
        ) {
          return reply.code(400).send({
            success: false,
            message: "Invalid pagination parameters.",
          });
        }

        const where = {};

        if (search) {
          where[Op.or] = [
            {
              name: {
                [Op.iLike]: `%${search}%`,
              },
            },
            {
              "$farmer.name$": {
                [Op.iLike]: `%${search}%`,
              },
            },
            {
              "$farmer.phone$": {
                [Op.iLike]: `%${search}%`,
              },
            },
          ];
        }

        const offset = (page - 1) * limit;

        const { count, rows } = await Farm.findAndCountAll({
          where,
          attributes: [
            "id",
            "farmerId",
            "name",
            "sizeAcres",
            "latitude",
            "longitude",
            "locationAccuracyMeters",
            "createdAt",
            "updatedAt",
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
              required: true,
            },
            {
              model: CropCycle,
              as: "cropCycles",
              attributes: [
                "id",
                "crop",
                "variety",
                "plantingDate",
                "currentStage",
                "status",
              ],
              separate: true,
              order: [["createdAt", "DESC"]],
            },
          ],
          order: [["createdAt", "DESC"]],
          limit,
          offset,
          distinct: true,
        });

        const farms = rows.map((farm) => {
          const data = farm.toJSON();

          return {
            ...data,
            cropCycleCount: data.cropCycles?.length || 0,
          };
        });

        return reply.send({
          success: true,
          pagination: {
            total: count,
            page,
            limit,
            totalPages: Math.ceil(count / limit),
          },
          filters: {
            search,
          },
          farms,
        });
      } catch (error) {
        fastify.log.error(error, "Failed to retrieve admin farm directory");

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve farms.",
        });
      }
    }
  );

  // --------------------------------------------------
  // GET /api/admin/farms/:id
  // Individual farm profile with farmer and crop cycles
  // --------------------------------------------------

  fastify.get(
    "/:id",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to view farm profiles.",
          });
        }

        const farm = await Farm.findByPk(request.params.id, {
          attributes: [
            "id",
            "farmerId",
            "name",
            "sizeAcres",
            "latitude",
            "longitude",
            "locationAccuracyMeters",
            "createdAt",
            "updatedAt",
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
            {
              model: CropCycle,
              as: "cropCycles",
              attributes: [
                "id",
                "crop",
                "variety",
                "plantingDate",
                "currentStage",
                "status",
                "createdAt",
              ],
              order: [["createdAt", "DESC"]],
            },
          ],
        });

        if (!farm) {
          return reply.code(404).send({
            success: false,
            message: "Farm not found.",
          });
        }

        return reply.send({
          success: true,
          farm,
        });
      } catch (error) {
        fastify.log.error(error, "Failed to retrieve farm profile");

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve farm profile.",
        });
      }
    }
  );
}

export default adminFarmRoutes;
