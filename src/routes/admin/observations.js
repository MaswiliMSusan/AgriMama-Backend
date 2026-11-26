
import { Op } from "sequelize";
import FarmerObservation from "../../models/farmerObservation.js";
import Farmer from "../../models/farmer.js";
import Farm from "../../models/farm.js";
import CropCycle from "../../models/cropCycle.js";
import { authenticate } from "../../middleware/authenticate.js";

const STAFF_ROLES = ["admin", "staff"];

export default async function adminObservationRoutes(fastify) {
  // List observations with search, filters and pagination.
  fastify.get(
    "/",
    { preHandler: authenticate },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access observations.",
          });
        }

        const {
          search = "",
          category = "",
          source = "",
          page = "1",
          limit = "20",
        } = request.query || {};

        const currentPage = Math.max(1, parseInt(page, 10) || 1);
        const pageSize = Math.min(
          100,
          Math.max(1, parseInt(limit, 10) || 20)
        );
        const offset = (currentPage - 1) * pageSize;

        const where = {};

        if (category.trim()) {
          where.category = {
            [Op.iLike]: `%${category.trim()}%`,
          };
        }

        if (source.trim()) {
          where.source = source.trim();
        }

        const include = [
          {
            model: Farmer,
            as: "farmer",
            attributes: ["id", "name", "phone"],
            required: false,
          },
          {
            model: Farm,
            as: "farm",
            attributes: ["id", "name"],
            required: false,
          },
          {
            model: CropCycle,
            as: "cropCycle",
            attributes: [
              "id",
              "crop",
              "variety",
              "currentStage",
              "status",
            ],
            required: false,
          },
        ];

        const trimmedSearch = search.trim();

        if (trimmedSearch) {
          where[Op.or] = [
            { category: { [Op.iLike]: `%${trimmedSearch}%` } },
            { observation: { [Op.iLike]: `%${trimmedSearch}%` } },
            { "$farmer.name$": { [Op.iLike]: `%${trimmedSearch}%` } },
            { "$farmer.phone$": { [Op.iLike]: `%${trimmedSearch}%` } },
            { "$farm.name$": { [Op.iLike]: `%${trimmedSearch}%` } },
          ];
        }

        const { count, rows } = await FarmerObservation.findAndCountAll({
          where,
          include,
          order: [["observedAt", "DESC"]],
          limit: pageSize,
          offset,
          distinct: true,
        });

        return {
          success: true,
          observations: rows,
          pagination: {
            total: count,
            page: currentPage,
            limit: pageSize,
            totalPages: Math.ceil(count / pageSize),
          },
        };
      } catch (error) {
        request.log.error(error);

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve observations.",
        });
      }
    }
  );

  // Retrieve one observation with its farmer, farm and crop-cycle details.
  fastify.get(
    "/:id",
    { preHandler: authenticate },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access observations.",
          });
        }

        const { id } = request.params;

        const observation = await FarmerObservation.findByPk(id, {
          include: [
            {
              model: Farmer,
              as: "farmer",
              attributes: ["id", "name", "phone", "preferredLanguage"],
            },
            {
              model: Farm,
              as: "farm",
              attributes: [
                "id",
                "name",
                "sizeAcres",
                "latitude",
                "longitude",
              ],
            },
            {
              model: CropCycle,
              as: "cropCycle",
              attributes: [
                "id",
                "crop",
                "variety",
                "plantingDate",
                "currentStage",
                "status",
              ],
            },
          ],
        });

        if (!observation) {
          return reply.code(404).send({
            success: false,
            message: "Observation not found.",
          });
        }

        return {
          success: true,
          observation,
        };
      } catch (error) {
        request.log.error(error);

        return reply.code(500).send({
          success: false,
          message: "Failed to retrieve observation details.",
        });
      }
    }
  );
}
