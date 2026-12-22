import type { CommandResult, CommandRunner } from './commandRunner'

export interface RecordedCall {
  command: string
  args: string[]
}

/** A runner that records every call and answers from `respond`, or with an empty success. */
export function fakeRunner(
  respond: (call: RecordedCall) => Partial<CommandResult> | undefined = () => undefined
): CommandRunner & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const run: CommandRunner = async (command, args) => {
    const call = { command, args }
    calls.push(call)
    return { exitCode: 0, stdout: '', stderr: '', ...respond(call) }
  }
  return Object.assign(run, { calls })
}
