/**
 * Cliente OpenAI-compatible (OpenCode Zen Proxy, etc.).
 * POST /v1/chat/completions
 */

import { DEFAULT_FUN_CONFIG } from '../constants.js';
import { sendsEffort } from './personaEffort.js';
import {
  isLlmDebugActive,
  logLlmCallStart,
  logLlmCallSuccess,
  logLlmCallError,
} from './llmLogger.js';
import { recordLlmCall } from './llmMetrics.js';

function joinUrl(baseUrl, path) {
  const base = String(baseUrl || DEFAULT_FUN_CONFIG.zenBaseUrl).replace(/\/+$/, '');
  let p = path.startsWith('/') ? path : `/${path}`;
  if (/\/v1$/i.test(base) && /^\/v1\//i.test(p)) p = p.slice(3);
  return `${base}${p}`;
}

function normalizeContent(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part?.type === 'text') return String(part.text || '');
        return String(part?.text || part?.content || '');
      })
      .join('')
      .trim();
  }
  if (content == null) return '';
  return String(content).trim();
}

/**
 * Política de redirect do fetch: `redirect: 'error'` quando explicitamente
 * pedido por opção ou por ambiente (`FUN_LLM_DISALLOW_REDIRECTS=1`).
 *
 * Um redirect 307/308 preserva método e corpo, então um endpoint que passa na
 * validação de host (loopback/allowlist) poderia reenviar o prompt com dados
 * reais para outro host. O gate vale para TODAS as chamadas quando ligado.
 *
 * @returns {boolean}
 */
export function shouldDisallowRedirects(disallowRedirects = false) {
  if (disallowRedirects === true) return true;
  return String(process.env.FUN_LLM_DISALLOW_REDIRECTS || '').trim() === '1';
}

/**
 * Detecta rascunho / raciocínio incompleto (comum em DeepSeek free).
 * Ex.: "Mas \"cair duro\" pode ser" · "Assim, em português"
 *
 * `options.minChars` ajusta o piso de tamanho (default 12). A persona
 * conversacional passa 1: "kkkk" e "oi" são respostas legítimas de grupo.
 */
