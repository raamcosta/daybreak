// The `daybreak` command line: hands its arguments to the running app and prints the answer.
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

const socketPath =
  process.env.DAYBREAK_SOCKET ??
  join(homedir(), 'Library', 'Application Support', 'Daybreak', 'control.sock')

const socket = connect(socketPath)
let answer = ''
socket.setEncoding('utf8')
socket.on('connect', () => socket.write(`${JSON.stringify({ args: process.argv.slice(2) })}\n`))
socket.on('data', (chunk) => (answer += chunk))
socket.on('error', (error) => {
  const notRunning = error.code === 'ENOENT' || error.code === 'ECONNREFUSED'
  process.stderr.write(
    notRunning ? 'Daybreak is not running. Open it and try again.\n' : `${error.message}\n`
  )
  process.exitCode = 1
})
socket.on('end', () => {
  let result
  try {
    result = JSON.parse(answer)
  } catch {
    process.stderr.write('Daybreak gave an answer this command line does not understand.\n')
    process.exitCode = 1
    return
  }
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  process.exitCode = result.code ?? 1
})
