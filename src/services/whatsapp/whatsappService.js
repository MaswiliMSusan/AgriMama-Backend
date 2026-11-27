
import * as twilioProvider from "./providers/twilioProvider.js";

export async function sendWhatsAppMessage({
  phone,
  message,
}) {
  const provider = (
    process.env.WHATSAPP_PROVIDER || "twilio"
  ).toLowerCase();

  switch (provider) {
    case "twilio":
      return twilioProvider.sendMessage({
        phone,
        message,
      });

    case "meta":
      throw new Error(
        "Meta WhatsApp provider has not been configured yet."
      );

    default:
      throw new Error(
        `Unsupported WhatsApp provider: ${provider}`
      );
  }
}
