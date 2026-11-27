
import formbody from "@fastify/formbody";
import twilio from "twilio";

import Farmer from "../models/farmer.js";
import Conversation from "../models/conversation.js";
import SmsInboundMessage from "../models/smsInboundMessage.js";

import { processFarmerMessage } from "../services/messages/processFarmerMessage.js";
import { processAssistantMessage } from "../services/ai/assistantService.js";
import { sendWhatsAppMessage } from "../services/whatsapp/whatsappService.js";

function normalizeWhatsAppNumber(value) {
    return String(value || "")
        .trim()
        .replace(/^whatsapp:/i, "");
}

const MAX_WHATSAPP_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
]);

function getTwilioAccountSid() {
    const value = String(process.env.TWILIO_ACCOUNT_SID || "").trim();
    if (!/^AC[0-9a-f]{32}$/i.test(value)) {
        throw new Error("Twilio Account SID is missing or invalid.");
    }
    return value;
}

async function readResponseWithLimit(response, maxBytes) {
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error("The WhatsApp image is larger than 5 MB.");
    }

    if (!response.body) {
        throw new Error("Twilio returned an empty media response.");
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                await reader.cancel();
                throw new Error("The WhatsApp image is larger than 5 MB.");
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes);
}

async function downloadTwilioImage(mediaUrl, declaredMimeType) {
    const accountSid = getTwilioAccountSid();
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (!authToken) throw new Error("Twilio credentials are not configured.");

    let url;
    try {
        url = new URL(mediaUrl);
    } catch {
        throw new Error("Twilio supplied an invalid image URL.");
    }

    if (
        url.protocol !== "https:" ||
        url.hostname !== "api.twilio.com" ||
        !url.pathname.startsWith(`/2010-04-01/Accounts/${accountSid}/Messages/`)
    ) {
        throw new Error("The WhatsApp media URL is not a trusted Twilio URL.");
    }

    const authorization = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`;
    let response = await fetch(url, {
        headers: { Authorization: authorization, Accept: "image/jpeg,image/png,image/webp" },
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
    });

    // Twilio may redirect media downloads to its media CDN. Only follow
    // HTTPS redirects to Twilio-owned domains, and do not forward credentials.
    for (let redirects = 0; response.status >= 300 && response.status < 400; redirects++) {
        if (redirects >= 2) throw new Error("Too many redirects while downloading the WhatsApp image.");
        const location = response.headers.get("location");
        if (!location) throw new Error("Twilio returned an invalid media redirect.");
        const nextUrl = new URL(location, url);
        const trustedHost =
            nextUrl.hostname === "api.twilio.com" ||
            nextUrl.hostname.endsWith(".twilio.com") ||
            nextUrl.hostname.endsWith(".twiliocdn.com");
        if (nextUrl.protocol !== "https:" || !trustedHost) {
            throw new Error("Twilio redirected the image to an untrusted host.");
        }
        response = await fetch(nextUrl, {
            headers: { Accept: "image/jpeg,image/png,image/webp" },
            redirect: "manual",
            signal: AbortSignal.timeout(20000),
        });
        url = nextUrl;
    }

    if (!response.ok) {
        throw new Error(`Could not download WhatsApp image (HTTP ${response.status}).`);
    }

    const mimeType = String(response.headers.get("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
    const expectedMimeType = String(declaredMimeType || "").toLowerCase();

    if (!ALLOWED_IMAGE_TYPES.has(mimeType) || (expectedMimeType && expectedMimeType !== mimeType)) {
        throw new Error("Please send a JPEG, PNG or WebP image.");
    }

    const imageBuffer = await readResponseWithLimit(response, MAX_WHATSAPP_IMAGE_BYTES);
    if (!imageBuffer.length) throw new Error("The WhatsApp image is empty.");

    return {
        dataUrl: `data:${mimeType};base64,${imageBuffer.toString("base64")}`,
        mimeType,
        name: `whatsapp-${Date.now()}`,
    };
}

export default async function whatsappInboundRoutes(fastify) {
    await fastify.register(formbody);

    fastify.post("/whatsapp/inbound", async (request, reply) => {
        const authToken = process.env.TWILIO_AUTH_TOKEN;
        const webhookUrl = process.env.TWILIO_WEBHOOK_URL;
        const signature = request.headers["x-twilio-signature"];

        if (!authToken || !webhookUrl) {
            request.log.error(
                "Twilio webhook configuration is incomplete."
            );

            return reply.code(500).send({
                success: false,
                error: "WhatsApp webhook is not configured.",
            });
        }

        // Verify that the request genuinely came from Twilio.
        const isValid = twilio.validateRequest(
            authToken,
            signature,
            webhookUrl,
            request.body || {}
        );

        if (!isValid) {
            return reply.code(403).send({
                success: false,
                error: "Invalid Twilio signature.",
            });
        }

        const body = request.body || {};

        const providerMessageId = String(body.MessageSid || "").trim();
        const fromPhone = normalizeWhatsAppNumber(body.From);
        const messageText = String(body.Body || "").trim();
        const mediaCount = Number.parseInt(body.NumMedia || "0", 10) || 0;
        const hasMedia = mediaCount > 0;

        if (!providerMessageId || !fromPhone || (!messageText && !hasMedia)) {
            return reply.code(400).send({
                success: false,
                error: "Missing Twilio message ID, sender, or message content.",
            });
        }

        if (mediaCount > 1) {
            return reply.code(400).send({
                success: false,
                error: "Please send one image at a time.",
            });
        }

        const mediaUrl = hasMedia ? String(body.MediaUrl0 || "").trim() : null;
        const mediaContentType = hasMedia
            ? String(body.MediaContentType0 || "").trim().toLowerCase()
            : null;

        if (hasMedia && (!mediaUrl || !ALLOWED_IMAGE_TYPES.has(mediaContentType))) {
            return reply.code(400).send({
                success: false,
                error: "Please send a JPEG, PNG or WebP image.",
            });
        }

        if (
            providerMessageId.length > 150 ||
            fromPhone.length > 30 ||
            messageText.length > 5000
        ) {
            return reply.code(400).send({
                success: false,
                error: "Inbound WhatsApp payload exceeds allowed limits.",
            });
        }

        let inbound;

        try {
            inbound = await SmsInboundMessage.create({
                providerMessageId,
                fromPhone,
                messageText,
                status: "received",
            });
        } catch (error) {
            if (error.name === "SequelizeUniqueConstraintError") {
                return reply
                    .type("text/xml")
                    .send("<Response></Response>");
            }

            request.log.error(
                { err: error },
                "Could not record inbound WhatsApp message."
            );

            return reply.code(500).send({
                success: false,
                error: "Could not record inbound message.",
            });
        }

        try {
            // Identify the registered farmer.
            const farmer = await Farmer.findOne({
                where: { phone: fromPhone },
            });

            if (!farmer) {
                await inbound.update({
                    status: "processed",
                    processedAt: new Date(),
                    errorMessage: null,
                });

                return reply
                    .type("text/xml")
                    .send("<Response></Response>");
            }

            // Download and validate an attached image before processing it.
            const imageAttachment = hasMedia
                ? await downloadTwilioImage(mediaUrl, mediaContentType)
                : null;

            // Text-only replies may continue an outstanding farming workflow.
            // Image messages go through the AI assistant so the vision model can inspect them.
            const pendingConversation = !imageAttachment
                ? await Conversation.findOne({
                where: {
                    farmerId: farmer.id,
                    status: "awaiting_reply",
                },
                order: [["askedAt", "DESC"]],
            })
                : null;

            let processingType;

            if (pendingConversation) {
                // Continue the existing farming workflow.
                // processFarmerMessage sends the WhatsApp response.
                const result = await processFarmerMessage({
                    fastify,
                    phone: fromPhone,
                    message: messageText,
                    source: "whatsapp_webhook",
                    requestId: request.id,
                });

                if (
                    result.statusCode < 200 ||
                    result.statusCode >= 300
                ) {
                    throw new Error(
                        `Farming workflow returned HTTP ${result.statusCode}.`
                    );
                }

                processingType = "farming_workflow";
            } else {
                // Continue the farmer's AI Assistant conversation.
                const assistantConversation =
                    await Conversation.findOne({
                        where: {
                            farmerId: farmer.id,
                            purpose: "ai_assistant",
                        },
                        order: [["updatedAt", "DESC"]],
                    });

                const assistantResult =
                    await processAssistantMessage({
                        fastify,
                        authenticatedUser: {
                            farmerId: farmer.id,
                            role: "farmer",
                        },
                        message: messageText || "Please look at this farm photo and tell me what you can observe.",
                        conversationId:
                            assistantConversation?.id || null,
                        channel: "whatsapp",
                        image: imageAttachment?.dataUrl || null,
                        imageMimeType: imageAttachment?.mimeType || null,
                        imageName: imageAttachment?.name || null,
                    });

                const responseText =
                    assistantResult?.message?.assistant;

                if (
                    typeof responseText !== "string" ||
                    !responseText.trim()
                ) {
                    throw new Error(
                        "AI Assistant did not generate a response."
                    );
                }

                const delivery = await sendWhatsAppMessage({
                    phone: fromPhone,
                    message: responseText,
                });

                request.log.info(
                    {
                        farmerId: farmer.id,
                        conversationId:
                            assistantResult.conversationId,
                        deliveryStatus: delivery.status,
                    },
                    "WhatsApp AI Assistant response sent."
                );

                processingType = "ai_assistant";
            }

            await inbound.update({
                status: "processed",
                processedAt: new Date(),
                errorMessage: null,
            });

            request.log.info(
                {
                    farmerId: farmer.id,
                    providerMessageId,
                    processingType,
                },
                "Inbound WhatsApp message processed."
            );

            // Twilio receives an empty TwiML response because
            // AgriMama sends the reply through the REST API.
            return reply
                .type("text/xml")
                .send("<Response></Response>");

        } catch (error) {
            request.log.error(
                {
                    err: error,
                    providerMessageId,
                },
                "Inbound WhatsApp processing failed."
            );

            await inbound.update({
                status: "failed",
                errorMessage: error.message,
            });

            return reply.code(500).send({
                success: false,
                error: "WhatsApp message processing failed.",
            });
        }
    });
}
