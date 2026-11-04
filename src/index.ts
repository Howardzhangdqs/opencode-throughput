import { Plugin } from "@opencode/plugin"
import { buildLogMsg, createStepTracker, TRACKED_EVENTS } from "./metrics.ts"
import { appendLog, buildBenchmarkReport, readLogs, writePerfFile } from "./report.ts"
import type { LogEntry, TrackedEvent } from "./types.ts"

export const PLUGIN_ID = "throughput"

const BENCHMARK_TOOL = {
  name: "benchmark",
  description:
    "Query model performance benchmarks including latency, throughput (TTFT, TPS), token usage, and cost. Shows stats aggregated by model.",
  input: {
    type: "object",
    properties: {
      model: {
        type: "string",
        description:
          "Filter by model name (partial match, e.g. 'claude' or 'gpt'). Omit for all models.",
      },
      last: {
        type: "integer",
        minimum: 1,
        description: "Only show the last N entries (default: show all)",
      },
    },
    additionalProperties: false,
  },
} as const

export const ThroughputPlugin = Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        ...BENCHMARK_TOOL,
        async execute(input) {
          const args = (input ?? {}) as { model?: string; last?: number }
          return { content: buildBenchmarkReport(readLogs(), args) }
        },
      })
    })

    const directory = ctx.location.directory
    const tracker = createStepTracker()
    const controller = new AbortController()

    function record(entry: LogEntry) {
      try {
        appendLog(entry)
      } catch (error) {
        console.error(`[${PLUGIN_ID}] failed to append throughput log`, error)
      }
      writePerfFile(directory, entry)
      console.log(`[${PLUGIN_ID}] ${buildLogMsg(entry)}`)
    }

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [...TRACKED_EVENTS],
          signal: controller.signal,
        })) {
          const entry = tracker.handle(event as TrackedEvent)
          if (entry) record(entry)
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error(`[${PLUGIN_ID}] event stream failed`, error)
        }
      }
    })()

    return () => controller.abort()
  },
})

export default ThroughputPlugin
