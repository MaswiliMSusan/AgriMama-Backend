import { resolveFarmerContext } from "../farmerContext.js";
import { interpretFarmerMessage } from "../ai/interpreter.js";
import { generateRecommendation } from "../decisionEngine.js";
import { sendFarmerSms } from "../sms/sendFarmerSms.js";
import { getFarmerResponse } from "../responses/farmerResponses.js";

import Farmer from "../../models/farmer.js";
import Farm from "../../models/farm.js";
import CropCycle from "../../models/cropCycle.js";
import FarmerObservation from "../../models/farmerObservation.js";
import Conversation from "../../models/conversation.js";
import ConversationMessage from "../../models/conversationMessage.js";
import { sendWhatsAppMessage } from "../whatsapp/whatsappService.js";

export async function processFarmerMessage({
  fastify,
  phone,
  message,
  language,
  source,
  authenticatedUser,
  targetFarmerId,
  conversationId,
  requestId,
}) {
    async function saveConversationMessage({
        conversationId,
        sender,
        message,
        channel,
    }) {
        if (
            !conversationId ||
            typeof message !== "string" ||
            !message.trim()
        ) {
            return null;
        }

        return ConversationMessage.create({
            conversationId,
            sender,
            message: message.trim(),
            channel,
        });
    }

    async function sendRecommendationSms({
        phone,
        recommendation,
        language,
        channel,
        requestId,
        consentStatus,
    }) {
        if (!recommendation?.actionCode) {
            return {
                status: "not_sent",
                reason: "no_action_code",
            };
        }

        if (recommendation.requiresHumanReview) {
            return { status: "awaiting_human_review" };
        }

        let response;

        try {
            response = getFarmerResponse(
                recommendation.actionCode,
                language || "en"
            );
        } catch (error) {
            fastify.log.warn(
                {
                    requestId,
                    actionCode: recommendation.actionCode,
                },
                "No approved farmer response template is available."
            );

            return {
                status: "not_sent",
                reason: "template_unavailable",
            };
        }

        if (response.status !== "ready" || !response.message) {
            return {
                status: "not_sent",
                reason: "translation_unavailable",
                language: language || "en",
            };
        }

        const delivery = await sendFarmerChannelMessage({
            phone,
            message: response.message,
            channel,
            requestId,
            consentStatus,
        });

        if (!delivery.success) {
            fastify.log.warn(
                {
                    requestId,
                    actionCode: recommendation.actionCode,
                    error: delivery.error,
                    statusCode: delivery.statusCode,
                },
                "AgriMama recommendation message delivery failed."
            );

            return {
                status: "failed",
                ...delivery,
            };
        }

        return {
            status: "submitted",
            actionCode: recommendation.actionCode,
            language: language || "en",
            ...delivery,
        };
    }

    async function sendFarmerChannelMessage({
  phone,
  message,
  channel,
  requestId,
  consentStatus,
}) {
  if (channel === "sms") {
    if (consentStatus !== true) {
      return {
        success: false,
        status: "not_sent",
        reason: "farmer_consent_not_granted",
      };
    }

    if (process.env.AT_SMS_ENABLED !== "true") {
      return {
        success: false,
        status: "not_sent",
        reason: "sms_disabled",
      };
    }

    return sendFarmerSms({ phone, message, requestId });
  }

  if (channel === "whatsapp") {
    return sendWhatsAppMessage({ phone, message });
  }

  return {
    success: false,
    status: "not_sent",
    reason: "unsupported_channel",
  };
}

    async function sendClarificationSms({
        phone,
        question,
        channel,
        requestId,
        consentStatus,
    }) {
        const result = await sendFarmerChannelMessage({
            phone,
            message: question,
            channel,
            requestId,
            consentStatus,
        });

        if (!result.success) {
            fastify.log.warn(
                {
                    requestId,
                    status: result.status,
                    error: result.error,
                },
                "AgriMama clarification message delivery failed."
            );
        }

        return {
            enabled: true,
            ...result,
        };
    }

    try {
        if (typeof message !== "string" || !message.trim()) {
            return {
                statusCode: 400,
                body: {
                    success: false,
                    error: "message is required.",
                },
            };
        }

        // Only server-side entry points may select a source.
        if (
            !["sms_webhook", "whatsapp_webhook", "dashboard"].includes(source)
        ) {
            return {
                statusCode: 403,
                body: {
                    success: false,
                    error: "Untrusted message source.",
                },
            };
        }

        let normalizedPhone;
        const channel =
            source === "sms_webhook"
                ? "sms"
                : source === "whatsapp_webhook"
                    ? "whatsapp"
                    : "dashboard";

        if (source === "sms_webhook" || source === "whatsapp_webhook") {
            if (typeof phone !== "string" || !phone.trim()) {
                return {
                    statusCode: 400,
                    body: {
                        success: false,
                        error: "phone is required for inbound messages.",
                    },
                };
            }

            normalizedPhone = phone.trim();
        } else {
            if (
                !authenticatedUser?.isActive ||
                !["farmer", "staff", "admin"].includes(authenticatedUser.role)
            ) {
                return {
                    statusCode: 403,
                    body: {
                        success: false,
                        error: "Not authorized.",
                    },
                };
            }

            let farmer;

            if (authenticatedUser.role === "farmer") {
                if (
                    !authenticatedUser.farmerId ||
                    (targetFarmerId &&
                        targetFarmerId !== authenticatedUser.farmerId)
                ) {
                    return {
                        statusCode: 403,
                        body: {
                            success: false,
                            error: "Farmer access denied.",
                        },
                    };
                }

                farmer = await Farmer.findByPk(authenticatedUser.farmerId);
            } else {
                if (
                    typeof targetFarmerId !== "string" ||
                    !targetFarmerId.trim()
                ) {
                    return {
                        statusCode: 400,
                        body: {
                            success: false,
                            error: "targetFarmerId is required for staff requests.",
                        },
                    };
                }

                farmer = await Farmer.findByPk(targetFarmerId);
            }

            if (!farmer?.phone) {
                return {
                    statusCode: 404,
                    body: {
                        success: false,
                        error: "Farmer profile not found.",
                    },
                };
            }

            normalizedPhone = farmer.phone.trim();
        }

        const normalizedMessage = message.trim();

        // 1. Find registered farmer and pending conversation.
       // 1. Find registered farmer and pending conversation.
const registeredFarmer = await Farmer.findOne({
  where: { phone: normalizedPhone },
});

if (registeredFarmer) {
  let pendingConversation;

  const conversationIncludes = [
    {
      model: FarmerObservation,
      as: "originalObservation",
      required: false,
    },
    {
      model: Farm,
      as: "farm",
      required: false,
    },
    {
      model: CropCycle,
      as: "cropCycle",
      required: false,
    },
  ];

  if (source === "dashboard" && conversationId) {
    // Dashboard replies must target the exact conversation.
    // The farmer ID check prevents access to another farmer's conversation.
    pendingConversation = await Conversation.findOne({
      where: {
        id: conversationId,
        farmerId: registeredFarmer.id,
      },
      include: conversationIncludes,
    });

    if (!pendingConversation) {
      return {
        statusCode: 404,
        body: {
          success: false,
          error: "Conversation not found.",
        },
      };
    }

    if (pendingConversation.status !== "awaiting_reply") {
      return {
        statusCode: 409,
        body: {
          success: false,
          error: "This conversation is no longer awaiting a reply.",
          conversationStatus: pendingConversation.status,
        },
      };
    }
  } else {
    // Preserve the existing latest-pending behaviour for SMS
    // and dashboard messages without a conversationId.
    pendingConversation = await Conversation.findOne({
      where: {
        farmerId: registeredFarmer.id,
        status: "awaiting_reply",
      },
      include: conversationIncludes,
      order: [["askedAt", "DESC"]],
    });
  }

            if (pendingConversation) {
                // 1A. Handle crop-selection conversation.
                if (pendingConversation.purpose === "crop_selection") {
                    const metadata = pendingConversation.metadata || {};
                    const stage =
                        metadata.stage || "awaiting_crop_selection";

                    const preferredLanguage =
                        language ||
                        registeredFarmer.preferredLanguage ||
                        "en";

                    const selection = Number(normalizedMessage.trim());

                    if (stage === "awaiting_crop_selection") {
                        const options = Array.isArray(metadata.options)
                            ? metadata.options
                            : [];

                        const anotherCropOption = options.length + 1;

                        if (
                            !Number.isInteger(selection) ||
                            selection < 1 ||
                            selection > anotherCropOption
                        ) {
                            const retryText =
                                metadata.selectionQuestion ||
                                pendingConversation.question;

                            const retryQuestion =
                                `Please reply with a number from 1 to ${anotherCropOption}.\n${retryText}`;

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "farmer",
                                message: normalizedMessage,
                                channel,
                            });

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "assistant",
                                message: retryQuestion,
                                channel,
                            });

                            const smsDelivery = await sendClarificationSms({
                                phone: normalizedPhone,
                                question: retryQuestion,
                                channel,
                                requestId,
                                consentStatus: registeredFarmer.consentStatus,
                            });

                            return {
                                statusCode: 200,
                                body: {
                                    success: true,
                                    status: "invalid_crop_selection",
                                    message: retryText,
                                    smsDelivery,
                                },
                            };
                        }

                        // Farmer selected "Another crop".
                        if (selection === anotherCropOption) {
                            const nextQuestion =
                                "Which other crop are you referring to? Please type the crop name.";

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "farmer",
                                message: normalizedMessage,
                                channel,
                            });

                            await pendingConversation.update({
                                question: nextQuestion,
                                answer: normalizedMessage,
                                askedAt: new Date(),
                                metadata: {
                                    ...metadata,
                                    stage: "awaiting_other_crop_name",
                                },
                            });

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "assistant",
                                message: nextQuestion,
                                channel,
                            });

                            const smsDelivery = await sendClarificationSms({
                                phone: normalizedPhone,
                                question: nextQuestion,
                                channel,
                                requestId,
                                consentStatus: registeredFarmer.consentStatus,
                            });

                            return {
                                statusCode: 200,
                                body: {
                                    success: true,
                                    status: "needs_crop_name",
                                    message: nextQuestion,
                                    smsDelivery,
                                },
                            };
                        }

                        // Farmer selected a registered crop cycle.
                        const selectedOption = options[selection - 1];

                        if (
                            !selectedOption?.cropCycleId ||
                            !selectedOption?.farmId
                        ) {
                            throw new Error(
                                "The selected crop option is no longer available."
                            );
                        }

                        const farm = await Farm.findByPk(
                            selectedOption.farmId
                        );

                        const cropCycle = await CropCycle.findByPk(
                            selectedOption.cropCycleId
                        );

                        if (
                            !farm ||
                            !cropCycle ||
                            farm.farmerId !== registeredFarmer.id ||
                            cropCycle.farmId !== farm.id ||
                            cropCycle.status !== "active"
                        ) {
                            return {
                                statusCode: 409,
                                body: {
                                    success: false,
                                    status: "crop_option_unavailable",
                                    message:
                                        "That crop cycle is no longer active. Please send your report again.",
                                },
                            };
                        }

                        const originalMessage = metadata.originalMessage;

                        if (!originalMessage) {
                            throw new Error(
                                "The original farmer message is missing from the crop-selection conversation."
                            );
                        }

                        await saveConversationMessage({
                            conversationId: pendingConversation.id,
                            sender: "farmer",
                            message: normalizedMessage,
                            channel,
                        });

                        const interpretation =
                            await interpretFarmerMessage(originalMessage, {
                                crop: cropCycle.crop,
                                growthStage: cropCycle.currentStage,
                                language: preferredLanguage,
                            });

                        const observation = await FarmerObservation.create({
                            farmerId: registeredFarmer.id,
                            farmId: farm.id,
                            cropCycleId: cropCycle.id,
                            category: interpretation.category,
                            observation: originalMessage,
                            observedAt: new Date(),
                            source: "ai_interpreted",
                            language: preferredLanguage,
                        });

                        // AI needs additional clarification.
                        if (interpretation.needsFollowUp) {
                            const nextQuestion =
                                interpretation.followUpQuestions?.[0];

                            if (!nextQuestion) {
                                throw new Error(
                                    "The interpreter requested follow-up but returned no question."
                                );
                            }

                            await pendingConversation.update({
                                farmId: farm.id,
                                cropCycleId: cropCycle.id,
                                observationId: observation.id,
                                purpose: "observation_clarification",
                                question: nextQuestion,
                                answer: null,
                                answerObservationId: null,
                                status: "awaiting_reply",
                                askedAt: new Date(),
                                completedAt: null,
                                metadata: {
                                    selectedCropCycleId: cropCycle.id,
                                },
                            });

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "assistant",
                                message: nextQuestion,
                                channel,
                            });

                            const smsDelivery = await sendClarificationSms({
                                phone: normalizedPhone,
                                question: nextQuestion,
                                channel,
                                requestId,
                                consentStatus: registeredFarmer.consentStatus,
                            });

                            return {
                                statusCode: 201,
                                body: {
                                    success: true,
                                    status: "needs_follow_up",
                                    farmer: {
                                        id: registeredFarmer.id,
                                        name: registeredFarmer.name,
                                    },
                                    farm: {
                                        id: farm.id,
                                        name: farm.name,
                                    },
                                    cropCycle: {
                                        id: cropCycle.id,
                                        crop: cropCycle.crop,
                                        variety: cropCycle.variety,
                                        currentStage: cropCycle.currentStage,
                                    },
                                    interpretation,
                                    observation,
                                    conversation: pendingConversation,
                                    smsDelivery,
                                    recommendation: null,
                                    followUpQuestions:
                                        interpretation.followUpQuestions,
                                },
                            };
                        }

                        // AI has enough information.
                        await pendingConversation.update({
                            farmId: farm.id,
                            cropCycleId: cropCycle.id,
                            observationId: observation.id,
                            purpose: "observation_clarification",
                            status: "completed",
                            completedAt: new Date(),
                            metadata: {
                                selectedCropCycleId: cropCycle.id,
                            },
                        });

                        const recommendation =
                            await generateRecommendation(
                                cropCycle.id,
                                observation.id
                            );

                        // Save AgriMama's final recommendation in the conversation.
                        const finalAssistantMessage = [
                            recommendation.recommendation,
                            recommendation.reason
                                ? `Reason: ${recommendation.reason}`
                                : null,
                        ]
                            .filter(Boolean)
                            .join("\n\n");

                        await saveConversationMessage({
                            conversationId: pendingConversation.id,
                            sender: "assistant",
                            message: finalAssistantMessage,
                            channel,
                        });

                        const farmerSms = await sendRecommendationSms({
                            phone: normalizedPhone,
                            recommendation,
                            language: preferredLanguage,
                            channel,
                            requestId,
                            consentStatus: registeredFarmer.consentStatus,
                        });

                        return {
                            statusCode: 201,
                            body: {
                                success: true,
                                status: "processed",
                                conversationStatus: "completed",
                                farmer: {
                                    id: registeredFarmer.id,
                                    name: registeredFarmer.name,
                                },
                                farm: {
                                    id: farm.id,
                                    name: farm.name,
                                },
                                cropCycle: {
                                    id: cropCycle.id,
                                    crop: cropCycle.crop,
                                    variety: cropCycle.variety,
                                    currentStage: cropCycle.currentStage,
                                },
                                interpretation,
                                observation,
                                conversation: pendingConversation,
                                recommendation,
                                farmerSms,
                                followUpQuestions: [],
                            },
                        };
                    }

                    // 1B. Farmer selected "Another crop".
                    if (stage === "awaiting_other_crop_name") {
                        const farms = await Farm.findAll({
                            where: {
                                farmerId: registeredFarmer.id,
                            },
                            order: [["createdAt", "ASC"]],
                        });

                        if (farms.length !== 1) {
                            const question =
                                "Please contact AgriMama support to register the farm for this crop before reporting it.";

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "farmer",
                                message: normalizedMessage,
                                channel,
                            });

                            await pendingConversation.update({
                                status: "completed",
                                completedAt: new Date(),
                                answer: normalizedMessage,
                            });

                            await saveConversationMessage({
                                conversationId: pendingConversation.id,
                                sender: "assistant",
                                message: question,
                                channel,
                            });

                            return {
                                statusCode: 200,
                                body: {
                                    success: true,
                                    status: "crop_registration_required",
                                    message: question,
                                },
                            };
                        }

                        // Record the farmer's report for registration review.
                        const observation = await FarmerObservation.create({
                            farmerId: registeredFarmer.id,
                            farmId: farms[0].id,
                            cropCycleId: null,
                            category: "general",
                            observation:
                                `${metadata.originalMessage || ""}\nAdditional crop reported by farmer: ${normalizedMessage}`.trim(),
                            observedAt: new Date(),
                            source: "farmer",
                            language: preferredLanguage,
                        });

                        await saveConversationMessage({
                            conversationId: pendingConversation.id,
                            sender: "farmer",
                            message: normalizedMessage,
                            channel,
                        });

                        const completionMessage =
                            `Thank you. We have recorded your report about ${normalizedMessage}. Please register this crop cycle before AgriMama can provide crop-specific advice.`;

                        await pendingConversation.update({
                            farmId: farms[0].id,
                            answer: normalizedMessage,
                            answerObservationId: observation.id,
                            status: "completed",
                            completedAt: new Date(),
                            metadata: {
                                ...metadata,
                                stage: "crop_registration_required",
                                reportedCrop: normalizedMessage,
                            },
                        });

                        await saveConversationMessage({
                            conversationId: pendingConversation.id,
                            sender: "assistant",
                            message: completionMessage,
                            channel,
                        });

                        return {
                            statusCode: 201,
                            body: {
                                success: true,
                                status: "crop_registration_required",
                                message: completionMessage,
                                observation,
                                conversation: pendingConversation,
                            },
                        };
                    }
                }
                // 1C. Normal observation clarification conversation.
                const farm = pendingConversation.farm;
                const cropCycle = pendingConversation.cropCycle;
                const originalObservation =
                    pendingConversation.originalObservation;

                const preferredLanguage =
                    language ||
                    registeredFarmer.preferredLanguage ||
                    "en";

                if (
                    !farm ||
                    !cropCycle ||
                    !originalObservation ||
                    farm.farmerId !== registeredFarmer.id ||
                    cropCycle.farmId !== farm.id ||
                    originalObservation.farmerId !== registeredFarmer.id ||
                    originalObservation.cropCycleId !== cropCycle.id
                ) {
                    return {
                        statusCode: 409,
                        body: {
                            success: false,
                            error: "Conversation context is no longer valid.",
                        },
                    };
                }

                const observationContext = [
                    originalObservation.observation,
                    pendingConversation.answer
                        ? `Previous farmer reply: ${pendingConversation.answer}`
                        : null,
                ]
                    .filter(Boolean)
                    .join("\n");

                // Save the farmer's reply.
                await saveConversationMessage({
                    conversationId: pendingConversation.id,
                    sender: "farmer",
                    message: normalizedMessage,
                    channel,
                });

                const interpretation =
                    await interpretFarmerMessage(
                        normalizedMessage,
                        {
                            crop: cropCycle.crop,
                            growthStage: cropCycle.currentStage,
                            language: preferredLanguage,
                            originalObservation: observationContext,
                            followUpQuestion: pendingConversation.question,
                        }
                    );

                const answerObservation =
                    await FarmerObservation.create({
                        farmerId: registeredFarmer.id,
                        farmId: farm.id,
                        cropCycleId: cropCycle.id,
                        category: interpretation.category,
                        observation: normalizedMessage,
                        observedAt: new Date(),
                        source: "farmer_reply",
                        language: preferredLanguage,
                    });

                if (interpretation.needsFollowUp) {
                    const nextQuestion =
                        interpretation.followUpQuestions?.[0];

                    if (!nextQuestion) {
                        throw new Error(
                            "The interpreter requested follow-up but returned no question."
                        );
                    }

                    await pendingConversation.update({
                        answer: normalizedMessage,
                        answerObservationId: answerObservation.id,
                        question: nextQuestion,
                        askedAt: new Date(),
                        status: "awaiting_reply",
                        completedAt: null,
                    });

                    // Save the assistant's next clarification question.
                    await saveConversationMessage({
                        conversationId: pendingConversation.id,
                        sender: "assistant",
                        message: nextQuestion,
                        channel,
                    });

                    const smsDelivery = await sendClarificationSms({
                        phone: normalizedPhone,
                        question: nextQuestion,
                        channel,
                        requestId,
                        consentStatus: registeredFarmer.consentStatus,
                    });

                    return {
                        statusCode: 201,
                        body: {
                            success: true,
                            status: "needs_follow_up",
                            farmer: {
                                id: registeredFarmer.id,
                                name: registeredFarmer.name,
                                preferredLanguage:
                                    registeredFarmer.preferredLanguage,
                            },
                            farm: {
                                id: farm.id,
                                name: farm.name,
                            },
                            cropCycle: {
                                id: cropCycle.id,
                                crop: cropCycle.crop,
                                variety: cropCycle.variety,
                                currentStage: cropCycle.currentStage,
                            },
                            channel,
                            interpretation,
                            observation: answerObservation,
                            conversation: pendingConversation,
                            smsDelivery,
                            recommendation: null,
                            followUpQuestions:
                                interpretation.followUpQuestions,
                        },
                    };
                }

                await pendingConversation.update({
                    answer: normalizedMessage,
                    answerObservationId: answerObservation.id,
                    status: "completed",
                    completedAt: new Date(),
                });

                const recommendation =
                    await generateRecommendation(
                        cropCycle.id,
                        answerObservation.id
                    );

                    // Save AgriMama's final recommendation in the conversation.
