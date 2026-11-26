
import { Op } from "sequelize";
import sequelize from "../../config/database.js";

import {
  Farmer,
  Conversation,
  ConversationMessage,
} from "../../models/index.js";

import { authenticate } from "../../middleware/authenticate.js";

const STAFF_ROLES = ["admin", "staff"];

async function adminDashboardRoutes(fastify) {
  // --------------------------------------------------
  // GET /api/admin/dashboard/overview
  // --------------------------------------------------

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
            message: "You are not authorized to access this dashboard.",
          });
        }

        // Active farmers: farmers with conversations
        // created within the last 30 days.
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        // Total registered farmers
        const registeredFarmers = await Farmer.count();

        // Active farmers
        const activeFarmers = await Conversation.count({
          distinct: true,
          col: "farmerId",
          where: {
            createdAt: {
              [Op.gte]: thirtyDaysAgo,
            },
          },
        });

        // Total questions/conversations
        const questionsAsked = await Conversation.count();

        // Conversations with generated answers
        const responsesGenerated = await Conversation.count({
          where: {
            [Op.and]: [
              {
                answer: {
                  [Op.not]: null,
                },
              },
              {
                answer: {
                  [Op.ne]: "",
                },
              },
            ],
          },
        });

        // Incoming SMS
        const incomingSms = await ConversationMessage.count({
          where: {
            channel: "sms",
            sender: "farmer",
          },
        });

        // Outgoing SMS
        const outgoingSms = await ConversationMessage.count({
          where: {
            channel: "sms",
            sender: "assistant",
          },
        });

        return reply.send({
          success: true,
          overview: {
            registeredFarmers,
            activeFarmers,
            questionsAsked,
            responsesGenerated,
            sms: {
              incoming: incomingSms,
              outgoing: outgoingSms,
            },
          },
        });
      } catch (error) {
        fastify.log.error(
          error,
          "Failed to load admin dashboard overview"
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to load dashboard overview.",
        });
      }
    }
  );

  // --------------------------------------------------
  // GET /api/admin/dashboard/engagement?days=7
  // Supported periods: 7, 30, 90 days
  // --------------------------------------------------

  fastify.get(
    "/engagement",
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access this dashboard.",
          });
        }

        const days = Number(request.query.days || 7);

        if (![7, 30, 90].includes(days)) {
          return reply.code(400).send({
            success: false,
            message: "Days must be 7, 30, or 90.",
          });
        }

        // Use UTC calendar days for consistent grouping.
        const today = new Date();
        today.setUTCHours(0, 0, 0, 0);

        const startDate = new Date(today);
        startDate.setUTCDate(
          startDate.getUTCDate() - (days - 1)
        );

        // Questions grouped by date asked.
        const questions = await Conversation.findAll({
          attributes: [
            [
              sequelize.fn("DATE", sequelize.col("asked_at")),
              "date",
            ],
            [
              sequelize.fn("COUNT", sequelize.col("id")),
              "total",
            ],
          ],
          where: {
            askedAt: {
              [Op.gte]: startDate,
            },
          },
          group: [
            sequelize.fn("DATE", sequelize.col("asked_at")),
          ],
          order: [
            [
              sequelize.fn("DATE", sequelize.col("asked_at")),
              "ASC",
            ],
          ],
          raw: true,
        });

        // Responses grouped by completion date.
        const responses = await Conversation.findAll({
          attributes: [
            [
              sequelize.fn("DATE", sequelize.col("completed_at")),
              "date",
            ],
            [
              sequelize.fn("COUNT", sequelize.col("id")),
              "total",
            ],
          ],
          where: {
            completedAt: {
              [Op.gte]: startDate,
            },
            answer: {
              [Op.not]: null,
              [Op.ne]: "",
            },
          },
          group: [
            sequelize.fn("DATE", sequelize.col("completed_at")),
          ],
          order: [
            [
              sequelize.fn("DATE", sequelize.col("completed_at")),
              "ASC",
            ],
          ],
          raw: true,
        });

        // Convert results into date-to-count maps.
        const questionMap = {};
        const responseMap = {};

        questions.forEach((item) => {
          questionMap[String(item.date).slice(0, 10)] =
            Number(item.total);
        });

        responses.forEach((item) => {
          responseMap[String(item.date).slice(0, 10)] =
            Number(item.total);
        });

        // Fill missing dates with zero.
        const engagement = [];

        for (let i = 0; i < days; i++) {
          const date = new Date(startDate);
          date.setUTCDate(date.getUTCDate() + i);

          const dateKey = date.toISOString().slice(0, 10);

          engagement.push({
            date: dateKey,
            questionsAsked: questionMap[dateKey] || 0,
            responsesGenerated: responseMap[dateKey] || 0,
          });
        }

        return reply.send({
          success: true,
          period: {
            days,
            from: engagement[0].date,
            to: engagement[engagement.length - 1].date,
          },
          engagement,
        });
      } catch (error) {
        fastify.log.error(
          error,
          "Failed to load engagement data"
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to load engagement data.",
        });
      }
    }
  );

  // --------------------------------------------------
  // GET /api/admin/dashboard/activity?limit=20
  // Recent farmer, conversation and SMS activity
  // --------------------------------------------------

  fastify.get(
    "/activity",
    {
      preHandler: [authenticate],
    },
    async (request, reply) => {
      try {
        if (!STAFF_ROLES.includes(request.authUser.role)) {
          return reply.code(403).send({
            success: false,
            message: "You are not authorized to access this dashboard.",
          });
        }

        const limit = Number(request.query.limit || 20);

        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100
        ) {
          return reply.code(400).send({
            success: false,
            message: "Limit must be an integer between 1 and 100.",
          });
        }

        // Recent farmer registrations
        const farmers = await Farmer.findAll({
          attributes: ["id", "name", "createdAt"],
          order: [["createdAt", "DESC"]],
          limit,
          raw: true,
        });

        // Recent farmer questions
        const questions = await Conversation.findAll({
          attributes: [
            "id",
            "farmerId",
            "question",
            "askedAt",
          ],
          include: [
            {
              model: Farmer,
              as: "farmer",
              attributes: ["name"],
            },
          ],
          order: [["askedAt", "DESC"]],
          limit,
        });

        // Recent completed AI responses
        const responses = await Conversation.findAll({
          attributes: [
            "id",
            "farmerId",
            "answer",
            "completedAt",
          ],
          where: {
            completedAt: {
              [Op.not]: null,
            },
            answer: {
              [Op.not]: null,
              [Op.ne]: "",
            },
          },
          include: [
            {
              model: Farmer,
              as: "farmer",
              attributes: ["name"],
            },
          ],
          order: [["completedAt", "DESC"]],
          limit,
        });

        // Recent incoming and outgoing SMS messages
        const smsMessages = await ConversationMessage.findAll({
          attributes: [
            "id",
            "sender",
            "channel",
            "createdAt",
            "conversationId",
          ],
          where: {
            channel: "sms",
          },
          include: [
            {
              model: Conversation,
              as: "conversation",
              attributes: ["farmerId"],
              include: [
                {
                  model: Farmer,
                  as: "farmer",
                  attributes: ["name"],
                },
              ],
            },
          ],
          order: [["createdAt", "DESC"]],
          limit,
        });

        // Combine all activity types.
        const activity = [
          ...farmers.map((farmer) => ({
            id: farmer.id,
            type: "farmer_registered",
            description: `${farmer.name} registered`,
            farmerName: farmer.name,
            timestamp: farmer.createdAt,
          })),

          ...questions.map((item) => ({
            id: item.id,
            type: "question_asked",
            description: `${
              item.farmer?.name || "A farmer"
            } asked a question`,
            farmerName: item.farmer?.name || null,
            timestamp: item.askedAt,
          })),

          ...responses.map((item) => ({
            id: item.id,
            type: "response_generated",
            description: `AI responded to ${
              item.farmer?.name || "a farmer"
            }`,
            farmerName: item.farmer?.name || null,
            timestamp: item.completedAt,
          })),

          ...smsMessages.map((item) => ({
            id: item.id,
            type:
              item.sender === "farmer"
                ? "incoming_sms"
                : "outgoing_sms",
            description:
              item.sender === "farmer"
                ? `SMS received from ${
                    item.conversation?.farmer?.name || "a farmer"
                  }`
                : `SMS sent to ${
                    item.conversation?.farmer?.name || "a farmer"
                  }`,
            farmerName:
              item.conversation?.farmer?.name || null,
            timestamp: item.createdAt,
          })),
        ];

        // Sort newest activity first.
        activity.sort(
          (a, b) =>
            new Date(b.timestamp).getTime() -
            new Date(a.timestamp).getTime()
        );

        const recentActivity = activity.slice(0, limit);

        return reply.send({
          success: true,
          total: recentActivity.length,
          activities: recentActivity,
        });
      } catch (error) {
        fastify.log.error(
          error,
          "Failed to load recent activity"
        );

        return reply.code(500).send({
          success: false,
          message: "Unable to load recent activity.",
        });
      }
    }
  );
}

export default adminDashboardRoutes;
