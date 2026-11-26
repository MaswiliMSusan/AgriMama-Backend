
import { Op, fn, col } from "sequelize";

import { Farmer, Farm, CropCycle, User } from "../../models/index.js";
import { authenticate } from "../../middleware/authenticate.js";



const STAFF_ROLES = ["admin", "staff"];

const LANGUAGE_FILTERS = {
    english: ["english", "en"],
    kiswahili: ["kiswahili", "sw"],
    dholuo: ["dholuo", "luo"],
};

async function adminFarmerRoutes(fastify) {
    // --------------------------------------------------
    // GET /api/admin/farmers
    // Farmer directory with search, filters and pagination
    // --------------------------------------------------
   
    
  // --------------------------------------------------
  // POST /api/admin/farmers
  // Create a farmer from the admin dashboard
  // --------------------------------------------------

  fastify.post(
    "/",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to create farmers.",
          });
        }

        const {
          name,
          phone,
          preferredLanguage = "dholuo",
        } = request.body || {};

        if (
          typeof name !== "string" ||
          !name.trim() ||
          typeof phone !== "string" ||
          !phone.trim()
        ) {
          return reply.code(400).send({
            success: false,
            message: "Farmer name and phone number are required.",
          });
        }

        const languageAliases = {
          english: "english",
          en: "english",
          kiswahili: "kiswahili",
          sw: "kiswahili",
          dholuo: "dholuo",
          luo: "dholuo",
        };

        if (
          typeof preferredLanguage !== "string" ||
          !preferredLanguage.trim()
        ) {
          return reply.code(400).send({
            success: false,
            message: "A valid preferred language is required.",
          });
        }

        const normalizedLanguage =
          languageAliases[preferredLanguage.trim().toLowerCase()];

        if (!normalizedLanguage) {
          return reply.code(400).send({
            success: false,
            message: "Preferred language must be English, Kiswahili or Dholuo.",
          });
        }

        const normalizedPhone = phone.trim().replace(/\s+/g, "");

        if (!/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
          return reply.code(400).send({
            success: false,
            message: "Enter a valid phone number with country code.",
          });
        }

        const existingFarmer = await Farmer.findOne({
          where: { phone: normalizedPhone },
        });

        if (existingFarmer) {
          return reply.code(409).send({
            success: false,
            message: "A farmer with this phone number already exists.",
          });
        }

        const farmer = await Farmer.create({
          name: name.trim(),
          phone: normalizedPhone,
          preferredLanguage: normalizedLanguage,
          consentStatus: false,
          consentAt: null,
        });

        return reply.code(201).send({
          success: true,
          message: "Farmer created successfully.",
          farmer,
        });
      } catch (error) {
        fastify.log.error(error, "Failed to create farmer");

        if (error.name === "SequelizeUniqueConstraintError") {
          return reply.code(409).send({
            success: false,
            message: "A farmer with this phone number already exists.",
          });
        }

        return reply.code(500).send({
          success: false,
          message: "Failed to create farmer.",
        });
      }
    }
  );


    fastify.get(
        "/",
        {
            preHandler: [authenticate],
        },
        async (request, reply) => {
            try {
                if (!STAFF_ROLES.includes(request.authUser.role)) {
                    return reply.code(403).send({
                        success: false,
                        message: "You are not authorized to manage farmers.",
                    });
                }

                const {
                    search = "",
                    language,
                    consent,
                } = request.query;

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

                // Search farmer name or phone number
                if (search.trim()) {
                    where[Op.or] = [
                        {
                            name: {
                                [Op.iLike]: `%${search.trim()}%`,
                            },
                        },
                        {
                            phone: {
                                [Op.iLike]: `%${search.trim()}%`,
                            },
                        },
                    ];
                }

                // Filter by preferred language
                if (language) {
                    const normalizedLanguage = language.toLowerCase();

                    const languageValues = LANGUAGE_FILTERS[normalizedLanguage];

                    if (!languageValues) {
                        return reply.code(400).send({
                            success: false,
                            message: "Unsupported language filter.",
                        });
                    }

                    where.preferredLanguage = {
                        [Op.in]: languageValues,
                    };
                }
                // Filter by SMS consent
                if (consent !== undefined && consent !== "") {
                    if (!["true", "false"].includes(consent)) {
                        return reply.code(400).send({
                            success: false,
                            message: "Consent must be true or false.",
                        });
                    }

                    where.consentStatus = consent === "true";
                }

                const offset = (page - 1) * limit;

                // Fetch farmers
                const { count, rows } = await Farmer.findAndCountAll({
                    where,
                    attributes: [
                        "id",
                        "name",
                        "phone",
                        "preferredLanguage",
                        "consentStatus",
                        "consentAt",
                        "createdAt",
                    ],
                    order: [["createdAt", "DESC"]],
                    limit,
                    offset,
                    raw: true,
                });

                // Fetch farm counts for the returned farmers only
                const farmerIds = rows.map((farmer) => farmer.id);

                let farmCounts = [];

                if (farmerIds.length > 0) {
                    farmCounts = await Farm.findAll({
                        attributes: [
                            "farmerId",
                            [fn("COUNT", col("id")), "farmCount"],
                        ],
                        where: {
                            farmerId: {
                                [Op.in]: farmerIds,
                            },
                        },
                        group: ["farmerId"],
                        raw: true,
                    });
                }

                const farmCountMap = {};

                farmCounts.forEach((item) => {
                    farmCountMap[item.farmerId] = Number(item.farmCount);
                });

                const farmers = rows.map((farmer) => ({
                    ...farmer,
                    farmCount: farmCountMap[farmer.id] || 0,
                }));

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
                        language: language || null,
                        consent: consent || null,
                    },
                    farmers,
                });
            } catch (error) {
                fastify.log.error(error, "Failed to retrieve admin farmer directory");

                return reply.code(500).send({
                    success: false,
                    message: "Failed to retrieve farmers.",
                });
            }
        }
    );


  // --------------------------------------------------
  // PATCH /api/admin/farmers/:id/deactivate
  // Deactivate farmer without deleting records
  // --------------------------------------------------

  fastify.patch(
    "/:id/deactivate",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to deactivate farmers.",
          });
        }

        const farmer = await Farmer.findByPk(request.params.id);

        if (!farmer) {
          return reply.code(404).send({
            success: false,
            message: "Farmer not found.",
          });
        }

        let user = await User.findOne({
          where: { farmerId: farmer.id },
        });

        if (user) {
          if (user.role !== "farmer") {
            return reply.code(409).send({
              success: false,
              message: "The linked account is not a farmer account.",
            });
          }

          if (user.isActive) {
            await user.update({ isActive: false });
          }
        } else {
          // Create an inactive account so first-time OTP
          // verification cannot create an active account.

          const phoneOwner = await User.findOne({
            where: { phone: farmer.phone },
          });

          user = await User.create({
            farmerId: farmer.id,
            name: farmer.name,
            phone: phoneOwner ? null : farmer.phone,
            role: "farmer",
            isActive: false,
          });
        }

        return reply.send({
          success: true,
          message: "Farmer deactivated successfully.",
          farmerId: farmer.id,
          isActive: false,
        });

      } catch (error) {
        fastify.log.error(error, "Failed to deactivate farmer");

        return reply.code(500).send({
          success: false,
          message: "Failed to deactivate farmer.",
        });
      }
    }
  );


  // --------------------------------------------------
  // PATCH /api/admin/farmers/:id/reactivate
  // Reactivate farmer account
  // --------------------------------------------------

  fastify.patch(
    "/:id/reactivate",
    { preHandler: [authenticate] },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to reactivate farmers.",
          });
        }

        const farmer = await Farmer.findByPk(request.params.id);

        if (!farmer) {
          return reply.code(404).send({
            success: false,
            message: "Farmer not found.",
          });
        }

        const user = await User.findOne({
          where: { farmerId: farmer.id },
        });

        if (!user) {
          return reply.code(404).send({
            success: false,
            message: "No login account exists for this farmer.",
          });
        }

        if (user.role !== "farmer") {
          return reply.code(409).send({
            success: false,
            message: "The linked account is not a farmer account.",
          });
        }

        const updates = { isActive: true };

        // Restore phone only if it is not used by another account.
        if (!user.phone) {
          const phoneOwner = await User.findOne({
            where: { phone: farmer.phone },
          });

          if (!phoneOwner) {
            updates.phone = farmer.phone;
          }
        }

        await user.update(updates);

        return reply.send({
          success: true,
          message: "Farmer reactivated successfully.",
          farmerId: farmer.id,
          isActive: true,
        });

      } catch (error) {
        fastify.log.error(error, "Failed to reactivate farmer");

        return reply.code(500).send({
          success: false,
          message: "Failed to reactivate farmer.",
        });
      }
    }
  );


    // Get one farmer's profile, farms and crop cycles
fastify.get(
  "/:id",
  { preHandler: [authenticate] },
  async (request, reply) => {
    try {
      if (!STAFF_ROLES.includes(request.authUser.role)) {
        return reply.code(403).send({
          success: false,
          message: "You are not authorized to view farmer profiles.",
        });
      }

      const { id } = request.params;

      const farmer = await Farmer.findByPk(id, {
        attributes: [
          "id",
          "name",
          "phone",
          "preferredLanguage",
          "consentStatus",
          "consentAt",
          "createdAt",
          "updatedAt",
        ],
        include: [
          {
            model: Farm,
            as: "farms",
            attributes: [
              "id",
              "name",
              "sizeAcres",
              "latitude",
              "longitude",
              "locationAccuracyMeters",
              "createdAt",
            ],
            include: [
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
              },
            ],
          },
        ],
      });

      if (!farmer) {
        return reply.code(404).send({
          success: false,
          message: "Farmer not found.",
        });
      }

      return reply.send({
        success: true,
        farmer,
      });
    } catch (error) {
      fastify.log.error(error, "Failed to retrieve farmer profile");

      return reply.code(500).send({
        success: false,
        message: "Failed to retrieve farmer profile.",
      });
    }
  }
);

}

export default adminFarmerRoutes;
