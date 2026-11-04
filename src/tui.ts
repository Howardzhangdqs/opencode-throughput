import { Plugin } from "@opencode/plugin/tui"
import { buildLogMsg, createStepTracker, toastVariant, TRACKED_EVENTS } from "./metrics.ts"

/**
 * TUI part of the throughput plugin: renders the per-step metrics as a toast in
 * the terminal client. The server part keeps the logs and the `benchmark` tool.
 */
export const ThroughputTuiPlugin = Plugin.define({
  id: "throughput.tui",
  setup(ctx) {
    const tracker = createStepTracker()
    const unsubscribes: Array<() => void> = []

    for (const type of TRACKED_EVENTS) {
      unsubscribes.push(
        ctx.data.on(type, (event) => {
          const entry = tracker.handle(event)
          if (!entry) return
          ctx.ui.toast.show({
            title: "Throughput",
            message: buildLogMsg(entry),
            variant: toastVariant(entry),
            duration: 4000,
            sessionID: entry.sessionID,
          })
        })
      )
    }

    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  },
})

export default ThroughputTuiPlugin
