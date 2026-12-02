// Lambda jetable du spike (phase 0). Deux modes, choisis par la variable MODE :
// - "echo"   : répète la question reconstruite et l'intention reçue (test du nom d'appel et de la capture) ;
// - "claude" : appelle Claude et lit la réponse (la durée de l'appel n'est que dans les logs).
// Un appel direct avec { "bench": { "question": "…" } } mesure la latence de Claude sans passer par Alexa.
import Anthropic from "@anthropic-ai/sdk";
import { SSMClient, GetParameterCommand } from "@aws-sdk/client-ssm";
import { PREFIXES } from "./carriers.mjs";

const MODE = process.env.MODE ?? "echo";
const MODEL = process.env.CLAUDE_MODEL ?? "claude-haiku-5-5";
const MAX_TOKENS = Number(process.env.CLAUDE_MAX_TOKENS ?? 300);
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS ?? 6500);
const THINKING = process.env.CLAUDE_THINKING ?? "disabled"; // "disabled" | "adaptive"
const EFFORT = process.env.CLAUDE_EFFORT ?? "low";
const SKILL_ID = process.env.SKILL_ID;
const KEY_PARAM = process.env.ANTHROPIC_API_KEY_PARAM ?? "/alexa-claude/anthropic-api-key";
// En dessous de ce temps restant, une seconde tentative n'a aucune chance d'aboutir (p95 mesuré ≈ 2,2 s).
const RETRY_MIN_MS = 1500;

const SYSTEM = `Tu es Claude, et tu réponds à voix haute via une enceinte Alexa, en français.
Ta réponse sera lue par une synthèse vocale : l'utilisateur ne voit rien.
Réponds en 2 ou 3 phrases courtes, 60 mots au maximum. Commence directement par la réponse.
Tutoie l'utilisateur. N'utilise aucune mise en forme : pas de listes, de titres, de gras, d'émojis, de liens ni de parenthèses.
La question est une transcription vocale qui peut contenir des erreurs : interprète-la avec bon sens.`;

let coldStart = true;
let client;

async function getClient() {
  if (client) return client;
  const ssm = new SSMClient({});
  // ANTHROPIC_API_KEY ne sert qu'aux tests locaux ; dans la Lambda, la clé vient de SSM.
  const apiKey =
    process.env.ANTHROPIC_API_KEY ??
    (await ssm.send(new GetParameterCommand({ Name: KEY_PARAM, WithDecryption: true }))).Parameter.Value;
  client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 });
  return client;
}

// Erreurs passagères : coupure réseau (ECONNRESET, ETIMEDOUT, socket hang up…) ou erreur serveur (5xx, 529).
// Le délai coupé par le SDK n'en fait pas partie : le budget de temps est déjà consommé.
function isRetryable(err) {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return false;
  if (err instanceof Anthropic.APIConnectionError) return true;
  return err instanceof Anthropic.APIError && err.status >= 500;
}

// Une seule nouvelle tentative, immédiate, et seulement si elle tient dans ce qui reste de CLAUDE_TIMEOUT_MS.
async function createWithRetry(c, params) {
  const t0 = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await c.messages.create(params, { timeout: TIMEOUT_MS - (Date.now() - t0) });
      return { res, attempts: attempt };
    } catch (err) {
      const remainingMs = TIMEOUT_MS - (Date.now() - t0);
      if (attempt > 1 || !isRetryable(err) || remainingMs < RETRY_MIN_MS) {
        err.attempts = attempt;
        throw err;
      }
      log({ event: "retry", attempt, elapsedMs: Date.now() - t0, remainingMs, ...errorDetails(err) });
    }
  }
}

async function askClaude(question, thinking = THINKING) {
  const c = await getClient();
  const params = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: SYSTEM,
    output_config: { effort: EFFORT },
    messages: [{ role: "user", content: question }],
  };
  if (thinking === "disabled") params.thinking = { type: "disabled" };
  const t0 = Date.now();
  const { res, attempts } = await createWithRetry(c, params);
  const text = res.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();
  return { text, claudeMs: Date.now() - t0, attempts, stopReason: res.stop_reason, usage: res.usage };
}