const finalAssistantMessage = [
  recommendation.recommendation,
  recommendation.reason
    ? `Reason: ${recommendation.reason}`
    : null,
]
  .filter(Boolean)
  .join("\n\n");

await saveConversationMessage({
  conversationId: pendingConversation.id,
  sender: "assistant",
  message: finalAssistantMessage,
  channel,
});

                const farmerSms = await sendRecommendationSms({
                    phone: normalizedPhone,
                    recommendation,
                    language: preferredLanguage,
                    channel,
                    requestId,
                    consentStatus: registeredFarmer.consentStatus,
                });

                return {
                    statusCode: 201,
                    body: {
                        success: true,
                        status: "processed",
                        conversationStatus: "completed",
                        farmer: {
                            id: registeredFarmer.id,
                            name: registeredFarmer.name,
                            preferredLanguage:
                                registeredFarmer.preferredLanguage,
                        },
                        farm: {
                            id: farm.id,
                            name: farm.name,
                        },
                        cropCycle: {
                            id: cropCycle.id,
                            crop: cropCycle.crop,
                            variety: cropCycle.variety,
                            currentStage: cropCycle.currentStage,
                        },
                        channel,
                        interpretation,
                        observation: answerObservation,
                        conversation: pendingConversation,
                        recommendation,
                        farmerSms,
                        followUpQuestions: [],
                    },
                };
            }
        }

        // 2. No pending conversation: process a new message.
        const context =
            await resolveFarmerContext(normalizedPhone);

        if (context.status === "not_found") {
            return {
                statusCode: 404,
                body: {
                    success: false,
                    status: "not_registered",
                    message:
                        "Farmer is not registered. Start the AgriMama onboarding process.",
                },
            };
        }

        if (context.status === "no_farm") {
            return {
                statusCode: 409,
                body: {
                    success: false,
                    status: "no_farm",
                    message:
                        "Your AgriMama profile exists, but no farm has been registered yet.",
                },
            };
        }

        // 2A. Multiple farms or crop cycles: ask for selection.
        if (context.status === "ambiguous") {
            const farmsById = new Map(
                context.farms.map((farm) => [farm.id, farm])
            );

            const options = context.cropCycles.map((cropCycle) => {
                const farm = farmsById.get(cropCycle.farmId);

                const description = [
                    cropCycle.crop,
                    cropCycle.variety
                        ? `Variety ${cropCycle.variety}`
                        : null,
                    cropCycle.currentStage
                        ? `${cropCycle.currentStage} stage`
                        : null,
                    context.farms.length > 1 && farm?.name
                        ? `Farm: ${farm.name}`
                        : null,
                ]
                    .filter(Boolean)
                    .join(" – ");

                return {
                    cropCycleId: cropCycle.id,
                    farmId: cropCycle.farmId,
                    label: description,
                };
            });

            const lines = options.map(
                (option, index) =>
                    `${index + 1}. ${option.label}`
            );

            lines.push(`${options.length + 1}. Another crop`);

            const selectionQuestion =
                `Which crop are you referring to?\n${lines.join("\n")}\nReply with the number of your choice.`;

            const conversation = await Conversation.create({
                farmerId: context.farmer.id,
                farmId:
                    context.farms.length === 1
                        ? context.farms[0].id
                        : null,
                cropCycleId: null,
                observationId: null,
                purpose: "crop_selection",
                question: selectionQuestion,
                status: "awaiting_reply",
                askedAt: new Date(),
                metadata: {
                    stage: "awaiting_crop_selection",
                    originalMessage: normalizedMessage,
                    language:
                        language ||
                        context.farmer.preferredLanguage ||
                        "en",
                    options,
                    selectionQuestion,
                },
            });

            await saveConversationMessage({
                conversationId: conversation.id,
                sender: "farmer",
                message: normalizedMessage,
                channel,
            });

            await saveConversationMessage({
                conversationId: conversation.id,
                sender: "assistant",
                message: selectionQuestion,
                channel,
            });

            const smsDelivery = await sendClarificationSms({
                phone: normalizedPhone,
                question: selectionQuestion,
                channel,
                requestId,
                consentStatus: context.farmer.consentStatus,
            });

            return {
                statusCode: 201,
                body: {
                    success: true,
                    status: "needs_crop_selection",
                    message: selectionQuestion,
                    farmer: {
                        id: context.farmer.id,
                        name: context.farmer.name,
                    },
                    options,
                    conversation,
                    smsDelivery,
                },
            };
        }
        if (context.status === "no_active_crop") {
            return {
                statusCode: 409,
                body: {
                    success: false,
                    status: "no_active_crop",
                    message:
                        "Your farm is registered, but there is no active crop cycle yet.",
                },
            };
        }

        // 3. One farm and one active crop: normal processing.
        const farmer = context.farmer;
        const farm = context.farm;
        const cropCycle = context.cropCycle;

        const preferredLanguage =
            language || farmer.preferredLanguage || "en";

        const interpretation =
            await interpretFarmerMessage(
                normalizedMessage,
                {
                    crop: cropCycle.crop,
                    growthStage: cropCycle.currentStage,
                    language: preferredLanguage,
                }
            );

        const observation = await FarmerObservation.create({
            farmerId: farmer.id,
            farmId: farm.id,
            cropCycleId: cropCycle.id,
            category: interpretation.category,
            observation: normalizedMessage,
            observedAt: new Date(),
            source: "ai_interpreted",
            language: preferredLanguage,
        });

        // AI needs additional clarification.
        if (interpretation.needsFollowUp) {
            const question =
                interpretation.followUpQuestions?.[0];

            if (!question) {
                throw new Error(
                    "The interpreter requested follow-up but returned no question."
                );
            }

            const conversation = await Conversation.create({
                farmerId: farmer.id,
                farmId: farm.id,
                cropCycleId: cropCycle.id,
                observationId: observation.id,
                purpose: "observation_clarification",
                question,
                status: "awaiting_reply",
                askedAt: new Date(),
            });

            await saveConversationMessage({
                conversationId: conversation.id,
                sender: "farmer",
                message: normalizedMessage,
                channel,
            });

            await saveConversationMessage({
                conversationId: conversation.id,
                sender: "assistant",
                message: question,
                channel,
            });

            const smsDelivery = await sendClarificationSms({
                phone: normalizedPhone,
                question,
                channel,
                requestId,
                consentStatus: farmer.consentStatus,
            });

            return {
                statusCode: 201,
                body: {
                    success: true,
                    status: "needs_follow_up",
                    farmer: {
                        id: farmer.id,
                        name: farmer.name,
                        preferredLanguage: farmer.preferredLanguage,
                    },
                    farm: {
                        id: farm.id,
                        name: farm.name,
                    },
                    cropCycle: {
                        id: cropCycle.id,
                        crop: cropCycle.crop,
                        variety: cropCycle.variety,
                        currentStage: cropCycle.currentStage,
                    },
                    channel,
                    interpretation,
                    observation,
                    conversation,
                    smsDelivery,
                    recommendation: null,
                    followUpQuestions:
                        interpretation.followUpQuestions,
                },
            };
        }

        // No further clarification needed.
        const recommendation =
            await generateRecommendation(
                cropCycle.id,
                observation.id
            );

        const farmerSms = await sendRecommendationSms({
            phone: normalizedPhone,
            recommendation,
            language: preferredLanguage,
            channel,
            requestId,
            consentStatus: farmer.consentStatus,
        });

        return {
            statusCode: 201,
            body: {
                success: true,
                status: "processed",
                farmer: {
                    id: farmer.id,
                    name: farmer.name,
                    preferredLanguage: farmer.preferredLanguage,
                },
                farm: {
                    id: farm.id,
                    name: farm.name,
                },
                cropCycle: {
                    id: cropCycle.id,
                    crop: cropCycle.crop,
                    variety: cropCycle.variety,
                    currentStage: cropCycle.currentStage,
                },
                channel,
                interpretation,
                observation,
                recommendation,
                farmerSms,
                followUpQuestions: [],
            },
        };
    } catch (error) {
        fastify.log.error(error);

        return {
            statusCode: 500,
            body: {
                success: false,
                error: "Failed to process farmer message.",
            },
        };
    }
}