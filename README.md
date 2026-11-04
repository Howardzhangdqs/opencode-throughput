# opencode-throughput

Real-time LLM performance monitoring plugin for [OpenCode](https://opencode.ai) V2. Tracks latency, throughput, token usage, and cost per model with toast notifications and JSONL logging.

## Features

- **TTFT** (Time To First Token) — measures how fast the model starts generating
- **TPS** (Tokens Per Second) — generation throughput during streaming
- **Total Latency** — end-to-end time for each model step
- **Token Usage** — input, output, reasoning, cache read/write
- **Cost Tracking** — per-request and cumulative cost
- **Toast Notifications** — real-time performance summary after each model step
- **JSONL Logging** — persistent logs at `~/.opencode/throughput.jsonl`
- **Benchmark Tool** — query historical stats on demand from the AI agent

Requires OpenCode V2 (`@opencode/plugin` 2.x). The plugin uses the V2 plugin API:
`Plugin.define({ id, setup })`, `ctx.event.subscribe`, `ctx.tool.transform`, and a
TUI part for the toast.

## Installation

Add to your `opencode.json(c)`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-throughput"]
}
```

OpenCode installs the package from npm at startup and loads every part it exports:
the server part (`.`), which records metrics and registers the `benchmark` tool, and
the TUI part (`./tui`), which shows the toast.

## Usage

Once installed, the plugin runs automatically:

1. **After each model step**, a toast notification appears with metrics:

   ```
   claude-sonnet-4 | 2.1s TTFT | 58.3 tok/s | 4.2s | ↑1.2k ↓892
   ```

2. **Logs are written** to `~/.opencode/throughput.jsonl` (one JSON object per line)
   and to `<project>/.opencode/throughput.md` (one readable line per step)

3. **Query benchmarks** — ask the AI agent to use the `benchmark` tool:

   > "Show me the benchmark stats for claude"
   > "Compare model performance"
   > "Show the last 10 requests"

## Benchmark Tool Args

| Arg | Type | Description |
|-----|------|-------------|
| `model` | string (optional) | Filter by model name (partial match) |
| `last` | number (optional) | Only show the last N entries |

## Log Format

Each line in `~/.opencode/throughput.jsonl`:

```json
{
  "ts": "2026-03-21T10:00:00.000Z",
  "model": "anthropic/claude-sonnet-4",
  "providerID": "anthropic",
  "modelID": "claude-sonnet-4",
  "sessionID": "abc123",
  "messageID": "def456",
  "ttft_ms": 2100,
  "tps": 58.3,
  "latency_ms": 4200,
  "inputTokens": 1200,
  "outputTokens": 892,
  "reasoningTokens": 0,
  "cacheReadTokens": 500,
  "cacheWriteTokens": 200,
  "cost": 0.0234,
  "finish": "stop"
}
```

Metrics are recorded per **step** (one model call), so a turn with tool calls
produces one entry per request. `messageID` is the assistant message the step
belongs to.

## How It Works

The plugin subscribes to OpenCode V2 session events:

| Event | Used for |
|-------|----------|
| `session.step.started` | Model reference and step start time |
| `session.text.started` / `session.reasoning.started` / `session.step.streamed` | First streamed output (TTFT) |
| `session.step.ended` | Latency, output tokens, `finish`, `cost`, token usage |
| `session.step.failed` | Failed steps, logged with `finish: "error"` |
| `session.execution.failed` | Drops steps that never completed |

## Project layout

```
src/index.ts    server part: event subscription, log writers, benchmark tool
src/tui.ts      TUI part: toast notifications
src/metrics.ts  step tracker and formatting helpers
src/report.ts   log file IO and benchmark aggregation
src/types.ts    shared types
```

## Development

This repo is also its own local plugin. OpenCode auto-discovers
`.opencode/plugins/throughput/`, whose `index.ts` and `tui.ts` re-export the
implementation from `src/`, so edits take effect on save.

To point another project at a checkout, configure a plugin directory (a
directory, not a file):

```json
{
  "plugins": [{ "package": "file:///absolute/path/to/opencode-throughput" }]
}
```

Or copy the `.opencode/plugins/throughput/` directory into that project.

### Typecheck and test

```bash
npm install
npm run typecheck
npm test
```

### Publish

```bash
npm publish --access public
```

## License

MIT