export function looksLikeIncompleteOrMeta(text, options = {}) {
  const s = String(text || '').trim();
  const minChars = Math.max(1, Math.floor(Number(options.minChars) || 12));
  if (!s) return true;
  if (s.length < minChars) return true;

  // meta / planning / raciocínio em inglês (DeepSeek thinking)
  if (
    /\b(I need|we are|the user|therefore|let me|shouldn'?t|in Portuguese|as an AI|the answer|funny line|write a|thinking|as listed|the list shows|we need to|we should|valid archetypes|prefer(ence)? is|avoid simply|generate a single|JSON event|itself\?|Actually|That's \d|Count characters|All good|Now output)\b/i.test(
      s
    )
  ) {
    return true;
  }
  if (/\b(category uma das|companyId DEVE|coerente com a empresa|archetype DEVE)\b/i.test(s)) {
    return true;
  }
  // trecho curto de inglês sem pt-BR (rascunho de reasoning)
  if (
    s.length < 80 &&
    !/[áàâãéêíóôõúç]/i.test(s) &&
    /\b(the|list|shows|exactly|should|would|could|must)\b/i.test(s)
  ) {
    return true;
  }
  if (
    /\b(em português|em portugues|assim,?$|outra ideia|posso (escrever|dizer|brincar)|vou (escrever|criar|focar|com|usar)|preciso (escrever|criar|gerar)|a frase (poderia|seria|tem)|algo como|tipo assim|respond[ae] somente|só o texto|so o texto)\b/i.test(
      s
    )
  ) {
    return true;
  }
  // fragmento de brainstorm
  if (/\b(pode ser|seria|talvez)\s*$/i.test(s)) return true;
  if (/^(mas|assim|então|entao|tipo|algo|talvez|porque|pois)\b/i.test(s) && s.length < 55) {
    return true;
  }
  // aspas abertas / frase cortada
  const quotes = (s.match(/["“”']/g) || []).length;
  if (quotes % 2 === 1) return true;
  if (/[,:;]\s*$/.test(s) && !/[.!?…)]$/.test(s) && s.length < 80) return true;
  // só instrução curta
  if (/^(ok|certo|claro|sim|não|nao)[.!]?\s*$/i.test(s)) return true;
  // eco de system prompt (lista de features)
  if (/\bcen[aá]rios?\s*:/i.test(s)) return true;
  if (/cancelamento absurdo/i.test(s) && /fofoca|or[aá]culo|roleta/i.test(s)) return true;
  if (/fofoca falsa.*or[aá]culo|or[aá]culo insano.*conspir/i.test(s)) return true;
  // eco de instrução de formato
  if (/\b\d\s*[–-]\s*\d\s*frases?\b/i.test(s) && s.length < 80) return true;
  if (/\b(frases?\s+completas?|s[oó]\s+o\s+texto\s+final|m[aá]x\.?\s*\d+\s*chars?)\b/i.test(s) && s.length < 100) {
    return true;
  }
  // preâmbulo de assistente / eco do pedido
  if (
    /^(aqui vai|segue (o )?(roteiro|texto)|roteiro besteirol|no tom (que|pastel)|como (voc[eê] )?pediu|conforme o pedido)\b/i.test(
      s
    )
  ) {
    return true;
  }
  if (/\bno tom (pastel[aã]o )?que voc[eê] pediu\b/i.test(s)) return true;

  return false;
}

/**
 * Escolhe a melhor linha “final” de um bloco de reasoning.
 */
function pickBestFromReasoning(reasoning) {
  const block = String(reasoning || '').trim();
  if (!block) return '';

  // 1) marcadores explícitos de resposta final
  const marked = block.match(
    /(?:^|\n)\s*(?:resposta|final|frase|output|answer)\s*[:：]\s*(.+)$/im
  );
  if (marked?.[1]) {
    const c = marked[1].replace(/^["'“”]+|["'“”]+$/g, '').trim();
    if (c && !looksLikeIncompleteOrMeta(c)) return c.slice(0, 400);
  }

  // 2) última linha entre aspas que pareça frase completa
  const quoted = [...block.matchAll(/["“]([^"”\n]{16,200})["”]/g)].map((m) => m[1].trim());
  for (let i = quoted.length - 1; i >= 0; i -= 1) {
    if (!looksLikeIncompleteOrMeta(quoted[i])) return quoted[i];
  }

  // 3) linhas de trás pra frente: completa, pt-BR, sem meta
  const lines = block
    .split(/\n+/)
    .map((l) =>
      l
        .replace(/^["'“”«»]+|["'“”«»]+$/g, '')
        .replace(/^(final|answer|resposta|frase|output)\s*[:：]\s*/i, '')
        .trim()
    )
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let l = lines[i];
    if (l.length < 16 || l.length > 320) continue;
    if (looksLikeIncompleteOrMeta(l)) continue;
    // prefere frase que “fecha” e não é inglês de raciocínio
    if (/\b(I |we |the user|need |should |would )\b/i.test(l) && !/[áàâãéêíóôõúç]/i.test(l)) {
      continue;
    }
    if (/[.!?…)]$|kkk|rs\b|haha/i.test(l) || l.length >= 28) {
      return l;
    }
  }

  // 4) nenhuma linha boa → vazio (cascade usa Ollama/template)
  return '';
}

/**
 * Remove blocos de raciocínio (<thinking>, <think>, <thought>, <reasoning>)
 * preservando a resposta final do modelo (Claude Sonnet thinking, DeepSeek, Qwen, etc.).
 */
export function stripThinkingTags(text) {
  const s = String(text || '');
  if (!s) return '';
  return s
    .replace(/```(?:thought|thinking|reasoning)[\s\S]*?```/gi, '')
    .replace(/<(?:thinking|think|thought|reasoning)>[\s\S]*?<\/(?:thinking|think|thought|reasoning)>/gi, '')
    .replace(/^<(?:thinking|think|thought|reasoning)>[\s\S]*$/gi, '')
    .trim();
}

/**
 * Extrai o conteúdo dentro de tags de raciocínio se presente no texto.
 */
export function extractThinkingContent(text) {
  const s = String(text || '');
  if (!s) return '';
  const match = s.match(/<(?:thinking|think|thought|reasoning)>([\s\S]*?)<\/(?:thinking|think|thought|reasoning)>/i);
  return match ? match[1].trim() : '';
}

/**
 * Extrai objeto JSON embutido em prosa/reasoning (DeepSeek thinking).
 * Preferência: último bloco {...} parseável com chaves úteis.
 */
export function extractJsonBlob(text) {
  const s = String(text || '');
  if (!s.includes('{')) return '';
  // fenced ```json ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    const inner = fence[1].trim();
    try {
      JSON.parse(inner);
      return inner;
    } catch {
      /* try brace scan */
    }
  }
  let best = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== '{') continue;
    let depth = 0;
    for (let j = i; j < s.length; j += 1) {
      const ch = s[j];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const slice = s.slice(i, j + 1);
          try {
            const obj = JSON.parse(slice);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
              // rejeita schema de exemplo do prompt: {"title":"..."} ou {"type":"reply","text":"..."}
              const values = Object.values(obj).map((v) => String(v ?? ''));
              if (values.every((v) => !v || v === '...' || /^\.+$/.test(v))) continue;
              if (values.some((v) => v === '...' || /^\.+$/.test(v) || v === 'texto para narrar')) continue;
              if (values.some((v) => /\|/.test(v) && /combustivel|municao|arma/.test(v))) continue;
              const keys = Object.keys(obj);
              // extract/memory: {"facts":[...]} ou single-key wrappers como {"line":"..."}
              if (
                keys.some((k) => /^(facts|items|data)$/i.test(k)) &&
                Array.isArray(obj.facts || obj.items || obj.data)
              ) {
                best = slice;
                // facts wrapper vence inner objects; pode parar cedo se for o root
              } else if (keys.some((k) => /^(line|title|body|archetype|category|companyId)$/i.test(k))) {
                if (keys.includes('line')) {
                  const line = String(obj.line || '').trim();
                  if (line && line !== '...' && line !== 'texto final') {
                    best = slice;
                  }
                } else {
                  const title = String(obj.title || '');
                  if (title && !/DEVE|one of|listados|omit/i.test(title)) {
                    best = slice;
                  }
                }
              } else if (!best && keys.length >= 1 && values.some((v) => v && v !== '...' && !/^\.+$/.test(v))) {
                best = slice;
              }
            }
          } catch {
            /* keep scanning */
          }
          break;
        }
      }
    }
  }
  return best;
}

