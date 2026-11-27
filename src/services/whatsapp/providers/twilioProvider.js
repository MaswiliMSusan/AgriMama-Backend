
import twilio from "twilio";

let client;

function getClient() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;

  if (!accountSid || !authToken) {
    throw new Error("Twilio credentials are not configured.");
  }

  if (!client) {
    client = twilio(accountSid, authToken);
  }

  return client;
}

function formatWhatsAppNumber(phone) {
  const value = String(phone || "").trim();

  if (!value) {
    throw new Error("WhatsApp phone number is required.");
  }

  return value.startsWith("whatsapp:")
    ? value
    : `whatsapp:${value}`;
}

export async function sendMessage({ phone, message }) {
  if (typeof message !== "string" || !message.trim()) {
    throw new Error("WhatsApp message is required.");
  }

  const from = formatWhatsAppNumber(
    process.env.TWILIO_WHATSAPP_FROM
  );

  const to = formatWhatsAppNumber(phone);

  const result = await getClient().messages.create({
    from,
    to,
    body: message.trim(),
  });

  return {
    success: true,
    provider: "twilio",
    messageId: result.sid,
    status: result.status,
  };
}
