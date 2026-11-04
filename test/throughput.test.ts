import { describe, test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { buildLogMsg, createStepTracker, formatMs, formatNum, toastVariant } from "../src/metrics.ts"
import { buildBenchmarkReport, writePerfFile } from "../src/report.ts"
import type { LogEntry, TrackedEvent } from "../src/types.ts"

/** Fixed clock so the tracker's stale-step pruning never interferes with fixtures. */
const BASE = 1_700_000_000_000
const clock = () => BASE + 60_000

const stepStarted = (overrides: Partial<TrackedEvent["data"]> = {}): TrackedEvent => ({
  type: "session.step.started",
  created: BASE + 1_000,
  data: {
    sessionID: "sess-1",
    assistantMessageID: "msg-1",
    model: { id: "claude-sonnet-4", providerID: "anthropic" },
    started: BASE + 1_000,
    ...overrides,
  },
})

const streamed = (type = "session.text.started", created = BASE + 3_000): TrackedEvent => ({
  type,
  created,
  data: { sessionID: "sess-1", assistantMessageID: "msg-1" },
})

const stepEnded = (overrides: Partial<TrackedEvent["data"]> = {}, created = BASE + 6_000): TrackedEvent => ({
  type: "session.step.ended",
  created,
  data: {
    sessionID: "sess-1",
    assistantMessageID: "msg-1",
    finish: "stop",
    cost: 0.01,
    tokens: { input: 1000, output: 300, reasoning: 0, cache: { read: 200, write: 100 } },
    ...overrides,
  },
})

function entry(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    ts: "2026-03-21T10:00:00Z",
    model: "a/b",
    providerID: "a",
    modelID: "b",
    sessionID: "s1",
    messageID: "m1",
    ttft_ms: 2000,
    tps: 50,
    latency_ms: 5000,
    inputTokens: 1000,
    outputTokens: 500,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0.01,
    finish: "stop",
    ...overrides,
  }
}

describe("step tracker", () => {
  test("started -> first token -> ended produces all metrics", () => {
    const tracker = createStepTracker(clock)
    assert.equal(tracker.handle(stepStarted()), undefined)
    assert.equal(tracker.handle(streamed()), undefined)

    const log = tracker.handle(stepEnded())
    assert.ok(log)
    assert.equal(log.ttft_ms, 2000)
    assert.equal(log.latency_ms, 5000)
    assert.equal(log.tps, 100) // 300 tokens over 3000ms
    assert.equal(log.model, "anthropic/claude-sonnet-4")
    assert.equal(log.providerID, "anthropic")
    assert.equal(log.modelID, "claude-sonnet-4")
    assert.equal(log.sessionID, "sess-1")
    assert.equal(log.messageID, "msg-1")
    assert.equal(log.inputTokens, 1000)
    assert.equal(log.outputTokens, 300)
    assert.equal(log.cacheReadTokens, 200)
    assert.equal(log.cacheWriteTokens, 100)
    assert.equal(log.cost, 0.01)
    assert.equal(log.finish, "stop")
  })

  test("reasoning chunks also mark the first output", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    tracker.handle(streamed("session.reasoning.started", BASE + 2_500))
    const log = tracker.handle(stepEnded())
    assert.equal(log?.ttft_ms, 1500)
  })

  test("no first output: TTFT and TPS are null, latency still measured", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    const log = tracker.handle(stepEnded())
    assert.ok(log)
    assert.equal(log.ttft_ms, null)
    assert.equal(log.tps, null)
    assert.equal(log.latency_ms, 5000)
  })

  test("zero output tokens: TPS is null", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    tracker.handle(streamed())
    const log = tracker.handle(
      stepEnded({ tokens: { input: 1000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } })
    )
    assert.equal(log?.tps, null)
  })

  test("end event without a start event is ignored", () => {
    const tracker = createStepTracker(clock)
    assert.equal(tracker.handle(stepEnded()), undefined)
  })

  test("missing token and cost fields default to zero", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    const log = tracker.handle(stepEnded({ tokens: undefined, cost: undefined }))
    assert.equal(log?.inputTokens, 0)
    assert.equal(log?.outputTokens, 0)
    assert.equal(log?.reasoningTokens, 0)
    assert.equal(log?.cost, 0)
  })

  test("failed step is logged with an error finish", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    const log = tracker.handle({
      type: "session.step.failed",
      created: BASE + 4_000,
      data: {
        sessionID: "sess-1",
        assistantMessageID: "msg-1",
        cost: 0.002,
        tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    })
    assert.ok(log)
    assert.equal(log.finish, "error")
    assert.equal(log.latency_ms, 3000)
    assert.equal(toastVariant(log), "warning")
  })

  test("failed execution clears pending steps", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    tracker.handle({
      type: "session.execution.failed",
      created: BASE + 2_000,
      data: { sessionID: "sess-1" },
    })
    assert.equal(tracker.pending.size, 0)
    assert.equal(tracker.handle(stepEnded()), undefined)
  })

  test("abandoned steps are pruned after 15 minutes", () => {
    let now = BASE + 1_000
    const tracker = createStepTracker(() => now)
    tracker.handle(stepStarted())
    assert.equal(tracker.pending.size, 1)
    now = BASE + 1_000 + 16 * 60 * 1000
    tracker.handle({ type: "unrelated", created: now })
    assert.equal(tracker.pending.size, 0)
  })

  test("concurrent steps from different messages stay separate", () => {
    const tracker = createStepTracker(clock)
    tracker.handle(stepStarted())
    tracker.handle(stepStarted({ assistantMessageID: "msg-2", model: { id: "gpt-5", providerID: "openai" } }))
    tracker.handle(streamed())

    const first = tracker.handle(stepEnded())
    const second = tracker.handle(stepEnded({ assistantMessageID: "msg-2" }, BASE + 8_000))
    assert.equal(first?.model, "anthropic/claude-sonnet-4")
    assert.equal(second?.model, "openai/gpt-5")
    assert.equal(second?.latency_ms, 7000)
  })
})