/**
 * Só JSON de invent/market — nunca prosa de reasoning (evita eco do system).
 */
export function extractJsonFromChat(data) {
  if (!data || typeof data !== 'object') return '';
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  if (!choice) return '';
  const msg = choice.message || {};
  const rawContent = normalizeContent(msg.content ?? choice.text ?? '');
  let reasoning = normalizeContent(
    msg.reasoning_content || msg.reasoning || msg.thinking || choice.reasoning || ''
  );
  if (!reasoning && rawContent) {
    reasoning = extractThinkingContent(rawContent);
  }
  const cleanContent = stripThinkingTags(rawContent);

  return (
    extractJsonBlob(cleanContent) ||
    extractJsonBlob(rawContent) ||
    extractJsonBlob(reasoning) ||
    extractJsonBlob(`${cleanContent}\n${reasoning}`) ||
    ''
  );
}

/**
 * Extrai texto final. Modelos free (DeepSeek) costumam encher reasoning_content
 * e deixar content vazio ou com fragmento — NÃO devolver rascunho.
 * Thinking models: JSON de invent costuma estar no content ou no fim do reasoning.
 */
export function extractChatText(data, options = {}) {
  if (!data || typeof data !== 'object') return '';
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  if (!choice) return '';

  // Persona conversacional responde curto de propósito ("kkkk", "oi"): nesse
  // caminho o piso de tamanho cai para 1 e só as heurísticas de lixo barram.
  const minChars = options.allowShortText === true ? 1 : 12;

  const msg = choice.message || {};
  const rawContent = normalizeContent(msg.content ?? choice.text ?? '');
  let reasoning = normalizeContent(
    msg.reasoning_content || msg.reasoning || msg.thinking || choice.reasoning || ''
  );
  if (!reasoning && rawContent) {
    reasoning = extractThinkingContent(rawContent);
  }
  const content = stripThinkingTags(rawContent);

  // 1) JSON explícito no content (se o modelo devolveu JSON no content)
  const jsonFromContent = extractJsonBlob(content);
  if (jsonFromContent) return jsonFromContent;

  // 2) Content limpo (flavor pt-BR, persona texto livre) — se o content é bom, usa ele!
  if (content && !looksLikeIncompleteOrMeta(content, { minChars })) return content;

  // 3) Se o content era vazio ou meta/incompleto, tenta JSON no reasoning (thinking models como DeepSeek)
  const jsonFromReasoning = extractJsonBlob(reasoning);
  if (jsonFromReasoning) return jsonFromReasoning;

  // 4) Reasoning com frase final boa (só flavor; invent usa extractJsonFromChat)
  if (reasoning) {
    const fromReason = pickBestFromReasoning(reasoning);
    if (fromReason && !looksLikeIncompleteOrMeta(fromReason)) return fromReason;
  }

  // content incompleto / meta: rejeita (cascade Ollama/template)
  return '';
}

