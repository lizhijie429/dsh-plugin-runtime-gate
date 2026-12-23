import test from 'node:test'
import assert from 'node:assert/strict'
import { extractSystemText, extractToolNames, startMockLlmServer } from '../lib/mock-llm.mjs'

function parseSse(text) {
  return text.trim().split(/\n\n+/).filter(Boolean).map(frame => {
    const event = /^event: (.+)$/m.exec(frame)?.[1]
    const data = JSON.parse(/^data: (.+)$/m.exec(frame)?.[1] ?? '{}')
    return { event, data }
  })
}

function post(url, body) {
  return fetch(url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

test('mock llm: emits Messages SSE tool_use and text frames with matching event names', async () => {
  const mock = await startMockLlmServer()
  try {
    mock.setScript([{ kind: 'tool', tool: 'hello', input: { name: 'Ada' } }, { kind: 'text', text: 'All done.' }])
    const mainBody = { model: 'mock-model', system: 'You are a test.', tools: [{ name: 'hello' }, { name: 'gate_probe' }], messages: [{ role: 'user', content: 'hi' }] }
    const response = await post(mock.url, mainBody)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const frames = parseSse(await response.text())
    assert.ok(frames.every(frame => frame.event === frame.data.type))
    assert.equal(frames[0].event, 'message_start')
    assert.equal(frames.at(-1).event, 'message_stop')
    const start = frames.find(frame => frame.event === 'content_block_start')
    assert.equal(start.data.content_block.type, 'tool_use')
    assert.equal(start.data.content_block.name, 'hello')
    const delta = frames.find(frame => frame.event === 'content_block_delta')
    assert.deepEqual(JSON.parse(delta.data.delta.partial_json), { name: 'Ada' })
    assert.equal(frames.find(frame => frame.event === 'message_delta').data.delta.stop_reason, 'tool_use')
    const state = mock.getState()
    assert.equal(state.mainRequests.length, 1)
    assert.deepEqual(state.mainRequests[0].tools, ['hello', 'gate_probe'])
    assert.ok(state.mainRequests[0].systemText.includes('You are a test.'))
    assert.equal(state.toolUseResponses[0].name, 'hello')

    const second = await post(mock.url, { model: 'mock-model', tools: [{ name: 'hello' }], messages: [{ role: 'user', content: 'continue' }] })
    const secondFrames = parseSse(await second.text())
    assert.ok(secondFrames.some(frame => frame.event === 'content_block_delta' && frame.data.delta.text === 'All done.'))
    assert.equal(mock.getState().mainRequests.length, 2)
  } finally {
    await mock.close()
  }
})

test('mock llm: auxiliary no-tools requests are separated from the main script', async () => {
  const mock = await startMockLlmServer()
  try {
    mock.setScript([{ kind: 'text', text: 'primary' }])
    const aux = await post(mock.url, { model: 'mock-model', messages: [{ role: 'user', content: 'summarize title' }] })
    assert.match(await aux.text(), /Runtime Gate auxiliary response/)
    assert.equal(mock.getState().auxiliaryRequests, 1)
    assert.equal(mock.getState().mainRequests.length, 0)
    const main = await post(mock.url, { tools: [{ name: 'gate_probe' }], messages: [] })
    assert.match(await main.text(), /primary/)
    assert.equal(mock.getState().mainRequests.length, 1)
    assert.equal(mock.getState().auxiliaryRequests, 1)
  } finally {
    await mock.close()
  }
})

test('mock llm: records missing tools and unexpected extra main requests', async () => {
  const mock = await startMockLlmServer()
  try {
    mock.setScript([{ kind: 'tool', tool: 'missing_tool', input: {} }, { kind: 'text', text: 'one' }])
    const first = await post(mock.url, { tools: [{ name: 'hello' }], messages: [] })
    assert.match(await first.text(), /requested tool is not available/)
    assert.equal(mock.getState().missingTools.length, 1)
    await (await post(mock.url, { tools: [{ name: 'hello' }], messages: [] })).text()
    const third = await post(mock.url, { tools: [{ name: 'hello' }], messages: [] })
    assert.match(await third.text(), /unexpected extra model request/)
    const state = mock.getState()
    assert.equal(state.unexpectedRequests.length, 1)
    assert.equal(state.mainRequests.length, 3)
    mock.reset()
    assert.equal(mock.getState().mainRequests.length, 0)
  } finally {
    await mock.close()
  }
})

test('mock llm: rejects bad routes and malformed JSON; helpers extract content', async () => {
  const mock = await startMockLlmServer()
  try {
    assert.equal((await fetch(mock.url + '/v1/other', { method: 'POST', body: '{}' })).status, 404)
    assert.equal((await fetch(mock.url + '/v1/messages', { method: 'POST', body: '{bad' })).status, 400)
    assert.equal(extractSystemText({ system: 'a', messages: [{ role: 'system', content: 'b' }, { role: 'user', content: 'c' }] }), 'a\nb')
    assert.deepEqual(extractToolNames({ tools: [{ name: 'a' }, { function: { name: 'b' } }] }), ['a', 'b'])
  } finally {
    await mock.close()
  }
})

