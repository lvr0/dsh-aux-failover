/**
 * dsh-aux-failover: rotates purpose-tagged auxiliary model requests
 * (session title, translation, timeline report, auto review, ...) to the next
 * configured candidate when the current call fails before producing content.
 *
 * Main conversation requests carry no `purpose` and are never touched.
 * @module dsh-aux-failover
 */

import { appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Verbose diagnostics land beside this module; the host does not persist stdout logs. */
const LOG_FILE = join(dirname(fileURLToPath(import.meta.url)), 'aux-failover.log')

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'aux-failover'

/** llm re-dispatches rotated routes; webServer hosts the plugin UI API. */
export const inject = ['llm']

/** Marks requests this plugin re-dispatched itself, so the waterfall never wraps them twice. */
const ROTATED = Symbol.for('dsh-aux-failover.rotated')

/**
 * Chunk types that carry actual model output. Structural chunks such as
 * `usage` or `block-start` may precede an error finish (pi-ai emits usage
 * before its error finish) and must never count as produced content.
 */
const OUTPUT_CHUNK_TYPES = new Set(['text-delta', 'reasoning-delta', 'tool-call-delta', 'block-end'])

/**
 * Official first-prompt title prompt, copied verbatim from
 * @deepseek-ai/dsh-session-title-first-prompt-llm (targetWords 5,
 * targetCjkCharacters 10, as configured by @deepseek-ai/dsh-base).
 */
const TITLE_SYSTEM_PROMPT = [
  'Create a concise title for an AI coding-assistant session from the supplied human messages.',
  'Return only the title on one line, **in plain text of natural language**, with no quotes, prefix, explanation, Markdown, XML, or terminal control codes. No code is allowed.',
  'Use the language of the messages.',
  'Aim for about 5 words in non-CJK languages or 10 CJK characters.',
  'If the messages give little to name, still return a short best-effort title, such as Greeting, instead of explaining.',
].join('\n')

/** Same JSON framing the official title provider wraps human messages in. */
const TEST_TITLE_INPUT =
  'Generate the session title from this JSON array of human messages:\n' +
  JSON.stringify([{ seq: 1, text: '帮我下载一本叫做精灵掌门人的小说' }])

/** Official title request ceiling (maxOutputTokens in dsh-base) and deadline (timeoutMs). */
const TITLE_MAX_TOKENS = 4096
const TEST_TIMEOUT_MS = 60000

/** Runtime shape of one candidate route. */
function validCandidate(candidate) {
  return (
    candidate !== null &&
    typeof candidate === 'object' &&
    typeof candidate.provider === 'string' &&
    candidate.provider.length > 0 &&
    typeof candidate.model === 'string' &&
    candidate.model.length > 0
  )
}

/** Build an error finish chunk for streams that threw instead of finishing. */
function thrownChunk(error) {
  return {
    type: 'finish',
    reason: {
      kind: 'error',
      failure: { message: error?.message ?? String(error), code: 'TRANSPORT' },
    },
  }
}

/** JSON response helper for the plugin UI routes. */
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

/** Read and parse a JSON request body; resolves null for an invalid body. */
function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 65536) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => resolve(null))
  })
}

