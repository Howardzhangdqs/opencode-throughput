export type LogEntry = {
  ts: string
  model: string
  providerID: string
  modelID: string
  sessionID: string
  messageID: string
  ttft_ms: number | null
  tps: number | null
  latency_ms: number | null
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cost: number
  finish: string | undefined
}

/**
 * The OpenCode V2 events the plugin consumes. Only the fields that are read are
 * declared, so both the server event stream and the TUI data store satisfy it.
 */
export type TrackedEvent = {
  type: string
  created: number
  data?: {
    sessionID?: string
    assistantMessageID?: string
    model?: { id?: string; providerID?: string }
    started?: number
    finish?: string
    cost?: number
    tokens?: {
      input?: number
      output?: number
      reasoning?: number
      cache?: { read?: number; write?: number }
    }
    error?: { message?: string }
  }
}