function classifyError(err) {
  if (err instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (err instanceof Anthropic.APIConnectionError) return "network";
  if (err instanceof Anthropic.RateLimitError) return "rate_limit";
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return "auth";
  if (err instanceof Anthropic.APIError && err.status === 529) return "overloaded";
  if (err instanceof Anthropic.APIError && err.status === 402) return "credit";
  if (err instanceof Anthropic.APIError && err.status >= 500) return "server";
  if (err instanceof Anthropic.APIError) return `api_${err.status}`;
  return "unknown";
}

// Tout ce qu'il faut pour diagnostiquer, sans la clé API (elle n'apparaît ni dans le message ni dans la cause).
function errorDetails(err) {
  const cause = err?.cause;
  return {
    errorType: classifyError(err),
    errorName: err?.constructor?.name ?? err?.name,
    code: cause?.code ?? cause?.cause?.code ?? err?.code,
    httpStatus: err?.status,
    apiErrorType: err?.error?.error?.type,
    anthropicRequestId: err?.requestID,
    message: String(err?.message ?? err),
    cause: cause ? String(cause.message ?? cause) : undefined,
  };
}

// Message parlé et relance par type d'erreur ; sans relance, la session se ferme.
const ERROR_SPEECH = {
  timeout: ["Claude met trop de temps à répondre. Essaie une question plus courte.", "Tu peux reformuler ?"],
  network: ["Claude ne répond pas pour le moment. Réessaie dans un instant.", "Tu veux réessayer ?"],
  server: ["Claude ne répond pas pour le moment. Réessaie dans un instant.", "Tu veux réessayer ?"],
  overloaded: ["Claude est très demandé en ce moment. Réessaie dans un instant.", "Tu veux réessayer ?"],
  rate_limit: ["Claude est très demandé en ce moment. Réessaie dans un instant.", "Tu veux réessayer ?"],
  auth: ["Je n'arrive pas à me connecter à Claude : la clé d'accès est refusée. Il faut vérifier la configuration.", null],
  credit: ["Je n'arrive pas à me connecter à Claude : le crédit du compte est épuisé.", null],
};
const GENERIC_ERROR_SPEECH = ["Oups, quelque chose s'est mal passé. Réessaie plus tard.", null];

const escapeSsml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const toSpeech = (s) =>
  s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#`]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-•]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

function speak(text, { reprompt, end = false } = {}) {
  const ssml = (t) => ({ type: "SSML", ssml: `<speak>${escapeSsml(t)}</speak>` });
  return {
    version: "1.0",
    response: {
      outputSpeech: ssml(text),
      ...(reprompt && !end ? { reprompt: { outputSpeech: ssml(reprompt) } } : {}),
      shouldEndSession: end,
    },
  };
}

const log = (fields) => console.log(JSON.stringify({ coldStart, mode: MODE, ...fields }));

async function handleQuestion(intent, requestId) {
  // Alexa sépare les élisions (« l' imprimerie », « c' est ») : on recolle l'apostrophe au mot suivant.
  const query = (intent.slots?.query?.value ?? intent.slots?.libre?.value)?.replace(/(\p{L})\s*['’]\s+/gu, "$1'").trim();
  if (!query) {
    log({ event: "empty_query", requestId, intent: intent.name });
    return speak("Je n'ai pas compris la question. Tu peux répéter ?", { reprompt: "Tu peux répéter ?" });
  }
  const prefix = PREFIXES[intent.name] ?? "";
  const question = prefix ? `${prefix} ${query}` : query;

  if (MODE === "echo") {
    // Spike uniquement : on journalise le texte capté pour évaluer la reconnaissance.
    log({ event: "echo", requestId, intent: intent.name, query, question });
    return speak(`J'ai entendu : ${question}. Intention ${intent.name.replace(/Intent$/, "")}.`, {
      reprompt: "Pose une autre question.",
    });
  }

  try {
    const r = await askClaude(question);
    log({ event: "ask", requestId, intent: intent.name, question, claudeMs: r.claudeMs, attempts: r.attempts, stopReason: r.stopReason, usage: r.usage });
    return speak(toSpeech(r.text), { reprompt: "Autre chose ?" });
  } catch (err) {
    const details = errorDetails(err);
    log({ event: "error", requestId, intent: intent.name, question, attempts: err?.attempts ?? 1, ...details });
    const [text, reprompt] = ERROR_SPEECH[details.errorType] ?? GENERIC_ERROR_SPEECH;
    return reprompt ? speak(text, { reprompt }) : speak(text, { end: true });
  }
}

export async function handler(event) {
  try {
    if (event.bench) {
      const r = await askClaude(event.bench.question, event.bench.thinking ?? THINKING);
      log({ event: "bench", claudeMs: r.claudeMs, stopReason: r.stopReason, usage: r.usage, thinking: event.bench.thinking ?? THINKING });
      return { ...r, coldStart };
    }

    const appId = event.context?.System?.application?.applicationId ?? event.session?.application?.applicationId;
    if (SKILL_ID && appId !== SKILL_ID) throw new Error(`Skill ID inattendu : ${appId}`);

    const { request } = event;
    const requestId = request.requestId;

    switch (request.type) {
      case "LaunchRequest":
        log({ event: "launch", requestId });
        return speak(`Je t'écoute. Mode ${MODE === "echo" ? "écho" : "Claude"}.`, { reprompt: "Pose-moi ta question." });
      case "SessionEndedRequest":
        log({ event: "session_ended", requestId, reason: request.reason, error: request.error });
        return { version: "1.0", response: {} };
      case "IntentRequest": {
        const { intent } = request;
        if (intent.name.startsWith("Ask")) return await handleQuestion(intent, requestId);
        log({ event: intent.name, requestId });
        switch (intent.name) {
          case "AMAZON.StopIntent":
          case "AMAZON.CancelIntent":
          case "AMAZON.NavigateHomeIntent":
            return speak("Avec plaisir.", { end: true });
          case "AMAZON.HelpIntent":
            return speak("Pose une question en commençant par pourquoi, comment ou dis-moi.", { reprompt: "Qu'est-ce que tu veux savoir ?" });
          default:
            return speak("Je n'ai pas compris. Commence ta question par pourquoi, comment ou dis-moi.", { reprompt: "Tu peux répéter ?" });
        }
      }
      default:
        log({ event: "unknown_request", requestType: request.type });
        return speak("Requête non gérée.", { end: true });
    }
  } finally {
    coldStart = false;
  }
}
