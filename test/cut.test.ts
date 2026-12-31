import assert from "node:assert/strict"
import { test } from "node:test"
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1"
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness"
import { ids } from "@earendil-works/pi-roam/v1/testing"
import {
  type EntryRecord,
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type LiveState,
  type Message,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker"
import { bindAt, bindLast, quote, trim } from "../src/context.ts"

const entry = (id: number, message: Message, kind = "pi.assistant", data?: object) =>
  ({ id: ids.entry(id), conversationId: ROOT_CONVERSATION_ID, kind, model: [message], data }) as EntryRecord
const person = (id: number, text: string) =>
  entry(id, { role: "user", timestamp: id, content: [fauxText("sender"), fauxText(text)] }, INPUT_ENTRY, {
    author: { kind: "person" },
  })
const report = entry(
  4,
  { role: "user", timestamp: 4, content: [fauxText("sender"), fauxText("found it")] },
  INPUT_ENTRY,
  { author: { kind: "subagent", name: "Scout", outcome: "answered" } },
)
const calls = entry(
  2,
  fauxAssistantMessage([
    fauxToolCall("bash", { command: "make" }, { id: "a" }),
    fauxToolCall("bash", { command: "test" }, { id: "b" }),
  ]),
)
const result = (id: number, call: string, text: string) =>
  entry(id, {
    role: "toolResult",
    toolCallId: call,
    toolName: "bash",
    content: [fauxText(text)],
    isError: false,
    timestamp: id,
  }, "pi.tool-result")

// A conversation's entries as Durable pages them.
const path = (entries: EntryRecord[]) => ({
  entries: async (query: { order?: string; minEntryId?: number; maxEntryId?: number }) => {
    const items = entries
      .filter((e) => e.id >= (query.minEntryId ?? 0) && e.id <= (query.maxEntryId ?? Infinity))
      .sort((a, b) => (query.order === "ascending" ? a.id - b.id : b.id - a.id))
    return { items, next: undefined }
  },
})

const live = {
  tools: [{ callId: "a", name: "bash", status: "running", output: "half way" }],
  generation: {
    attempt: 1,
    message: { ...fauxAssistantMessage([fauxThinking("NEW THOUGHT"), fauxText("writing")]), timestamp: 99 },
  },
} as unknown as LiveState

test("a live turn includes what is being written and the running tools", async () => {
  const chat = path([person(1, "go"), calls])
  const bound = await bindLast(chat as never, context)
  assert.deepEqual(bound, { node: 1, live: true })
  const text = await quote(chat as never, bound!, live, context)
  assert.match(text, /still being written, reasoning: NEW THOUGHT/)
  assert.match(text, /still being written, assistant: writing/)
  assert.match(text, /tool running: bash.*half way/)
})

test("on a running tool: its partial output, then its results, and nothing after them", async () => {
  const running = path([person(1, "go"), calls])
  const bound = await bindAt(running as never, ids.entry(2), context)
  const during = await quote(running as never, bound, live, context)
  assert.match(during, /half way/)
  assert.doesNotMatch(during, /NEW THOUGHT/)
  const done = path([
    person(1, "go"),
    calls,
    result(3, "a", "built"),
    report,
    result(5, "b", "passed"),
    entry(6, fauxAssistantMessage("all green")),
    person(7, "next"),
  ])
  const after = await quote(done as never, bound, live, context)
  assert.match(after, /built.*subagent report from Scout \(answered\): found it.*passed/)
  assert.doesNotMatch(after, /half way|NEW THOUGHT|all green|next/)
  // The last question's turn keeps reports, and ends at the next question.
  const turn = await quote(done as never, { node: ids.entry(1), live: true }, live, context)
  assert.match(turn, /go.*found it.*all green/)
  assert.doesNotMatch(turn, /next|half way|NEW THOUGHT/)
})

test("trimming keeps the question and the newest steps", () => {
  const text = trim(["user: q", "a".repeat(600), "b".repeat(600), "c".repeat(600)], 1_000)
  assert.ok(text.startsWith("user: q\n\n[earlier steps left out]\n\n"))
  assert.ok(text.endsWith("c".repeat(600)))
  assert.ok(text.length < 1_050)
  assert.ok(!text.includes("a"+"a"))
})
