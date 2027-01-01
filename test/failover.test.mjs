import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { apply } from '../index.js'

const ROTATED = Symbol.for('dsh-aux-failover.rotated')
const errorFinish = (code, message = code) => ({
  type: 'finish',
  reason: { kind: 'error', failure: { code, message } },
})
const stopFinish = () => ({ type: 'finish', reason: { kind: 'stop' } })
const abortedFinish = () => ({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'cancel' } } })

/** Async generator function that ignores the call options and yields fixed chunks. */
function fixed(...chunks) {
  return async function* () { yield* chunks }
}

function setup(config, attempts = {}) {
  let hook
  const calls = []
  const routes = {}
  const scoped = {
    effect(fn) { fn() },
    webServer: { register(route) { routes[route.path] = route; return () => {} } },
  }
  const streamFor = (options) => {
    const make = attempts[options.provider + '/' + options.model]
    assert.ok(make, 'unexpected route ' + options.provider + '/' + options.model)
    return make(options)
  }
  const ctx = {
    on(event, handler) { if (event === 'llm/stream') hook = handler },
    inject(deps, cb) { if (deps.includes('webServer')) cb(scoped) },
    get() { return undefined },
    llm: {
      stream(options) {
        calls.push({ route: options.provider + '/' + options.model, rotated: options[ROTATED] === true, effort: options.reasoningEffort })
        if (options[ROTATED] === true || options.purpose === 'aux-failover-test') return streamFor(options)
        return hook(options, () => streamFor(options))
      },
    },
  }
  apply(ctx, { enabled: true, verbose: false, candidates: [], ...config })
  return { hook, calls, routes }
}

async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}
const kinds = (out) => out.map((c) => c.type + (c.type === 'finish' ? ':' + c.reason.kind : ''))

test('rotates after a usage chunk followed by an error finish', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }] },
    {
      'p/a': fixed({ type: 'usage', usage: {} }, errorFinish('NOT_FOUND', 'model not loaded')),
      'p/b': fixed({ type: 'block-start', index: 0, blockType: 'text' }, { type: 'text-delta', index: 0, text: 'ok' }, { type: 'usage', usage: {} }, stopFinish()),
    },
  )
  const options = { provider: 'p', model: 'a', purpose: 'session-title', messages: [] }
  const out = await collect(hook(options, () => fixed({ type: 'usage', usage: {} }, errorFinish('NOT_FOUND'))()))
  assert.deepEqual(kinds(out), ['block-start', 'text-delta', 'usage', 'finish:stop'])
  assert.equal(out.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'ok')
  assert.deepEqual(calls.map((c) => c.route + (c.rotated ? '+rotated' : '')), ['p/b+rotated'])
})

test('does not rotate after real output was delivered', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }] },
    { 'p/a': fixed({ type: 'text-delta', index: 0, text: 'partial' }, errorFinish('BOOM')) },
  )
  const options = { provider: 'p', model: 'a', purpose: 'translation', messages: [] }
  const out = await collect(hook(options, () => fixed({ type: 'text-delta', index: 0, text: 'partial' }, errorFinish('BOOM'))()))
  assert.deepEqual(kinds(out), ['text-delta', 'finish:error'])
  assert.equal(calls.length, 0)
})

test('does not rotate when the caller aborts', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }] },
    { 'p/a': fixed(abortedFinish()) },
  )
  const options = { provider: 'p', model: 'a', purpose: 'translation', messages: [] }
  const out = await collect(hook(options, () => fixed(abortedFinish())()))
  assert.deepEqual(kinds(out), ['finish:aborted'])
  assert.equal(calls.length, 0)
})

test('continues after the current route and wraps around the candidate list', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }, { provider: 'p', model: 'c' }] },
    {
      'p/b': fixed({ type: 'usage', usage: {} }, errorFinish('B_FAIL')),
      'p/c': fixed({ type: 'text-delta', index: 0, text: 'c ok' }, stopFinish()),
    },
  )
  const options = { provider: 'p', model: 'b', purpose: 'session-title', messages: [] }
  const out = await collect(hook(options, () => fixed({ type: 'usage', usage: {} }, errorFinish('B_FAIL'))()))
  assert.deepEqual(kinds(out), ['text-delta', 'finish:stop'])
  assert.deepEqual(calls.map((c) => c.route), ['p/c'])
})

