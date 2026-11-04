import path from "node:path"
import fs from "node:fs"
import os from "node:os"
import type { LogEntry } from "./types.ts"
import { formatMs, formatNum } from "./metrics.ts"

export const LOG_DIR = path.join(os.homedir(), ".opencode")
export const LOG_FILE = path.join(LOG_DIR, "throughput.jsonl")

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true })
  }
}

export function appendLog(entry: LogEntry) {
  ensureLogDir()
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n", "utf-8")
}

export function readLogs(): LogEntry[] {
  if (!fs.existsSync(LOG_FILE)) return []
  const content = fs.readFileSync(LOG_FILE, "utf-8")
  return content
    .split("\n")
    .filter((l: string) => l.trim())
    .map((l: string) => JSON.parse(l) as LogEntry)
}

/** Appends a human-readable one-liner to `<project>/.opencode/throughput.md`. */
export function writePerfFile(directory: string | undefined, entry: LogEntry) {
  if (!directory) return
  const throughputFile = path.join(directory, ".opencode", "throughput.md")

  const line = `${entry.ts} | ${entry.modelID} | TTFT ${formatMs(entry.ttft_ms)} | TPS ${formatNum(entry.tps)} tok/s | Latency ${formatMs(entry.latency_ms)} | ↑${formatNum(entry.inputTokens)} ↓${formatNum(entry.outputTokens)} ↓r${formatNum(entry.reasoningTokens)} | Cost $${entry.cost.toFixed(4)}${entry.finish && entry.finish !== "stop" ? " | " + entry.finish : ""}\n`

  try {
    fs.mkdirSync(path.dirname(throughputFile), { recursive: true })
    fs.appendFileSync(throughputFile, line, "utf-8")
  } catch {}
}

function average(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((a, b) => a + b, 0) / values.length
}

function sum(entries: LogEntry[], pick: (entry: LogEntry) => number): number {
  return entries.reduce((total, entry) => total + pick(entry), 0)
}

export type BenchmarkQuery = {
  model?: string
  last?: number
}

export function buildBenchmarkReport(
  logs: LogEntry[],
  query: BenchmarkQuery = {}
): string {
  if (logs.length === 0) {
    return "No benchmark data yet. The throughput plugin needs to process at least one LLM response before stats are available."
  }

  const keyword = query.model?.toLowerCase()
  const filtered = keyword
    ? logs.filter(
        (l) => l.model.toLowerCase().includes(keyword) || l.modelID.toLowerCase().includes(keyword)
      )
    : logs

  const sliced = query.last ? filtered.slice(-query.last) : filtered

  const byModel = new Map<string, LogEntry[]>()
  for (const entry of sliced) {
    const arr = byModel.get(entry.model) ?? []
    arr.push(entry)
    byModel.set(entry.model, arr)
  }

  const lines: string[] = []
  lines.push(`## Model Performance Benchmark`)
  lines.push(`Total requests: ${sliced.length}`)
  if (query.model) lines.push(`Filter: ${query.model}`)
  lines.push(``)

  for (const [model, entries] of byModel) {
    const ttfts = entries.filter((e) => e.ttft_ms != null).map((e) => e.ttft_ms!)
    const latencies = entries.filter((e) => e.latency_ms != null).map((e) => e.latency_ms!)
    const tpsList = entries.filter((e) => e.tps != null).map((e) => e.tps!)

    lines.push(`### ${model}`)
    lines.push(`  Requests: ${entries.length}`)
    lines.push(``)
    lines.push(`  **Latency:**`)
    lines.push(
      `    TTFT:  avg ${formatMs(average(ttfts))} | min ${formatMs(ttfts.length ? Math.min(...ttfts) : null)} | max ${formatMs(ttfts.length ? Math.max(...ttfts) : null)}`
    )
    lines.push(
      `    Total: avg ${formatMs(average(latencies))} | min ${formatMs(latencies.length ? Math.min(...latencies) : null)} | max ${formatMs(latencies.length ? Math.max(...latencies) : null)}`
    )
    lines.push(``)
    lines.push(`  **Throughput:**`)
    lines.push(
      `    TPS:  avg ${formatNum(average(tpsList))} | max ${formatNum(tpsList.length ? Math.max(...tpsList) : null)}`
    )
    lines.push(``)
    lines.push(`  **Tokens:**`)
    lines.push(`    Input:     ${formatNum(sum(entries, (e) => e.inputTokens))}`)
    lines.push(`    Output:    ${formatNum(sum(entries, (e) => e.outputTokens))}`)
    lines.push(`    Reasoning: ${formatNum(sum(entries, (e) => e.reasoningTokens))}`)
    lines.push(
      `    Cache R/W: ${formatNum(sum(entries, (e) => e.cacheReadTokens))} / ${formatNum(sum(entries, (e) => e.cacheWriteTokens))}`
    )
    lines.push(``)
    lines.push(`  **Cost:** $${sum(entries, (e) => e.cost).toFixed(4)}`)

    if (entries.length <= 5) {
      lines.push(``)
      lines.push(`  Recent entries:`)
      for (const e of entries) {
        lines.push(
          `    ${e.ts} | ${formatMs(e.ttft_ms)} TTFT | ${formatNum(e.tps)} tok/s | ${formatMs(e.latency_ms)} | cost $${e.cost.toFixed(4)}`
        )
      }
    }

    lines.push(``)
  }

  return lines.join("\n")
}
