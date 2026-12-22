import { describe, expect, it } from 'vitest'
import { parseStreamLine } from './events'

describe('stream-json parsing', () => {
  it('keeps unknown message types as `other`', () => {
    const line = '{"type":"system","subtype":"api_retry","attempt":1,"session_id":"s"}'

    expect(parseStreamLine(line)).toEqual([{ type: 'other', raw: JSON.parse(line) }])
  })

  it('reports lines that are not JSON', () => {
    expect(parseStreamLine('Waiting for background work')).toEqual([
      { type: 'parse-error', line: 'Waiting for background work' }
    ])
  })

  it('skips empty lines and thinking blocks', () => {
    expect(parseStreamLine('  ')).toEqual([])
    expect(
      parseStreamLine(
        '{"type":"assistant","session_id":"s","parent_tool_use_id":null,"message":{"content":[{"type":"thinking","thinking":"hm"}]}}'
      )
    ).toEqual([])
  })

  it('marks subagent messages with their parent tool use', () => {
    const [event] = parseStreamLine(
      '{"type":"assistant","session_id":"s","parent_tool_use_id":"toolu_9","message":{"content":[{"type":"text","text":"hi"}]}}'
    )

    expect(event).toMatchObject({ type: 'text', text: 'hi', parentToolUseId: 'toolu_9' })
  })

  it('reads resetsAt in seconds or milliseconds', () => {
    const seconds = parseStreamLine(
      '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1762390800},"session_id":"s"}'
    )
    const millis = parseStreamLine(
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1762390800000},"session_id":"s"}'
    )

    expect(seconds[0]).toMatchObject({ resetsAt: new Date(1762390800000) })
    expect(millis[0]).toMatchObject({ resetsAt: new Date(1762390800000) })
  })
})