test('tries all candidates in order when the requested route is not configured and reports the last error', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }, { provider: 'p', model: 'c' }] },
    {
      'p/a': fixed(errorFinish('A_FAIL')),
      'p/b': fixed({ type: 'usage', usage: {} }, errorFinish('B_FAIL')),
      'p/c': fixed(errorFinish('C_FAIL')),
    },
  )
  const options = { provider: 'p', model: 'x', purpose: 'translation', messages: [] }
  const out = await collect(hook(options, () => fixed({ type: 'usage', usage: {} }, errorFinish('X_FAIL'))()))
  assert.deepEqual(kinds(out), ['finish:error'])
  assert.equal(out[0].reason.failure.code, 'C_FAIL')
  assert.deepEqual(calls.map((c) => c.route), ['p/a', 'p/b', 'p/c'])
})

test('retries once without reasoningEffort when the candidate rejects the inherited effort', async () => {
  const { hook, calls } = setup(
    { candidates: [{ provider: 'p', model: 'e' }] },
    {
      'p/e': async function* (options) {
        if (options.reasoningEffort !== undefined) {
          yield { type: 'usage', usage: {} }
          yield errorFinish('UNSUPPORTED_REASONING_EFFORT', 'no effort')
          return
        }
        yield { type: 'text-delta', index: 0, text: 'E OK' }
        yield stopFinish()
      },
    },
  )
  const options = { provider: 'p', model: 'e', purpose: 'session-title', reasoningEffort: 'off', messages: [] }
  const out = await collect(hook(options, () => fixed({ type: 'usage', usage: {} }, errorFinish('UNSUPPORTED_REASONING_EFFORT'))()))
  assert.deepEqual(kinds(out), ['text-delta', 'finish:stop'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].effort, undefined)
  assert.equal(calls[0].rotated, true)
})

test('leaves requests without purpose untouched', async () => {
  const { hook, calls } = setup({ candidates: [{ provider: 'p', model: 'a' }] })
  const out = await collect(hook({ provider: 'p', model: 'a', messages: [] }, () => fixed({ type: 'usage', usage: {} }, errorFinish('X_FAIL'))()))
  assert.deepEqual(kinds(out), ['usage', 'finish:error'])
  assert.equal(calls.length, 0)
})

test('keeps HTTP routes registered when rotation is disabled or candidates are empty', async () => {
  for (const config of [{ enabled: false, candidates: [{ provider: 'p', model: 'a' }] }, { enabled: true, candidates: [] }]) {
    const { hook, routes } = setup(config)
    assert.equal(hook, undefined)
    assert.ok(routes['/dsh-aux-failover/config'])
    assert.ok(routes['/dsh-aux-failover/catalog'])
    assert.ok(routes['/dsh-aux-failover/test'])
    const res = await call(routes['/dsh-aux-failover/config'], undefined)
    assert.equal(res.status, 200)
    assert.equal(JSON.parse(res.body).enabled, config.enabled)
  }
})

test('test endpoint sends the official title prompt, JSON framing, maxTokens and a non-rotating purpose', async () => {
  const captured = []
  const routes = {}
  const ctx = {
    on() {},
    inject(deps, cb) {
      if (deps.includes('webServer')) cb({
        effect(fn) { fn() },
        webServer: { register(route) { routes[route.path] = route; return () => {} } },
      })
    },
    get() { return undefined },
    llm: {
      async listProviders() { return [] },
      async listModels() { return [] },
      stream(options) {
        captured.push(options)
        return fixed({ type: 'text-delta', index: 0, text: '下载小说精灵掌门人' }, stopFinish())()
      },
    },
  }
  apply(ctx, { enabled: true, verbose: false, candidates: [{ provider: 'p', model: 'm' }] })
  const res = await call(routes['/dsh-aux-failover/test'], { provider: 'p', model: 'm' })
  const body = JSON.parse(res.body)
  assert.equal(res.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.text, '下载小说精灵掌门人')
  const sent = captured[0]
  assert.equal(sent.purpose, 'aux-failover-test')
  assert.equal(sent.maxTokens, 4096)
  assert.match(sent.system, /Create a concise title for an AI coding-assistant session/)
  assert.match(sent.system, /Aim for about 5 words in non-CJK languages or 10 CJK characters\./)
  assert.equal(sent.messages[0].content[0].text, 'Generate the session title from this JSON array of human messages:\n[{"seq":1,"text":"帮我下载一本叫做精灵掌门人的小说"}]')
})

function call(route, body) {
  return new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    req.method = body === undefined ? 'GET' : 'POST'
    let status = 0
    const res = { writeHead(value) { status = value }, end(text) { resolve({ status, body: text }) } }
    route.handler(req, res)
  })
}
