/**
 * Loopback mock LLM speaking the DeepSeek Messages SSE protocol.
 * Scripted main requests return tool_use or text; auxiliary requests (such as
 * session title generation, which carry no tools) always receive plain text.
 * No API key or real model is involved.
 *
 * @module dsh-plugin-runtime-gate/mock-llm
 */
import http from 'node:http'

const MAX_BODY_BYTES = 8 * 1024 * 1024

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content === undefined ? '' : JSON.stringify(content)
  return content.map(block => {
    if (typeof block === 'string') return block
    if (block !== null && typeof block === 'object' && typeof block.text === 'string') return block.text
    return ''
  }).join('')
}

export function extractSystemText(body) {
  const parts = []
  if (body !== null && typeof body === 'object') {
    if (body.system !== undefined) parts.push(contentText(body.system))
    if (Array.isArray(body.messages)) {
      for (const message of body.messages) {
        if (message?.role === 'system') parts.push(contentText(message.content))
      }
    }
  }
  return parts.join('\n')
}

export function extractToolNames(body) {
  if (!Array.isArray(body?.tools)) return []
  return body.tools.map(tool => tool?.name ?? tool?.function?.name).filter(name => typeof name === 'string')
}

function writeEvent(res, type, payload) {
  res.write('event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n')
}

function writeMessageStart(res, model) {
  writeEvent(res, 'message_start', {
    type: 'message_start',
    message: { id: 'msg_gate_' + Date.now(), type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 0 } },
  })
}

function writeTextResponse(res, model, text) {
  writeEvent(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  writeEvent(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  writeEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeEvent(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 12, output_tokens: 4 } })
  writeEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function writeToolResponse(res, model, toolName, input, id) {
  writeEvent(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: toolName, input: {} } })
  writeEvent(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input ?? {}) } })
  writeEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeEvent(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 12, output_tokens: 5 } })
  writeEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

/**
 * Start the mock server on 127.0.0.1 with an ephemeral port.
 * @returns {Promise<{url:string,port:number,setScript:Function,reset:Function,getState:Function,close:Function}>}
 */
export async function startMockLlmServer() {
  let steps = []
  let state = createState()

  function createState() {
    return { mainRequests: [], auxiliaryRequests: 0, toolUseResponses: [], missingTools: [], unexpectedRequests: [], scriptSteps: 0 }
  }

  function setScript(nextSteps) {
    steps = Array.isArray(nextSteps) ? nextSteps : []
    state = createState()
    state.scriptSteps = steps.length
  }

  const server = http.createServer((req, res) => {
    let size = 0
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) { res.writeHead(413, { 'content-type': 'application/json' }); res.end('{"error":"too large"}'); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{"error":"not found"}')
        return
      }
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end('{"error":"invalid json"}')
        return
      }
      const model = typeof body?.model === 'string' ? body.model : 'mock-model'
      const tools = extractToolNames(body)
      const main = tools.length > 0
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
      writeMessageStart(res, model)
      if (!main) {
        state.auxiliaryRequests += 1
        writeTextResponse(res, model, 'Runtime Gate auxiliary response.')
        return
      }
      const requestIndex = state.mainRequests.length
      state.mainRequests.push({ index: requestIndex, tools, systemText: extractSystemText(body), messageCount: Array.isArray(body?.messages) ? body.messages.length : 0 })
      const step = steps[requestIndex]
      if (step === undefined) {
        state.unexpectedRequests.push({ index: requestIndex, reason: 'no script step left' })
        writeTextResponse(res, model, 'Runtime Gate: unexpected extra model request.')
        return
      }
      if (step.kind === 'tool') {
        if (!tools.includes(step.tool)) {
          state.missingTools.push({ index: requestIndex, tool: step.tool })
          writeTextResponse(res, model, 'Runtime Gate: requested tool is not available.')
          return
        }
        const id = 'toolu_gate_' + (requestIndex + 1)
        state.toolUseResponses.push({ index: requestIndex, id, name: step.tool, input: step.input ?? {} })
        writeToolResponse(res, model, step.tool, step.input ?? {}, id)
        return
      }
      writeTextResponse(res, model, step.text)
    })
    req.on('error', () => { try { res.destroy() } catch {} })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    url: 'http://127.0.0.1:' + port,
    port,
    setScript,
    reset: () => setScript(steps),
    getState: () => JSON.parse(JSON.stringify(state)),
    close: () => new Promise(resolve => {
      try { server.closeAllConnections?.() } catch {}
      server.close(() => resolve())
    }),
  }
}