/** Race a promise against a timeout that rejects with the given message. */
function withTimeout(promise, ms, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * @param ctx - plugin context; disposed listeners die with the plugin.
 * @param config - { enabled, verbose, candidates: [{ provider, model }] }.
 */
export function apply(ctx, config) {
  const enabled = config?.enabled !== false
  const verbose = config?.verbose === true
  const candidates = Array.isArray(config?.candidates)
    ? config.candidates.filter(validCandidate)
    : []
  const log = (message, error) => {
    if (!verbose) return
    const text = `${name}: ${message}${error === undefined ? '' : `: ${String(error?.message ?? error)}`}`
    try {
      appendFileSync(LOG_FILE, `${new Date().toISOString()} ${text}\n`)
    } catch {
      /* diagnostics only */
    }
  }
  log(`plugin active (candidates=${candidates.length}, enabled=${enabled})`)

  if (!enabled || candidates.length === 0) {
    log(`idle (enabled=${enabled}, candidates=${candidates.length})`)
  }

  // Keep the HTTP routes alive even while rotation is off or the candidate
  // list is empty; otherwise the UI could never re-enable the plugin.
  if (enabled && candidates.length > 0) ctx.on('llm/stream', (options, next) => {
    // Only auxiliary requests carry a purpose; ordinary conversation requests
    // (no purpose) must never be redirected, the user picks those manually.
    if (options === null || typeof options !== 'object') return next()
    if (typeof options.purpose !== 'string' || options.purpose.length === 0) return next()
    // Requests sent by the plugin's own test button must measure the exact
    // route, so the failover wrapper must not rotate them.
    if (options.purpose === 'aux-failover-test') return next()
    // A rotated re-dispatch re-enters this same waterfall; never wrap it twice.
    if (options[ROTATED] === true) return next()
    log(`stream entry: purpose=${options.purpose} route=${options.provider}/${options.model}`)

    // Fallback order: the requested route, then the candidates that follow it
    // in the configured order, wrapping around to the head of the list.
    const currentIndex = candidates.findIndex(
      (candidate) => candidate.provider === options.provider && candidate.model === options.model,
    )
    const ordered = currentIndex === -1
      ? candidates
      : [...candidates.slice(currentIndex + 1), ...candidates.slice(0, currentIndex)]
    const seen = new Set([`${options.provider}\u0000${options.model}`])
    const fallbacks = []
    for (const candidate of ordered) {
      const key = `${candidate.provider}\u0000${candidate.model}`
      if (seen.has(key)) continue
      seen.add(key)
      fallbacks.push(candidate)
    }

    async function* run() {
      let lastError
      const routes = [
        { provider: options.provider, model: options.model, first: true },
        ...fallbacks.map((candidate) => ({
          provider: candidate.provider,
          model: candidate.model,
          first: false,
          ...(candidate.reasoningEffort === undefined ? {} : { reasoningEffort: candidate.reasoningEffort }),
        })),
      ]
      for (const route of routes) {
        let dropEffort = false
        for (;;) {
          const requestedEffort = route.reasoningEffort ?? options.reasoningEffort
          let content = false
          let streaming = false
          const pending = []
          let errorChunk
          try {
            let stream
            if (route.first && !dropEffort) {
              stream = next()
            } else {
              const rotated = { ...options, provider: route.provider, model: route.model }
              if (route.reasoningEffort !== undefined) rotated.reasoningEffort = route.reasoningEffort
              else if (dropEffort) delete rotated.reasoningEffort
              rotated[ROTATED] = true
              stream = ctx.llm.stream(rotated)
            }
            for await (const chunk of stream) {
              if (chunk.type === 'finish') {
                if (chunk.reason?.kind === 'aborted') {
                  // The caller cancelled: no point trying other routes.
                  yield* pending
                  yield chunk
                  return
                }
                if (chunk.reason?.kind === 'error') {
                  errorChunk = chunk
                  break
                }
                yield* pending
                pending.length = 0
                yield chunk
                return
              }
              if (!content && OUTPUT_CHUNK_TYPES.has(chunk.type)) content = true
              if (content && !streaming) {
                streaming = true
                yield* pending
                pending.length = 0
              }
              if (streaming) yield chunk
              else pending.push(chunk)
            }
          } catch (error) {
            errorChunk = thrownChunk(error)
          }
          if (streaming || content) {
            // Content already reached the consumer; a different model cannot be
            // restarted without corrupting the assembled output.
            if (errorChunk !== undefined) yield errorChunk
            return
          }
          if (errorChunk === undefined) {
            // Stream ended cleanly without any content or finish: treat as a
            // failed attempt so the next route can take over.
            errorChunk = thrownChunk(new Error('stream ended before producing content'))
            errorChunk.reason.failure.code = 'EMPTY_STREAM'
          }
          // A route that rejects the inherited reasoning effort may still work
          // with the adapter's default effort: try it once without the level.
          if (
            errorChunk.reason?.failure?.code === 'UNSUPPORTED_REASONING_EFFORT' &&
            !dropEffort &&
            requestedEffort !== undefined
          ) {
            dropEffort = true
            log(`purpose=${options.purpose} route ${route.provider}/${route.model} rejected effort ${requestedEffort}, retrying without it`)
            continue
          }
          lastError = errorChunk
          log(
            `purpose=${options.purpose} route ${route.provider}/${route.model} failed ` +
              `(${errorChunk.reason?.failure?.code ?? 'unknown'}), rotating`,
          )
          break
        }
      }
      if (lastError !== undefined) {
        log(`purpose=${options.purpose} all ${routes.length} routes exhausted`)
        yield lastError
      }
    }
    return run()
  })

  // --- Plugin page HTTP API ------------------------------------------------

  ctx.inject(['webServer'], (scoped) => {
    const disposeRoute = (route) =>
      scoped.effect(() => scoped.webServer.register(route), `aux-failover: route ${route.path}`)

    disposeRoute({
      kind: 'exact',
      path: '/dsh-aux-failover/config',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            json(res, 200, { ok: true, enabled, verbose, candidates })
            return
          }
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          const body = await readJsonBody(req)
          if (!body || !Array.isArray(body.candidates) || !body.candidates.every(validCandidate)) {
            json(res, 400, { ok: false, error: 'invalid candidates' })
            return
          }
          const nextConfig = {
            enabled: body.enabled !== false,
            verbose: body.verbose === true,
            candidates: body.candidates.map((candidate) => ({
              provider: candidate.provider,
              model: candidate.model,
            })),
          }
          const editor = ctx.get?.('configEditor')
          if (editor === undefined) {
            json(res, 500, { ok: false, error: 'configEditor service unavailable' })
            return
          }
          const entry = editor
            .entries()
            .find((candidate) => candidate.patchId === 'aux-failover' || candidate.id === 'include:aux-failover')
          if (entry === undefined) {
            json(res, 500, { ok: false, error: 'aux-failover profile entry not found' })
            return
          }
          await editor.edit(entry, (current) => ({ ...current, ...nextConfig }))
          json(res, 200, { ok: true })
        } catch (error) {
          json(res, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    })

    disposeRoute({
      kind: 'exact',
      path: '/dsh-aux-failover/catalog',
      handler: async (req, res) => {
        try {
          const providers = await ctx.llm.listProviders()
          const out = []
          for (const provider of providers) {
            try {
              const models = await withTimeout(ctx.llm.listModels(provider.id), 8000, 'model list timeout')
              out.push({
                id: provider.id,
                name: provider.name,
                models: (models ?? []).map((model) => ({ id: model.id, name: model.name })),
              })
            } catch (error) {
              out.push({ id: provider.id, name: provider.name, models: [], error: String(error?.message ?? error) })
            }
          }
          json(res, 200, { ok: true, providers: out })
        } catch (error) {
          json(res, 500, { ok: false, error: String(error?.message ?? error) })
        }
      },
    })

    disposeRoute({
      kind: 'exact',
      path: '/dsh-aux-failover/test',
      handler: async (req, res) => {
        try {
          const body = await readJsonBody(req)
          const provider = body?.provider
          const model = body?.model
          if (typeof provider !== 'string' || typeof model !== 'string' || provider === '' || model === '') {
            json(res, 400, { ok: false, error: 'provider and model are required' })
            return
          }
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(new Error('测试超时（60 秒）')), TEST_TIMEOUT_MS)
          const started = Date.now()
          try {
            const stream = ctx.llm.stream({
              provider,
              model,
              purpose: 'aux-failover-test',
              maxTokens: TITLE_MAX_TOKENS,
              signal: controller.signal,
              system: TITLE_SYSTEM_PROMPT,
              messages: [{ role: 'user', content: [{ type: 'text', text: TEST_TITLE_INPUT }] }],
            })
            let text = ''
            let finish
            for await (const chunk of stream) {
              if (chunk.type === 'text-delta') text += chunk.text
              if (chunk.type === 'finish') {
                finish = chunk
                break
              }
            }
            const ms = Date.now() - started
            if (finish?.reason?.kind === 'error') {
              json(res, 200, {
                ok: false,
                ms,
                error: finish.reason.failure?.message ?? 'unknown failure',
                code: finish.reason.failure?.code ?? 'unknown',
              })
              return
            }
            if (finish?.reason?.kind === 'aborted') {
              json(res, 200, { ok: false, ms, error: '已取消或超时', code: 'aborted' })
              return
            }
            const trimmed = text.trim()
            json(res, 200, { ok: trimmed.length > 0, ms, text: trimmed.slice(0, 200), empty: trimmed.length === 0 })
          } finally {
            clearTimeout(timer)
          }
        } catch (error) {
          json(res, 200, { ok: false, error: String(error?.message ?? error), code: 'exception' })
        }
      },
    })
  })
}
