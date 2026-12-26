const OpenAI = require('openai')
const logger = require('./logger')

// Groq et Gemini exposent tous les deux une API compatible OpenAI, donc on
// réutilise le même client, juste avec une baseURL différente. Ordre d'essai :
// Groq (gratuit, rapide) → Gemini (gratuit, secours si Groq échoue).
// Module partagé entre l'extracteur IA du scraping et le chatbot ScholarBot.
const PROVIDERS = [
  process.env.GROQ_API_KEY && {
    name: 'Groq',
    model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    client: new OpenAI({ apiKey: process.env.GROQ_API_KEY, baseURL: 'https://api.groq.com/openai/v1' }),
  },
  process.env.GEMINI_API_KEY && {
    name: 'Gemini 2.5 Flash',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    client: new OpenAI({
      apiKey: process.env.GEMINI_API_KEY,
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    }),
  },
].filter(Boolean)

if (PROVIDERS.length === 0) {
  logger.warn('[llm] Aucune clé IA configurée (GROQ_API_KEY / GEMINI_API_KEY) — fonctionnalités IA désactivées')
}

/**
 * Extrait le premier bloc JSON valide d'une réponse — au cas où un modèle
 * ignore la consigne "JSON pur" et entoure sa réponse de texte/```json.
 */
function parseJsonLoose(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    const match = raw.match(/\{[\s\S]*\}/)
    if (match) return JSON.parse(match[0])
    throw new Error('Réponse IA non parsable en JSON')
  }
}

/**
 * Extrait un délai d'attente suggéré depuis un message d'erreur de rate-limit
 * Groq (ex: "Please try again in 4.535s"), sinon retourne un délai par défaut.
 */
function extractRetryDelayMs(error, attempt) {
  const headers = error?.headers || error?.response?.headers || {}
  const retryAfter = headers['retry-after'] || headers['Retry-After']
  if (retryAfter && Number.isFinite(Number(retryAfter))) return Math.min(60000, Math.ceil(Number(retryAfter) * 1000))
  const message = error?.message || ''
  const match = /try again in ([\d.]+)s/i.exec(message)
  if (match) return Math.min(60000, Math.ceil(parseFloat(match[1]) * 1000) + 500)
  return Math.min(30000, 1500 * (2 ** attempt))
}

function isRetryableError(error) {
  const status = error?.status || error?.response?.status
  return status === 408 || status === 425 || status === 429 || status >= 500
    || ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ECONNREFUSED'].includes(error?.code)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

let lastCompletionAt = 0

/**
 * Appel simple avec fallback fournisseur. Les erreurs permanentes (clé invalide,
 * modèle inconnu, requête invalide) ne sont pas répétées inutilement.
 * Les quotas et indisponibilités temporaires utilisent un backoff exponentiel.
 */
async function completeWithFallback({ messages, jsonMode = false, maxTokens = 1200, minIntervalMs = 0 }) {
  let lastError
  for (const provider of PROVIDERS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (minIntervalMs > 0) {
          const wait = Math.max(0, minIntervalMs - (Date.now() - lastCompletionAt))
          if (wait > 0) await sleep(wait)
        }
        lastCompletionAt = Date.now()
        const response = await provider.client.chat.completions.create({
          model: provider.model,
          max_tokens: maxTokens,
          temperature: 0,
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
          messages,
        })
        const content = response.choices?.[0]?.message?.content
        if (!content) throw new Error('Réponse IA vide')
        return jsonMode ? parseJsonLoose(content) : content
      } catch (error) {
        lastError = error
        const status = error?.status || error?.response?.status
        if (!isRetryableError(error) || attempt === 2) {
          logger.warn(`[llm] ${provider.name} (${provider.model}) indisponible (HTTP ${status || error.code || 'inconnu'}): ${error.message}; bascule fournisseur.`)
          break
        }
        const delay = extractRetryDelayMs(error, attempt)
        logger.warn(`[llm] ${provider.name} limité/indisponible (HTTP ${status || 'réseau'}), nouvel essai dans ${delay}ms.`)
        await sleep(delay)
      }
    }
  }
  throw lastError || new Error('Aucun provider IA configuré')
}

/**
 * Boucle de conversation avec tool-calling : le modèle peut demander
 * l'exécution d'une ou plusieurs fonctions (recherche de bourses, bourses
 * sauvegardées, candidatures...) avant de donner sa réponse finale.
 * `executeTool(name, args)` doit retourner une chaîne (le résultat, en JSON de préférence).
 */
async function chatWithTools({ messages, tools, executeTool, maxTokens = 800, maxRounds = 3, maxToolCalls = 3 }) {
  let lastError
  for (const provider of PROVIDERS) {
    try {
      let convo = [...messages]
      for (let round = 0; round < maxRounds; round++) {
        const response = await provider.client.chat.completions.create({
          model: provider.model,
          max_tokens: maxTokens,
          temperature: 0.4,
          messages: convo,
          tools,
        })
        const msg = response.choices[0].message
        const toolCalls = msg.tool_calls

        if (!toolCalls || toolCalls.length === 0) {
          return msg.content
        }

        convo.push({ role: 'assistant', content: msg.content || null, tool_calls: toolCalls })
        for (const call of toolCalls.slice(0, maxToolCalls)) {
          let result
          try {
            const args = call.function.arguments ? JSON.parse(call.function.arguments) : {}
            result = await executeTool(call.function.name, args)
          } catch (e) {
            result = JSON.stringify({ error: e.message })
          }
          const toolContent = typeof result === 'string' ? result : JSON.stringify(result)
          convo.push({ role: 'tool', tool_call_id: call.id, content: String(toolContent).slice(0, 8000) })
        }
      }
      // Trop de tours d'outils sans réponse finale — on redemande une synthèse sans outils
      const fallbackResponse = await provider.client.chat.completions.create({
        model: provider.model,
        max_tokens: maxTokens,
        messages: [...convo, { role: 'user', content: 'Donne ta réponse finale maintenant, en texte simple.' }],
      })
      return fallbackResponse.choices[0].message.content
    } catch (e) {
      lastError = e
      logger.warn(`[llm] ${provider.name} a échoué en tool-calling (${e.message}), essai du provider suivant...`)
    }
  }
  throw lastError || new Error('Aucun provider IA configuré')
}

module.exports = { completeWithFallback, chatWithTools, hasProvider: PROVIDERS.length > 0 }
