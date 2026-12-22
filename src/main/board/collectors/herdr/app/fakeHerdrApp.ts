import { HerdrAppNotRunning, type EventStream, type HerdrAppCli } from './cli'

/** A fake `hc events` run: the test pushes lines and ends it. */
export class FakeStream implements EventStream {
  stopped = false
  private readonly exits: ((reason: string) => void)[] = []

  constructor(private readonly onLine: (line: string) => void) {}

  line(json: unknown): void {
    if (!this.stopped) this.onLine(typeof json === 'string' ? json : JSON.stringify(json))
  }

  /** As if `hc events` exited on its own. */
  exit(reason = 'exited with code 1'): void {
    if (this.stopped) return
    this.stopped = true
    for (const listener of this.exits) listener(reason)
  }

  onExit(listener: (reason: string) => void): void {
    this.exits.push(listener)
  }

  stop(): void {
    this.stopped = true
  }
}

/**
 * Stands in for `herdr-app` and `hc`. Each `hc events` run prints the
 * snapshot first, like the real one; the test then pushes events.
 */
export class FakeHerdrApp implements HerdrAppCli {
  running = true
  /** What `herdr-app ls` prints, as JSON. */
  layout: unknown
  /** What `herdr-app status` prints, as JSON. */
  focus: unknown
  /** The terminals in each new `hc events` snapshot. */
  terminals: unknown[]
  readonly reads: string[] = []
  readonly streams: FakeStream[] = []

  constructor(init: { layout: unknown; focus: unknown; terminals: unknown[] }) {
    this.layout = init.layout
    this.focus = init.focus
    this.terminals = init.terminals
  }

  events(onLine: (line: string) => void): EventStream {
    const stream = new FakeStream(onLine)
    this.streams.push(stream)
    queueMicrotask(() => stream.line({ channel: null, seq: 1, terminals: this.terminals }))
    return stream
  }

  read(command: 'ls' | 'status'): Promise<string> {
    this.reads.push(command)
    if (!this.running) return Promise.reject(new HerdrAppNotRunning())
    return Promise.resolve(JSON.stringify(command === 'ls' ? this.layout : this.focus))
  }

  /** The `hc events` run that is still going. */
  stream(): FakeStream {
    const live = this.streams.filter((stream) => !stream.stopped)
    if (live.length !== 1) throw new Error(`${live.length} hc events runs are going`)
    return live[0]
  }

  /** An `hc events` event for a terminal. */
  push(type: string, terminal: string | null, data: unknown): void {
    this.stream().line({ jsonrpc: '2.0', method: 'event', params: { type, terminal, data } })
  }

  count(command: 'ls' | 'status'): number {
    return this.reads.filter((each) => each === command).length
  }
}
