import type { LogEntry, TrackedEvent } from "./types.ts"

/** Events that carry timing information for one model step. */
export const TRACKED_EVENTS = [
  "session.step.started",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.text.started",
  "session.reasoning.started",
  "session.execution.failed",
] as const

export type TrackedEventType = (typeof TRACKED_EVENTS)[number]

/** Drop half-finished steps that never produced an end event. */
const STALE_STEP_MS = 15 * 60 * 1000

type PendingStep = {
  sessionID: string
  providerID: string
  modelID: string
  started: number
  firstOutput?: number
}

export function modelKey(providerID: string, modelID: string): string {
  return `${providerID}/${modelID}`
}

/**
 * Turns OpenCode V2 step events into one {@link LogEntry} per model step.
 *
 * A step starts with `session.step.started`, the first streamed token or
 * reasoning chunk marks time-to-first-token, and `session.step.ended` (or
 * `session.step.failed`) closes it with token and cost accounting.
 */
export function createStepTracker(now: () => number = Date.now) {
  const pending = new Map<string, PendingStep>()

  function prune() {
    const cutoff = now() - STALE_STEP_MS
    for (const [id, step] of pending) {
      if (step.started < cutoff) pending.delete(id)
    }
  }

  function start(event: TrackedEvent) {
    const data = event.data ?? {}
    const id = data.assistantMessageID
    if (!id) return
    pending.set(id, {
      sessionID: data.sessionID ?? "",
      providerID: data.model?.providerID ?? "",
      modelID: data.model?.id ?? "",
      started: data.started ?? event.created,
    })
  }

  function firstOutput(event: TrackedEvent) {
    const id = event.data?.assistantMessageID
    if (!id) return
    const step = pending.get(id)
    if (!step || step.firstOutput !== undefined) return
    step.firstOutput = event.created
  }

  function finish(event: TrackedEvent): LogEntry | undefined {
    const data = event.data ?? {}
    const id = data.assistantMessageID
    if (!id) return

    const step = pending.get(id)
    // Without a start event there is nothing to measure against, and no model
    // to attribute the step to. This only happens when the plugin loads while a
    // step is already streaming.
    if (!step) return
    pending.delete(id)

    const ended = event.created
    const latency = ended - step.started
    const ttft = step.firstOutput === undefined ? null : step.firstOutput - step.started
    const tokens = data.tokens ?? {}
    const output = tokens.output ?? 0
    const generation = step.firstOutput === undefined ? 0 : ended - step.firstOutput
    const tps = generation > 0 && output > 0 ? (output / generation) * 1000 : null
    const finish = data.finish ?? (event.type === "session.step.failed" ? "error" : undefined)

    return {
      ts: new Date(event.created).toISOString(),
      model: modelKey(step.providerID, step.modelID),
      providerID: step.providerID,
      modelID: step.modelID,
      sessionID: data.sessionID ?? step.sessionID,
      messageID: id,
      ttft_ms: ttft,
      tps,
      latency_ms: latency,
      inputTokens: tokens.input ?? 0,
      outputTokens: output,
      reasoningTokens: tokens.reasoning ?? 0,
      cacheReadTokens: tokens.cache?.read ?? 0,
      cacheWriteTokens: tokens.cache?.write ?? 0,
      cost: data.cost ?? 0,
      finish,
    }
  }

  function handle(event: TrackedEvent): LogEntry | undefined {
    prune()
    switch (event.type) {
      case "session.step.started":
        start(event)
        return
      case "session.text.started":
      case "session.reasoning.started":
      case "session.step.streamed":
        firstOutput(event)
        return
      case "session.step.ended":
      case "session.step.failed":
        return finish(event)
      case "session.execution.failed": {
        // The run aborted: drop anything still pending for that session.
        const sessionID = event.data?.sessionID
        if (!sessionID) return
        for (const [id, step] of pending) {
          if (step.sessionID === sessionID) pending.delete(id)
        }
        return
      }
      default:
        return
    }
  }

  return { handle, pending }
}

export function formatNum(n: number | null): string {
  if (n == null) return "N/A"
  if (n >= 1000000) return (n / 1000000).toFixed(2) + "M"
  if (n >= 1000) return (n / 1000).toFixed(1) + "k"
  return n.toFixed(n >= 100 ? 0 : 1)
}

export function formatMs(ms: number | null): string {
  if (ms == null) return "N/A"
  if (ms >= 60000) return (ms / 60000).toFixed(1) + "m"
  if (ms >= 1000) return (ms / 1000).toFixed(1) + "s"
  return ms.toFixed(0) + "ms"
}

export function buildLogMsg(entry: LogEntry): string {
  const shortModel =
    entry.modelID.length > 28 ? entry.modelID.slice(0, 26) + ".." : entry.modelID
  const parts = [
    shortModel,
    formatMs(entry.ttft_ms) + " TTFT",
    formatNum(entry.tps) + " tok/s",
    formatMs(entry.latency_ms),
    "\u2191" + formatNum(entry.inputTokens) + " \u2193" + formatNum(entry.outputTokens),
  ]
  return parts.join(" | ")
}

export function toastVariant(entry: LogEntry): "info" | "success" | "warning" | "error" {
  return entry.finish === "error" ? "warning" : "info"
}
