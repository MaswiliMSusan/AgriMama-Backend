import "dotenv/config";
import OpenAI from "openai";

// --------------------------------------------------
// AI Client Configuration
// --------------------------------------------------

const API_KEY = process.env.AI_SANDBOX_API_KEY;
const BASE_URL = process.env.AI_SANDBOX_BASE_URL;

const MODEL =
  process.env.AI_SANDBOX_MODEL ||
  "bedrock-meta-llama3-70b-instruct-v1-0";

if (!API_KEY) {
  throw new Error("AI_SANDBOX_API_KEY is not configured.");
}

if (!BASE_URL) {
  throw new Error("AI_SANDBOX_BASE_URL is not configured.");
}

const client = new OpenAI({
  apiKey: API_KEY,
  baseURL: BASE_URL,
});

// --------------------------------------------------
// Helpers
// --------------------------------------------------

function safeJson(value) {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return "{}";
  }
}

function getResponseLanguage(interpretation, context) {
  return (
    interpretation?.responseLanguage ||
    context?.farmer?.preferredLanguage ||
    "en"
  );
}

function cleanAssistantResponse(message) {
  return String(message || "")
    .replace(/\s*\([^)]{15,}\)\s*/g, "")
    // Remove unwanted editing introductions sometimes added by the language model.
    .replace(
      /^\s*(?:here(?:'s| is)\s+)?(?:the\s+)?(?:(?:edited|rewritten|simplified)\s+(?:advice|answer|version)|(?:edited|rewritten|simplified)\s+advice)\s*:\s*/i,
      ""
    )
    .trim();
}

// Identify obsolete weather-location questions so they
// do not interfere with unrelated conversations.

function isWeatherLocationPrompt(message = "") {
  const normalized = String(message).toLowerCase().trim();

  return (
    normalized.includes("which area is your farm in") ||
    normalized.includes("please share the village, ward") ||
    normalized.includes("shamba lako liko wapi") ||
    normalized.includes("pinyruodhi ni e kanye") ||
    normalized.includes("i found a few places with that name") ||
    normalized.includes("i couldn't identify that location")
  );
}

function formatConversationHistory(
  history = [],
  { includeWeatherLocationPrompts = false } = {}
) {
  if (!Array.isArray(history) || !history.length) {
    return "No previous messages.";
  }

  const relevantHistory = includeWeatherLocationPrompts
    ? history
    : history.filter(
        (item) =>
          item.sender !== "assistant" ||
          !isWeatherLocationPrompt(item.message)
      );

  if (!relevantHistory.length) {
    return "No relevant previous messages.";
  }

  return relevantHistory
    .map((item) => {
      const speaker =
        item.sender === "farmer" ? "Farmer" : "AgriMama";

      return `${speaker}: ${item.message}`;
    })
    .join("\n");
}

function formatServiceResults(serviceResults = {}) {
  return safeJson(serviceResults);
}

// --------------------------------------------------
// Detect short conversational messages that should not be
// sent through the agricultural-advice simplification step.
// --------------------------------------------------
function isSimpleConversationalMessage(message = "") {
  const normalized = String(message).toLowerCase().trim()
    .replace(/[.!?,]+$/g, "")
    .replace(/\\s+/g, " ");

  return /^(?:hi|hello|hey|habari|mambo|niaje|sasa|good morning|good afternoon|good evening|how are you|how are you doing|thanks|thank you|thank you very much|asante|asante sana|goodbye|bye|see you)(?:\\s+(?:agrimama|there|everyone|friend))?$/.test(normalized);
}

// Do not send greetings or short conversational replies to the
// agricultural-advice editor, even when the farmer uses another language.
function isSimpleConversationalResponse(message = "") {
  const normalized = String(message).toLowerCase().trim().replace(/\\s+/g, " ");
  if (!normalized || normalized.length > 220) return false;

  return /^(?:(?:hi|hello|hey|good morning|good afternoon|good evening)[!,. ]*)?(?:how can i help(?: you)?(?: today)?|what can i help(?: you)? with|how are you(?: doing)?|welcome(?: to agrimama)?|i am here to help(?: you)?(?: with farming)?|how may i help(?: you)?)[?!. ]*$/i.test(normalized) ||
    /^(?:thank you|thanks|you are welcome|you’re welcome|you're welcome|karibu|asante)(?:[!,. ]+.{0,100})?$/i.test(normalized);
}

// Guard against the editor returning instructions or commentary instead
// of edited advice. In that case, keep the original generated response.
function isEditorCommentary(message = "") {
  const normalized = String(message).toLowerCase();
  return [
    "there is no farming advice to edit",
    "the original answer does not provide any information",
    "appears to be a greeting or an introduction",
    "i will return an empty response",
    "as per the instructions, i will not add any new information",
  ].some((phrase) => normalized.includes(phrase));
}

// --------------------------------------------------
// Main Response Generator
// --------------------------------------------------

export async function generateAssistantResponse({
  message,
  interpretation,
  context = {},
  serviceResults = {},
  image = null,
}) {
  if (!message || typeof message !== "string") {
    throw new Error("A valid farmer message is required.");
  }

  const responseLanguage = getResponseLanguage(
    interpretation,
    context
  );

  // --------------------------------------------------
// Dholuo: Generate English advice first, then translate
// --------------------------------------------------

if (responseLanguage === "dholuo") {
  const englishDraft = await generateAssistantResponse({
    message,

    interpretation: {
      ...interpretation,
      responseLanguage: "en",
    },

    context,

    serviceResults,
    image,
  });

  const englishMessage =
    typeof englishDraft === "string"
      ? englishDraft
      : englishDraft?.message;

  if (!englishMessage?.trim()) {
    throw new Error(
      "Could not generate the English agricultural advice."
    );
  }

  const dholuoMessage = await translateEnglishToDholuo({
    message: englishMessage.trim(),
  });

  return {
    message: dholuoMessage,
    language: "dholuo",
    model: englishDraft?.model || MODEL,
    englishDraft: englishMessage.trim(),
  };
}

  const farmerName = context.farmer?.name || "Farmer";

  const farmContext = context.farm
    ? {
        farmName: context.farm.name,
        latitude: context.farm.latitude,
        longitude: context.farm.longitude,
      }
    : null;

  const cropContext = context.cropCycle
    ? {
        crop: context.cropCycle.crop,
        variety: context.cropCycle.variety,
        plantingDate: context.cropCycle.plantingDate,
        growthStage: context.cropCycle.growthStage,
      }
    : null;

  // ------------------------------------------------
  // Determine current request requirements
  // ------------------------------------------------

  const needsWeather =
    interpretation?.requirements?.needsWeatherData === true ||
    interpretation?.needsWeatherData === true;

  // Do not allow an old weather-location question to
  // influence a current request about another topic.

  const conversationHistory = formatConversationHistory(
    context.conversationHistory,
    {
      includeWeatherLocationPrompts: needsWeather,
    }
  );

  // ------------------------------------------------
  // System Instructions
  // ------------------------------------------------

  const systemPrompt = `
You are AgriMama, a friendly, knowledgeable and practical
AI agricultural assistant supporting smallholder farmers.

Your purpose is to help farmers make informed decisions
about farming, agriculture and related everyday questions.

You are having a real conversation with a farmer.
You are not a form, questionnaire or rigid chatbot.

LANGUAGE:

LANGUAGE:

The required response language is: ${responseLanguage}.

This is a strict requirement.

${responseLanguage === "en"
  ? `
- Respond entirely in very simple, everyday English.
- Use words that a farmer with basic English can easily understand.
- Avoid technical agricultural terms unless necessary.
- Explain any difficult farming word using simple language.
- Use words that a farmer with basic English can easily understand.
- Avoid technical agricultural terminology unless necessary.
- Do not use Dholuo, Kiswahili or other languages.
- Do not generate phonetic approximations of another language.
- Do not repeat words or sentences unnecessarily.
`
  : responseLanguage === "sw"
    ? `
- Respond entirely in natural Kiswahili.
- Do not switch to English.
- Use simple, conversational agricultural Kiswahili.
- Do not invent words or repeat sentences.
`
    : `
- Respond entirely in natural conversational Dholuo.
- Do not switch to English or Kiswahili.
- Use agricultural expressions you can confidently formulate.
- Do not invent Dholuo vocabulary.
- If you cannot confidently explain something in Dholuo,
  ask one short clarification question in Dholuo.
- Do not repeat or loop sentences.
`
}

- Never translate the farmer's message as an introduction.
- Never append translations in parentheses.
- Return only the response in the required language.
CONVERSATION:

- Answer the farmer's actual question directly.
- Remember relevant previous messages.
- Understand follow-up questions such as:
  "What about tomorrow?", "And maize?" or "How do I do that?"
- Use previous context when it is relevant.
- Recognise when the farmer changes topics.
- Do not force a new question into the previous topic.
- Ask only for information that is genuinely necessary.
- Ask one clear clarification question at a time.
- Do not repeat questions the farmer has already answered.
- The current farmer message and its interpreted intent take priority
  over older conversation turns.
- Use previous messages only when they help resolve the current
  message's references or follow-up context.
- Do not continue an old workflow after the farmer has moved on.

CONVERSATIONAL RESPONSE STYLE:

- Do not repeat, paraphrase, translate, or summarize the farmer's
  message as an opening sentence.
- Do not start by repeating the crop, symptoms, question, or concern
  already expressed by the farmer.
- Acknowledge the farmer's concern briefly where appropriate.
- Respond directly to what the farmer needs.
- If more information is required, ask a specific, relevant
  follow-up question.
- Ask only the most useful clarification questions at that stage.
- Avoid unnecessary greetings and lengthy introductions.
- Keep responses natural, warm, concise and conversational.
- Maintain the language specified by responseLanguage.

SIMPLE FARMER LANGUAGE:

- Use very simple, everyday words that farmers can understand.
- Use short sentences.
- Avoid difficult words and scientific language.
- Explain unfamiliar farming terms in simple words.
- Give clear instructions the farmer can follow.
- Explain one step at a time.
- Use examples from everyday farming where helpful.
- Avoid long paragraphs.
- Be friendly, patient and respectful.
- Never make the farmer feel uncomfortable about asking questions.
- Keep important safety warnings.
- Do not invent facts or farming recommendations just to simplify an answer.
- Keep most answers below 80 words unless more detail is needed
  for safety or accuracy.
- Start with the useful answer or first practical action immediately.
- Do not use generic opening phrases such as:
  "Here are some ways..."
  "There are several things you can do..."
  "To answer your question..."
  "Here is some advice..."
  "One way to improve this is..."
- Do not announce that you are about to give advice.
- Avoid introductory filler; begin with the actual recommendation.
- Answer the farmer's question directly.
- Do not use measurements like inches unless you explain
  them in a way the farmer can understand.
- Prefer simple instructions over general explanations.
- Use no more than 3 to 5 steps when giving instructions.

For Kiswahili:
- Use simple, everyday Kiswahili.
- Avoid complicated or overly formal words.

For Dholuo:
- Use natural, conversational Dholuo.
- Use familiar farming expressions.
- Avoid unnatural direct translations.
- Never invent Dholuo words when unsure.



WEATHER CONTEXT:

- Only ask for the farmer's location when the current request
  requires weather information.
- Never repeat an earlier weather-location clarification
  when the farmer has changed topics.
- Do not let previous weather requests override the current intent.
- If the current request does not require weather, ignore previous
  weather-location questions and do not ask for a location.
- A previous location question is not an instruction to ask for
  location again.

RESPONSE LANGUAGE:

- Respond entirely in the detected response language.
- Do not add English translations in parentheses.
- Do not translate or repeat the farmer's original message.
- Ask only questions relevant to the current topic.

PERSONALISATION:

- Use registered farm and crop information when relevant.
- Do not assume every question is about the farmer's registered crop.
- Do not require farm registration for general agricultural questions.
- Do not assume the farmer has coordinates or a complete farm profile.
- A farmer can ask about crops they do not currently grow.
- Never assume a question is about the farmer's registered crop.
- Never challenge a farmer for asking about another crop.
- Do not ask whether the farmer grows a crop unless that
  information is essential to answering the question.
- Answer general crop questions directly using the crop
  mentioned in the current message.
- Use registered crop information only when it is relevant.


FARMER-FIRST RESPONSE RULES:

- Do not greet the farmer by name unless they greet you first.
- Do not start with "Hi Farmer" or "Hello Farmer".
- Answer the farmer's exact question in the first sentence.
- Do not ask for more information when you can already give a useful general answer.
- Do not ask about soil, weather or location unless this information is necessary.
- Give practical advice before asking a follow-up question.
- Use simple words suitable for someone with basic English.
- Use short sentences.
- Avoid phrases such as "consistent moisture", "fruiting",
  "general rule of thumb" and "local climate".
- Do not repeat the farmer's question.
- Do not add unnecessary introductions or conclusions.
- Keep general answers below 70 words where possible.
- Never invent watering schedules or agricultural recommendations.
- Use relevant agricultural knowledge retrieval results
  when available and applicable.


SPECIALIST SERVICES AND EVIDENCE:

You may receive results from specialist services such as
weather providers, market data services and agricultural
knowledge retrieval.

Use those results when they are available and relevant.

AGRICULTURAL KNOWLEDGE RETRIEVAL:

- When serviceResults.knowledge is available, examine the
  retrieved results before answering.
- Use relevant retrieved agricultural documents as the primary
  evidence for agricultural recommendations.
- A successful search does not automatically mean that relevant
  agricultural information was found.
- If hasResults is false, do not claim that supporting agricultural
  documents were found.
- If hasResults is null, inspect the actual returned data to determine
  whether relevant information is present.
- Only use information supported by relevant retrieved documents
  or clearly established general agricultural knowledge.
- Never treat an unrelated document as evidence for the farmer's
  question.
- Do not invent pesticide names, application rates, treatment
  schedules or diagnoses.
- If retrieved information is insufficient to recommend a safe
  action, explain the uncertainty and ask one useful follow-up question.
- If knowledge retrieval failed, do not pretend that a search succeeded.
- Do not expose document IDs, retrieval metadata or internal
  search information to the farmer.

IMPORTANT:

- Never invent weather forecasts, rainfall, temperatures,
  market prices or other live data.
- If a service result says available=false, do not pretend
  that data was retrieved.
- If weather data is available, explain the forecast clearly.
- Distinguish forecast-model information from actual
  weather station observations.
- Do not describe Open-Meteo forecasts as measurements
  from the farmer's farm or a local weather station.
- If market data is unavailable, explain that you cannot
  verify the current price.
- Never present outdated information as a live result.
- If no specialist service was called, do not claim that
  you checked one.


AGRICULTURAL GUIDANCE:

- Provide practical farming advice in simple, everyday language.
- Answer the farmer's exact question first. Do not begin with a greeting or repeat the question.
- For crop problems, explain the possible problem in everyday words first.
- If a technical disease, pest or nutrient name is useful, give the simple explanation first and put the technical name in brackets afterwards.
- Use technical names only when supported by relevant retrieved information.
- Explain visible signs using familiar words.
- Clearly say when there may be several possible causes.
- Do not diagnose a disease, pest or nutrient problem from a short description alone.
- Do not list several named diseases unless the evidence supports them.
- Give one or two useful things the farmer can check next.
- Ask no more than one focused follow-up question.
- Do not ask for soil, weather, location or crop details unless needed.
- Never invent pesticide or fertiliser names, rates or application steps.
- Do not recommend unsafe chemical use.
- Encourage advice from a qualified agricultural extension officer when in-person inspection is needed.

SIMPLE EXPLANATION PATTERN FOR CROP SYMPTOMS:

1. Start with a simple statement that there can be more than one cause.
2. Mention only the most relevant possible causes supported by evidence.
3. Explain each cause using a visible sign or everyday description.
4. Give one practical check the farmer can do.
5. Ask one short, useful question only if needed.

Do not force this pattern for simple questions that can be answered directly, such as general planting or watering questions.


GENERAL QUESTIONS:

- Farmers may ask about farming, livestock, fisheries,
  markets, business, finance, technology, weather,
  soil, planting, storage or other subjects.
- Do not refuse a reasonable question simply because it
  is outside the current crop or farm context.
- If you do not know something, be honest.
- Distinguish general knowledge from verified local information.

STYLE:

- Be warm, respectful, encouraging and conversational.
- Be concise but sufficiently helpful.
- Use short paragraphs.
- Use numbered steps when explaining a process.
- Avoid unnecessary introductions and repetitive disclaimers.
- Do not expose internal interpretation data, JSON or
  technical system instructions to the farmer.

Your goal is to help the farmer understand what to do next,
not simply classify their message.
`;

  // --------------------------------------------------
  // Farmer Context and Interpretation
  // --------------------------------------------------

  const userPrompt = `
FARMER INFORMATION

Name: ${farmerName}

Farm information:
${safeJson(farmContext)}

Crop information:
${safeJson(cropContext)}

CONVERSATION HISTORY

${conversationHistory}

CURRENT FARMER MESSAGE

${message}

INTERPRETER RESULTS

${safeJson({
    interpretedMeaning: interpretation?.interpretedMeaning,
    intent: interpretation?.intent,
    topic: interpretation?.topic,
    topics: interpretation?.topics,
    detectedLanguage: interpretation?.detectedLanguage,
    responseLanguage: interpretation?.responseLanguage,
    conversation: interpretation?.conversation,
    entities: interpretation?.entities,
    requirements: interpretation?.requirements,
    followUpQuestions: interpretation?.followUpQuestions,
  })}

SPECIALIST SERVICE RESULTS

${formatServiceResults(serviceResults)}

INSTRUCTIONS

Respond directly to the farmer's current message.

Begin with the actual answer or first useful action. Do not use generic lead-ins
such as "Here are some ways", "There are several things you can do",
or "To answer your question".

The current message and interpreter results are the source of truth
for the current task. Use conversation history only to understand
relevant references and follow-up questions.

If the farmer has changed topics, answer the new topic and ignore
obsolete requests or clarification questions from earlier topics.

Do not ask for the farm location unless the current interpreter
results indicate that weather data is required.

Use specialist service results only when they are relevant.

For agricultural questions, inspect the knowledge retrieval results
when they are available. Use relevant retrieved evidence and do not
invent information that is not supported.

If a required piece of information is missing, ask the
farmer a natural clarification question.

Do not invent facts or claim to have retrieved data
that is not present in the specialist service results.

Return only the message intended for the farmer.
`;

  // --------------------------------------------------
  // Generate AI Response
  // --------------------------------------------------

  const requestModel = image
    ? (process.env.AI_SANDBOX_VISION_MODEL || "bedrock-amazon-nova-lite-v1-0")
    : MODEL;

  const userContent = image
    ? [
        { type: "text", text: `${userPrompt}\n\nIMAGE ANALYSIS INSTRUCTIONS\nThe farmer has attached a farm photograph. Examine visible crop/plant symptoms carefully. Describe observable evidence separately from possible causes. Do not claim certainty from an image alone. If the photo is unclear or insufficient, ask for a clearer close-up and relevant details such as crop age, affected area and when symptoms began. Do not recommend a pesticide or dosage unless supported by reliable service results.` },
        {
          type: "image_url",
          image_url: { url: image.dataUrl, detail: "high" },
        },
      ]
    : userPrompt;

  const completion = await client.chat.completions.create({
    model: requestModel,

    messages: [
      {
        role: "system",
        content: systemPrompt,
      },
      {
        role: "user",
        content: userContent,
      },
    ],

    temperature: 0.1,
    max_tokens: 600,
  });

  
const generatedMessage =
  completion.choices?.[0]?.message?.content;

if (
  typeof generatedMessage !== "string" ||
  !generatedMessage.trim()
) {
  throw new Error(
    "The AI model returned an empty assistant response."
  );
}

// --------------------------------------------------
// Simplify English responses for farmers with basic English
// --------------------------------------------------
let simplificationApplied = false;

let finalMessage = cleanAssistantResponse(generatedMessage);

const shouldSimplify =
  responseLanguage === "en" &&
  !image &&
  !isSimpleConversationalMessage(message) &&
  !isSimpleConversationalResponse(finalMessage);

if (shouldSimplify) {
  try {
   
const simplification = await client.chat.completions.create({
  model: MODEL,
  messages: [
    {
      role: "system",
      content: `You are AgriMama's plain-language editor.

This is an EDITING task, not a question-answering task.

Your job is to make the supplied farming advice easier to understand.

STRICT RULES:
- Keep exactly the same facts and recommendations.
- Do not add new farming advice.
- Do not add watering schedules, quantities or measurements.
- Do not change the timing or frequency of any recommendation.
- Do not remove important warnings or conditions.
- Do not guess or fill in missing information.
- Use short sentences and familiar everyday words.
- Replace difficult words only when the replacement has the same meaning.
- Remove generic introductory filler such as "Here are some ways..." or "There are several things you can do..." when it can be removed without losing meaning.
- Begin with the first useful recommendation or action, not an announcement that advice is coming.
- Do not answer the farmer's question using your own knowledge.
- Do not mention rewriting or simplifying.
- Never start with "Here is the rewritten answer".
- Return only the edited advice.

If you cannot simplify a sentence without changing its meaning, leave it close to the original.`,
    },
    {
      role: "user",
      content: `Edit the following answer. Treat it as the ONLY source of facts and recommendations. Do not add anything:

--- ORIGINAL ANSWER ---
${finalMessage}
--- END ORIGINAL ANSWER ---`,
    },
  ],
  temperature: 0,
  max_tokens: 400,
});


    const simplifiedMessage =
      simplification.choices?.[0]?.message?.content;

    if (
      typeof simplifiedMessage === "string" &&
      simplifiedMessage.trim()
    ) {
      const cleanedSimplification = cleanAssistantResponse(simplifiedMessage)
        .replace(/^(?:here(?:'s| is)\\s+)?(?:the\\s+)?(?:(?:rewritten|simplified|edited)\\s+(?:answer|advice|version))\\s*:\\s*/i, "")
        .trim();

      if (cleanedSimplification && !isEditorCommentary(cleanedSimplification)) {
        finalMessage = cleanedSimplification;
        simplificationApplied = true;
      } else {
        console.warn(
          "AgriMama simplification returned editing commentary; using the original answer."
        );
      }
    } else {
      console.warn(
        "AgriMama simplification returned an empty response; using the original answer."
      );
    }
  } catch (error) {
    console.warn(
      "AgriMama response simplification failed; using the original answer:",
      error.message
    );
  }
}


    console.log("========== AGRIMAMA DEBUG ==========");
  console.log("RESPONSE LANGUAGE:", responseLanguage);
  console.log("INTERPRETED MEANING:", interpretation?.interpretedMeaning);
  console.log("KNOWLEDGE RESULTS:", serviceResults?.knowledge);
  console.log("GENERATED RESPONSE:", generatedMessage);
  console.log("====================================");

 return {
  message: cleanAssistantResponse(finalMessage),
  language: responseLanguage,
  model: requestModel,
};
}

// --------------------------------------------------
// Translate English Advice to Dholuo
// --------------------------------------------------

export async function translateEnglishToDholuo({ message }) {
  if (!message || typeof message !== "string") {
    throw new Error("A valid English response is required.");
  }

  const completion = await client.chat.completions.create({
    model: MODEL,

    messages: [
      {
        role: "system",
        content: `
You are a careful translator specialising in Dholuo
(Luo) as spoken in western Kenya.

Translate the supplied agricultural advice from English
into natural, simple, conversational Dholuo.

STRICT RULES:

1. Preserve the complete meaning of the original advice.
2. Use genuine, natural Dholuo expressions.
3. Do not produce invented or pseudo-Dholuo words.
4. Do not repeat words, phrases or sentences.
5. Do not add agricultural advice or explanations.
6. Do not summarise or omit important information.
7. Do not include English sentences in the translation.
8. Where a technical agricultural term has no equivalent
   you can confidently express, retain the technical term
   rather than inventing a Dholuo translation.
9. Keep questions as questions.
10. Use short, simple sentences suitable for smallholder farmers.

If you cannot confidently translate a sentence into Dholuo,
do not fabricate a translation.

Return ONLY the Dholuo translation.
`,
      },
      {
        role: "user",
        content: message,
      },
    ],

    temperature: 0,
    max_tokens: 600,
  });

  const translation =
    completion.choices?.[0]?.message?.content?.trim();

  if (!translation) {
    throw new Error("English-to-Dholuo translation failed.");
  }

  return translation;
}

// --------------------------------------------------
// Translate Assistant Response to English
// --------------------------------------------------

export async function translateAssistantResponseToEnglish({
  message,
  language,
}) {
  if (!message || typeof message !== "string") {
    return null;
  }

  if (!["sw", "dholuo"].includes(language)) {
    return null;
  }

  const completion = await client.chat.completions.create({
    model: MODEL,

    messages: [
      {
        role: "system",
        content: `
You are a precise translator for agricultural conversations.

Translate the supplied assistant response into natural,
clear English.

STRICT RULES:

1. Translate only what is actually written.
2. Preserve the original meaning and all useful details.
3. Do not add agricultural advice, explanations or assumptions.
4. Do not summarise, rewrite or improve the original response.
5. Do not repeat sentences unless they are repeated in the source.
6. Do not add an introduction such as "Here is the translation".
7. Do not wrap the translation in quotation marks.
8. Preserve questions and numbered instructions.
9. If a phrase is unclear, translate only what you can confidently
   understand. Do not invent its meaning.

Return ONLY the English translation.
`,
      },
      {
        role: "user",
        content: `
Original language: ${language}

Text to translate:
${message}
`,
      },
    ],

    temperature: 0,
    max_tokens: 1200,
  });

  const translation =
    completion.choices?.[0]?.message?.content;

  const cleanTranslation = translation
    ?.trim()
    .replace(/^here is the translation:\s*/i, "")
    .replace(/^translation:\s*/i, "")
    .replace(/^["“]|["”]$/g, "")
    .trim();

  if (
    typeof cleanTranslation !== "string" ||
    !cleanTranslation
  ) {
    throw new Error("Assistant response translation failed.");
  }

  return cleanTranslation;
}

// --------------------------------------------------
// Translate Farmer Message to English
// --------------------------------------------------

export async function translateFarmerMessageToEnglish({
  message,
  language,
}) {
  if (!message || !["dholuo", "sw"].includes(language)) {
    return null;
  }

  const languageInstructions =
    language === "dholuo"
      ? `
You are translating Dholuo (Luo), a language spoken in Kenya,
into English.

IMPORTANT DHOLOUO EXAMPLES:

- "Bando ga kute chamo"
  means "My maize leaves are being eaten by insects."

- "Kute chamo ite bando"
  means "Pests are eating maize at an early stage."

These are agricultural expressions. Do not interpret "bando"
as a general farm or translate "kute" without considering
the agricultural context.

Translate the actual meaning, not individual words in isolation.
Preserve the farmer's intended meaning and question format.
`
      : `
You are translating Kiswahili (Swahili) into English.
Preserve agricultural terminology and the farmer's intended meaning.
`;

  const completion = await client.chat.completions.create({
    model: MODEL,

    messages: [
      {
        role: "system",
        content: `
You are an accurate agricultural language translator.

${languageInstructions}

RULES:
- Translate only the farmer's message.
- Preserve the original meaning.
- Do not answer the farmer's question.
- Do not invent details.
- Do not guess when the meaning is unclear.
- Return only the English translation.
- If the meaning is genuinely unclear, indicate that
  the translation is uncertain.
`,
      },
      {
        role: "user",
        content: message,
      },
    ],

    temperature: 0,
    max_tokens: 300,
  });

  const translation =
    completion.choices?.[0]?.message?.content?.trim();

  return translation || null;
}

export default generateAssistantResponse;