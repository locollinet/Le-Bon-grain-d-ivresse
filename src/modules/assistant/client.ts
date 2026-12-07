import {
  sanitizeForPrivacy,
  TOOLS,
  type AssistantToolContext,
} from './tools';
import { buildAssistantSnapshot } from './snapshot';
import type {
  AssistantAnswer,
  AssistantContent,
  AssistantFeedbackPayload,
  AssistantRequestBody,
  AssistantServerResponse,
  AssistantToolName,
  ResultCard,
} from './types';

export const MAX_HISTORY_TURNS = 16;
const MAX_CLIENT_ROUNDS = 5;
const REQUEST_TIMEOUT_MS = 65_000;

const TOOL_STEP_LABELS: Record<AssistantToolName, string> = {
  search_catalog_and_stock: 'Je consulte le catalogue et le stock temps réel…',
  logistics_and_deliveries: 'Je vérifie les réceptions et remises clients…',
  stock_alerts_and_advances: 'J’analyse les déficits et le capital en avance…',
  profitability_and_pricing: 'Je calcule les marges nettes et benchmarks…',
  customer_insights_and_recap: 'J’analyse l’historique des clients…',
  accounting_and_vat: 'Je vérifie la TVA et les factures à émettre…',
  domains_and_purchase_orders: 'Je consulte les domaines et bons de commande…',
  prepare_operation: 'Je vérifie les doublons et prépare le formulaire…',
};

function generateQuestionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `q_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export function trimHistorySafely(
  history: AssistantContent[],
  maxTurns = MAX_HISTORY_TURNS
): AssistantContent[] {
  if (history.length <= maxTurns) return history;
  let start = history.length - maxTurns;
  while (start < history.length) {
    const turn = history[start];
    const isPlainUserTurn =
      turn.role === 'user' &&
      turn.parts.some((p) => typeof p.text === 'string' && p.text.trim().length > 0) &&
      !turn.parts.some((p) => Boolean(p.functionResponse));
    if (isPlainUserTurn) {
      return history.slice(start);
    }
    start += 1;
  }
  return history.slice(-1);
}

class AssistantHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function postAssistant(
  url: string,
  body: unknown,
  questionId?: string
): Promise<unknown> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (questionId) {
    headers['X-Question-Id'] = questionId;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AssistantHttpError(
        504,
        'Délai de réponse dépassé (> 65 s) lors de la requête serveur.'
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  const rawText = await response.text();
  const contentType = response.headers.get('content-type') || 'inconnu';
  if (!rawText.trim()) {
    throw new AssistantHttpError(
      response.status,
      `Réponse vide du serveur (HTTP ${response.status}, type ${contentType}). Vérifiez que le serveur Express tourne bien.`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    console.error('[assistant] Non-JSON server response', {
      status: response.status,
      contentType,
      redirected: response.redirected,
      snippet: rawText.slice(0, 160),
    });
    throw new AssistantHttpError(
      response.status,
      `Réponse invalide du serveur (HTTP ${response.status}, type ${contentType}) : impossible de lire le JSON.`
    );
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    (parsed as { kind?: unknown }).kind === 'error' &&
    typeof (parsed as { error?: unknown }).error === 'string'
  ) {
    const errPayload = parsed as { status?: unknown; error: string };
    throw new AssistantHttpError(
      typeof errPayload.status === 'number' ? errPayload.status : 503,
      errPayload.error
    );
  }

  if (!response.ok) {
    const errObj = parsed as { error?: string };
    throw new AssistantHttpError(
      response.status,
      errObj?.error || `Erreur serveur HTTP ${response.status}.`
    );
  }

  return parsed;
}

function isValidServerResponse(
  data: unknown
): data is Exclude<AssistantServerResponse, { kind: 'error' }> {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  if (obj.kind === 'answer') {
    return Boolean(obj.answer && typeof obj.answer === 'object');
  }
  if (obj.kind === 'tool_calls') {
    return (
      Array.isArray(obj.calls) &&
      Boolean(obj.modelContent && typeof obj.modelContent === 'object')
    );
  }
  return false;
}

export interface AskAssistantResult {
  questionId: string;
  model: string;
  mode: 'gemini' | 'offline';
  usedSnapshot: boolean;
  answer: AssistantAnswer;
  cards: ResultCard[];
  history: AssistantContent[];
}

function dedupeCards(cards: ResultCard[]): ResultCard[] {
  const map = new Map<string, ResultCard>();
  for (const card of cards) {
    map.set(card.id, card);
  }
  return Array.from(map.values());
}

export async function askAssistant(params: {
  question: string;
  history: AssistantContent[];
  ctx: AssistantToolContext;
  onStep?: (label: string) => void;
}): Promise<AskAssistantResult> {
  const { question, ctx, onStep } = params;
  const questionId = generateQuestionId();
  const allowedTools: AssistantToolName[] = ['prepare_operation'];
  const contextSnapshot = buildAssistantSnapshot(ctx);

  let workingHistory: AssistantContent[] = trimHistorySafely([
    ...params.history,
    { role: 'user', parts: [{ text: question.trim() }] },
  ]);

  let lockedModel: string | undefined;
  const collectedCards: ResultCard[] = [];
  const usedTools = new Set<AssistantToolName>();

  onStep?.('Analyse de la base en direct…');

  for (let round = 0; round < MAX_CLIENT_ROUNDS; round++) {
    const reqBody: AssistantRequestBody = {
      questionId,
      history: workingHistory,
      allowedTools,
      scope: {
        activeTab: ctx.activeTab,
        anonymizeClients: ctx.settings.anonymizeClients,
        userLabel: 'Romain Becker',
      },
      contextSnapshot,
      lockedModel,
      toolRound: round,
    };

    const raw = await postAssistant('/api/ai/assistant', reqBody, questionId);
    if (!isValidServerResponse(raw)) {
      throw new Error('Format de réponse assistant inattendu.');
    }

    lockedModel = raw.model;

    if (raw.kind === 'answer') {
      const finalHistory = trimHistorySafely([
        ...workingHistory,
        { role: 'model', parts: [{ text: raw.answer.text }] },
      ]);
      return {
        questionId,
        model: raw.model,
        mode: 'gemini',
        usedSnapshot: true,
        answer: {
          ...raw.answer,
          usedTools: Array.from(usedTools),
        },
        cards: dedupeCards(collectedCards),
        history: finalHistory,
      };
    }

    // Conservation intacte de modelContent (inclut thought / thoughtSignature)
    workingHistory = [...workingHistory, raw.modelContent];

    const responseParts: AssistantContent['parts'] = [];
    for (const call of raw.calls) {
      const tool = TOOLS[call.name];
      if (!tool) continue;

      usedTools.add(call.name);
      onStep?.(TOOL_STEP_LABELS[call.name] ?? `Exécution de ${call.name}…`);

      const rawOutput = await tool.run(ctx, call.args);
      const cards = tool.toCards(rawOutput, ctx);
      collectedCards.push(...cards);

      const safeOutputForModel = sanitizeForPrivacy(
        rawOutput,
        ctx.settings.anonymizeClients
      );

      responseParts.push({
        functionResponse: {
          id: call.id,
          name: call.name,
          response: { result: safeOutputForModel },
        },
      });
    }

    workingHistory = [
      ...workingHistory,
      { role: 'user', parts: responseParts },
    ];
    onStep?.('Synthèse de la réponse…');
  }

  throw new Error(
    "L'assistant a atteint le nombre maximum d'étapes pour cette question."
  );
}

export async function sendAssistantFeedback(
  payload: AssistantFeedbackPayload
): Promise<void> {
  await postAssistant('/api/ai/assistant/feedback', payload);
}
