
import { processAssistantMessage } from "../services/ai/assistantService.js";
import { authenticate } from "../middleware/authenticate.js";

export default async function assistantRoutes(fastify) {
  fastify.post(
    "/assistant/chat",
    { preHandler: authenticate, bodyLimit: 8 * 1024 * 1024 },
    async (request, reply) => {
      try {
        const {
          message,
          conversationId = null,
          channel = "dashboard",
          image = null,
          imageMimeType = null,
          imageName = null,
        } = request.body || {};

        if (typeof message !== "string" || !message.trim()) {
          return reply.code(400).send({
            success: false,
            error: "Please enter a message.",
          });
        }

        if (image !== null) {
          if (
            typeof image !== "string" ||
            !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(image)
          ) {
            return reply.code(400).send({
              success: false,
              error: "Invalid image. Please upload a JPG, PNG or WEBP photo.",
            });
          }

          if (Buffer.byteLength(image, "utf8") > 7 * 1024 * 1024) {
            return reply.code(413).send({
              success: false,
              error: "The image is too large. Please upload an image smaller than 5 MB.",
            });
          }

          const detectedMimeType = image.match(/^data:(image\/(?:jpeg|png|webp));base64,/i)?.[1];
          if (!detectedMimeType || (imageMimeType && imageMimeType !== detectedMimeType)) {
            return reply.code(400).send({
              success: false,
              error: "The image type could not be verified.",
            });
          }
        }

        if (
          conversationId !== null &&
          typeof conversationId !== "string"
        ) {
          return reply.code(400).send({
            success: false,
            error: "Invalid conversation ID.",
          });
        }

        const result = await processAssistantMessage({
          fastify,
          authenticatedUser: request.authUser,
          message,
          conversationId,
          channel,
          image,
          imageMimeType,
          imageName,
        });

        return reply.code(200).send(result);
      } catch (error) {
        request.log.error(
          { err: error },
          "AgriMama assistant request failed"
        );

        const clientErrors = [
          "A registered farmer account is required.",
          "Please enter a message.",
          "Assistant conversation not found.",
          "Unsupported conversation channel.",
          "Farmer profile not found.",
          "Images are only supported in dashboard conversations.",
        ];

        if (clientErrors.includes(error.message)) {
          return reply.code(400).send({
            success: false,
            error: error.message,
          });
        }

        return reply.code(500).send({
          success: false,
          error: "AgriMama could not process your message. Please try again.",
        });
      }
    }
  );
}