/**
 * @param {object} opts
 * @param {string} [opts.baseUrl] — ex. http://localhost:20128/v1
 * @param {string} [opts.model]
 * @param {string} [opts.prompt]
 * @param {string} [opts.system]
 * @param {string[]|string} [opts.images] — URLs ou data URLs base64 (`data:image/...;base64,...`)
 * @param {string[]|string} [opts.audios] — URLs ou data URLs base64 (`data:audio/...;base64,...`)
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.temperature]
 * @param {string} [opts.apiKey]
 * @param {typeof fetch} [opts.fetchImpl]
 * @returns {Promise<string>}
 */
/**
 * Proxies com modelo pré-configurado podem ignorar sampling.
 * O esforço de raciocínio é independente dos parâmetros de amostragem.
 */
export async function openaiChatComplete({
  baseUrl = DEFAULT_FUN_CONFIG.zenBaseUrl,
  model = DEFAULT_FUN_CONFIG.zenModel,
  prompt,
  system = '',
  images = [],
  audios = [],
  timeoutMs = 20_000,
  maxTokens = 400,
  temperature = 0.85,
  apiKey = '',
  /** Força resposta JSON (OpenAI-compat: response_format json_object). */
  jsonMode = false,
  /**
   * true = só devolve JSON (invent/market). Sem prosa de reasoning.
   * Evita eco "category uma das…" virar invent.
   */
  jsonOnly = false,
  /**
   * Persona conversacional: aceita resposta curta ("kkkk", "oi") em vez de
   * tratá-la como rascunho. Default false — tarefas criativas continuam
   * exigindo >= 12 caracteres para não aceitar reasoning truncado.
   */
  allowShortText = false,
  /**
   * false = não envia temperature/top_p (proxy com knobs fixos).
   * Também omite max_tokens para proxies que gerenciam o orçamento.
   * default true; Fun passa false via config.zenSendSamplingParams.
   */
  sendSamplingParams = true,
  reasoningEffort = 'default',
  fetchImpl,
  signal = null,
  task = '',
  scopeKey = '',
  userJid = '',
  debugMode = undefined,
  debug = undefined,
  logger = null,
  logFn = null,
  configPath = undefined,
  /**
   * Opt-in estreito para conteúdo sensível (ex.: transcrição de áudio):
   * mantém model/status/duração/tokens na telemetria, mas zera os previews de
   * prompt/resposta e a mensagem de erro persistida, e suprime os logs de debug
   * que ecoariam o conteúdo. Default false — nenhum outro turno muda.
   */
  redactContent = false,
  /**
   * Bloqueia redirects HTTP. Um 307/308 reenvia o corpo (prompt + mídia) para o
   * destino do cabeçalho `Location`, que pode estar fora do host já validado —
   * então quem valida allowlist (probes live) precisa `redirect: 'error'`.
   * Ativável por opção ou por `FUN_LLM_DISALLOW_REDIRECTS=1`.
   */
  disallowRedirects = false,
} = {}) {
  const userText = String(prompt ?? '').trim();
  const rawImages = Array.isArray(images) ? images : (images ? [images] : []);
  const validImages = rawImages.filter((img) => typeof img === 'string' && img.trim().length > 0);
  const rawAudios = Array.isArray(audios) ? audios : (audios ? [audios] : []);
  const validAudios = rawAudios.filter((audio) => typeof audio === 'string' && audio.trim().length > 0);

  if (!userText && validImages.length === 0 && validAudios.length === 0) return '';

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('fetch-unavailable');
  }

  const messages = [];
  if (String(system || '').trim()) {
    messages.push({ role: 'system', content: String(system).trim() });
  }

  if (validImages.length > 0 || validAudios.length > 0) {
    const content = [];
    if (userText) {
      content.push({ type: 'text', text: userText });
    }
    for (const img of validImages) {
      const cleanImg = img.trim();
      const url = cleanImg.startsWith('data:') || cleanImg.startsWith('http://') || cleanImg.startsWith('https://')
        ? cleanImg
        : `data:image/jpeg;base64,${cleanImg}`;
      content.push({ type: 'image_url', image_url: { url } });
    }
    for (const audio of validAudios) {
      const cleanAudio = audio.trim();
      const dataUrl = cleanAudio.startsWith('data:')
        ? cleanAudio
        : `data:audio/wav;base64,${cleanAudio}`;
      const match = dataUrl.match(/^data:audio\/(wav|x-wav|mpeg|mp3);base64,([a-z0-9+/=]+)$/i);
      if (!match) continue;
      const format = /wav/i.test(match[1]) ? 'wav' : 'mp3';
      content.push({ type: 'input_audio', input_audio: { data: match[2], format } });
    }
    messages.push({ role: 'user', content });
  } else {
    messages.push({ role: 'user', content: userText });
  }

  const headers = {
    'Content-Type': 'application/json',
  };
  const effectiveKey = String(apiKey || '').trim() ||
    process.env.ZEN_API_KEY ||
    process.env.OPENAI_API_KEY ||
    (/localhost:20128|127\.0\.0\.1:20128/i.test(baseUrl) ? 'local-zen-dev-token' : '');
  if (effectiveKey) {
    headers.Authorization = `Bearer ${effectiveKey}`;
  }

  const controller = new AbortController();
  const ms = Math.max(500, Math.floor(Number(timeoutMs) || 20_000));
  const timer = setTimeout(() => controller.abort(), ms);
  const onExternalAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener?.('abort', onExternalAbort, { once: true });
    }
  }

  // Conteúdo sensível (transcrição) não pode ir para log de debug: nesse caminho
  // só a telemetria agregada (model/status/duração/tokens) permanece.
  const isDebug = isLlmDebugActive({ debugMode, debug, logger, configPath }) && !redactContent;
  const requestUrl = joinUrl(baseUrl, '/v1/chat/completions');
  const effectiveModel = String(model || DEFAULT_FUN_CONFIG.zenModel);
  const startTime = Date.now();

  if (isDebug) {
    logLlmCallStart({
      provider: 'openai',
      model: effectiveModel,
      url: requestUrl,
      task,
      prompt: userText,
      system,
      maxTokens: sendSamplingParams !== false ? maxTokens : undefined,
      temperature: sendSamplingParams !== false ? temperature : undefined,
      imagesCount: validImages.length,
      audiosCount: validAudios.length,
      jsonMode,
      logFn,
      logger,
    });
  }

  try {
    const body = {
      model: effectiveModel,
      messages,
      stream: false,
    };
    if (sendSamplingParams !== false) {
      body.max_tokens = Math.max(32, Math.min(4000, Math.floor(Number(maxTokens) || 400)));
      body.temperature = Number.isFinite(Number(temperature)) ? Number(temperature) : 0.85;
    }
    if (jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    if (sendsEffort(reasoningEffort)) body.reasoning_effort = reasoningEffort;
    const send = () => fetchFn(requestUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      // `redirect: 'error'` faz o fetch rejeitar em vez de reenviar o corpo para
      // o destino do `Location`. Default do Node é `follow` (até 20 saltos).
      ...(shouldDisallowRedirects(disallowRedirects)
        ? { redirect: 'error' }
        : {}),
    });

    let res = await send();
    let errBody = res.ok ? '' : await res.text().catch(() => '');
    // Uma única repetição no mesmo prazo quando o proxy recusa explicitamente o parâmetro.
    if (body.reasoning_effort && [400, 422].includes(res.status) &&
        /\breasoning_effort\b/i.test(errBody) &&
        /unsupported|not supported|does not support|unknown|unrecognized|not permitted|extra_forbidden|invalid[_ ](?:value|parameter)|not allowed|unexpected keyword|not a valid/i.test(errBody) &&
        !controller.signal.aborted) {
      delete body.reasoning_effort;
      res = await send();
      errBody = res.ok ? '' : await res.text().catch(() => '');
    }
    if (!res.ok) {
      throw new Error(`openai-http-${res.status}${errBody ? `: ${errBody.slice(0, 160)}` : ''}`);
    }

    const data = await res.json();
    let resultText = '';
    if (jsonOnly) {
      const only = extractJsonFromChat(data);
      if (only) {
        resultText = only;
      } else {
        // content truncado sem fechar } — ainda tenta extractChatText/json blob
        const content = normalizeContent(data?.choices?.[0]?.message?.content || '');
        if (content && content.includes('{')) resultText = content;
      }
    } else {
      resultText = extractChatText(data, { allowShortText });
    }

    if (isDebug) {
      logLlmCallSuccess({
        provider: 'openai',
        model: effectiveModel,
        task,
        durationMs: Date.now() - startTime,
        status: res.status,
        output: resultText,
        logFn,
        logger,
      });
    }

    const durationMs = Date.now() - startTime;
    const usage = data?.usage || {};
    const promptTokens = Number(usage.prompt_tokens) || Math.max(1, Math.ceil((userText.length + (system?.length || 0)) / 4));
    const completionTokens = Number(usage.completion_tokens) || Math.max(1, Math.ceil(resultText.length / 4));
    const totalTokens = Number(usage.total_tokens) || (promptTokens + completionTokens);

    try {
      recordLlmCall({
        createdAt: startTime,
        scopeKey,
        userJid,
        task: task || 'openai',
        provider: 'zen',
        model: effectiveModel,
        status: 'success',
        promptTokens,
        completionTokens,
        totalTokens,
        durationMs,
        // Conteúdo sensível: previews e erro persistidos ficam vazios; o resto
        // (model/status/tokens/duração) continua observável.
        promptPreview: redactContent ? '' : (userText || system),
        responsePreview: redactContent ? '' : resultText,
        errorMessage: '',
      });
    } catch {
      // Safe ignore
    }

    return resultText;
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    const reportedErr = isTimeout ? new Error(`openai-timeout-${ms}ms`) : err;
    if (isTimeout) reportedErr.name = 'AbortError';

    const durationMs = Date.now() - startTime;
    const estPromptTokens = Math.max(1, Math.ceil((userText.length + (system?.length || 0)) / 4));

    try {
      recordLlmCall({
        createdAt: startTime,
        scopeKey,
        userJid,
        task: task || 'openai',
        provider: 'zen',
        model: effectiveModel,
        status: isTimeout ? 'timeout' : 'error',
        promptTokens: estPromptTokens,
        completionTokens: 0,
        totalTokens: estPromptTokens,
        durationMs,
        promptPreview: redactContent ? '' : (userText || system),
        responsePreview: '',
        // errBody de provedor pode ecoar o prompt; no caminho redigido não persiste.
        errorMessage: redactContent ? '' : (reportedErr?.message || String(reportedErr)),
      });
    } catch {
      // Safe ignore
    }

    if (isDebug) {
      logLlmCallError({
        provider: 'openai',
        model: effectiveModel,
        task,
        durationMs,
        error: reportedErr,
        logFn,
        logger,
      });
    }

    throw reportedErr;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener?.('abort', onExternalAbort);
    }
  }
}

/**
 * Health check do proxy Zen.
 */
export async function openaiPing({
  baseUrl = DEFAULT_FUN_CONFIG.zenBaseUrl,
  timeoutMs = 3_000,
  fetchImpl,
  disallowRedirects = false,
} = {}) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') return { ok: false, reason: 'fetch-unavailable' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(300, timeoutMs));
  const redirectOption = shouldDisallowRedirects(disallowRedirects) ? { redirect: 'error' } : {};
  try {
    // prefer /health, fallback /v1/models
    let res = await fetchFn(joinUrl(baseUrl, '/health'), {
      method: 'GET',
      signal: controller.signal,
      ...redirectOption,
    }).catch(() => null);

    if (!res || !res.ok) {
      res = await fetchFn(joinUrl(baseUrl, '/v1/models'), {
        method: 'GET',
        signal: controller.signal,
        ...redirectOption,
      });
    }
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      reason: err?.name === 'AbortError' ? 'timeout' : err?.message || 'error',
    };
  } finally {
    clearTimeout(timer);
  }
}