describe("formatting", () => {
  test("formatMs", () => {
    assert.equal(formatMs(null), "N/A")
    assert.equal(formatMs(250), "250ms")
    assert.equal(formatMs(2500), "2.5s")
    assert.equal(formatMs(90_000), "1.5m")
  })

  test("formatNum", () => {
    assert.equal(formatNum(null), "N/A")
    assert.equal(formatNum(5), "5.0")
    assert.equal(formatNum(250), "250")
    assert.equal(formatNum(1500), "1.5k")
    assert.equal(formatNum(2_500_000), "2.50M")
  })

  test("log message contains model, TTFT, TPS, latency and tokens", () => {
    const msg = buildLogMsg(entry())
    assert.match(msg, /b \| 2\.0s TTFT \| 50\.0 tok\/s \| 5\.0s \| ↑1\.0k ↓500/)
  })
})

describe("benchmark report", () => {
  test("empty log returns a helpful message", () => {
    assert.match(buildBenchmarkReport([]), /No benchmark data yet/)
  })

  test("single entry shows model stats", () => {
    const report = buildBenchmarkReport([entry()])
    assert.match(report, /anthropic\/claude-sonnet-4|a\/b/)
    assert.match(report, /Requests: 1/)
    assert.match(report, /avg 2\.0s/)
    assert.match(report, /\$0\.0100/)
    assert.match(report, /Cache R\/W/)
  })

  test("filters by model name, case-insensitively", () => {
    const report = buildBenchmarkReport(
      [entry(), entry({ model: "openai/gpt-5", modelID: "gpt-5" })],
      { model: "GPT" }
    )
    assert.match(report, /openai\/gpt-5/)
    assert.doesNotMatch(report, /a\/b/)
  })

  test("last limits the sample", () => {
    const report = buildBenchmarkReport(
      [entry({ ttft_ms: 1000, tps: 10, latency_ms: 1000 }), entry({ ttft_ms: 2000, tps: 20, latency_ms: 2000 })],
      { last: 1 }
    )
    assert.match(report, /Total requests: 1/)
  })

  test("aggregates across entries", () => {
    const report = buildBenchmarkReport([
      entry({ ttft_ms: 2000, tps: 50, latency_ms: 5000, cost: 0.01 }),
      entry({ ttft_ms: 4000, tps: 100, latency_ms: 8000, cost: 0.02 }),
    ])
    assert.match(report, /Total requests: 2/)
    assert.match(report, /avg 3\.0s/)
    assert.match(report, /min 2\.0s/)
    assert.match(report, /max 4\.0s/)
    assert.match(report, /\$0\.0300/)
  })
})

describe("perf markdown file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "throughput-md-"))

  beforeEach(() => {
    fs.rmSync(path.join(dir, ".opencode"), { recursive: true, force: true })
  })

  test("appends a line under .opencode/throughput.md", () => {
    writePerfFile(dir, entry())
    const file = path.join(dir, ".opencode", "throughput.md")
    assert.ok(fs.existsSync(file))
    const content = fs.readFileSync(file, "utf-8")
    assert.match(content, /TTFT 2\.0s \| TPS 50\.0 tok\/s/)
  })

  test("no directory is a no-op", () => {
    assert.doesNotThrow(() => writePerfFile(undefined, entry()))
  })

  test("notes a non-stop finish", () => {
    writePerfFile(dir, entry({ finish: "length" }))
    const content = fs.readFileSync(path.join(dir, ".opencode", "throughput.md"), "utf-8")
    assert.match(content, /\| length\n$/)
  })
})
