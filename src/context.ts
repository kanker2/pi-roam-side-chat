import type { Context } from "@earendil-works/pi-roam/v1"
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness"
import type { Conversation, EntryId, EntryRecord, LiveState, Message } from "@earendil-works/pi-roam/v1/worker"
import { running } from "./live.ts"

export const LIMIT = 40_000
// Kept for the questions and answers before the node's turn, however long that turn is.
const BEFORE = 10_000

type Content = string | readonly { type: string; text?: string }[]
const plain = (content: Content) =>
  typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")

// The head and the tail of a long part.
export const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max / 4)}\n[…]\n${text.slice((-max * 3) / 4)}`

// What an input said and who sent it: never its sender block, chat digest or expanded mentions.
function said(entry: EntryRecord) {
  const message = entry.model?.[0]
  if (message?.role !== "user") return
  const author = inputAuthor(entry)
  if (!author) {
    return entry.kind === "pi.user" ? { author, text: plain(message.content) } : undefined
  }
  if (entry.kind === INPUT_ENTRY && typeof message.content === "string") return
  return {
    author,
    text: typeof message.content === "string" ? message.content : plain(saidParts(message.content, entry)),
  }
}

/** A question: a person's message. */
export const asks = (entry: EntryRecord) =>
  entry.model?.[0]?.role === "user" && inputAuthor(entry)?.kind === "person"

// A turn goes from a question to the next one, or to where the chat was cleared.
const starts = (entry: EntryRecord) => asks(entry) || (entry.kind === "pi.reset" && !entry.model)

// Durable returns newest first. Only questions and text answers: no tool traffic or reasoning.
export function snapshot(entries: readonly EntryRecord[], limit = LIMIT) {
  const lines: string[] = []
  let remaining = limit
  for (const entry of entries) {
    if (entry.kind === "pi.reset" || remaining <= 0) break
    const message = entry.model?.[0]
    const sent = said(entry)
    let text: string
    if (sent) {
      if (sent.author && sent.author.kind !== "person") continue
      text = sent.text
    } else if (entry.kind === "pi.assistant" && message?.role === "assistant") {
      if (message.content.some((part) => part.type === "toolCall")) continue
      text = plain(message.content)
    } else continue
    if (!text.trim()) continue
    const line = `${message!.role}: ${text}`.slice(-remaining)
    lines.push(line)
    remaining -= line.length + 2
  }
  return lines.reverse().join("\n\n")
}

// A model's message, part by part, with what it thought and what it called.
export function reply(content: Extract<Message, { role: "assistant" }>["content"]): string[] {
  return content.flatMap((part) => {
    if (part.type === "thinking") {
      return part.redacted || !part.thinking.trim() ? [] : [`reasoning: ${clip(part.thinking, 4_000)}`]
    }
    if (part.type === "text") return part.text.trim() ? [`assistant: ${part.text}`] : []
    return [`tool call: ${part.name}\narguments: ${clip(JSON.stringify(part.arguments) ?? "", 4_000)}`]
  })
}

// Everything one entry of the node's turn holds.
function detail(entry: EntryRecord): string[] {
  const message = entry.model?.[0]
  if (!message) return []
  if (entry.kind === "pi.reset") return [`handoff: ${clip(plain(message.content as Content), 8_000)}`]
  const sent = said(entry)
  if (sent) {
    const { author, text } = sent
    const from =
      !author || author.kind === "person"
        ? "user"
        : author.kind === "subagent"
          ? `subagent report from ${author.name} (${author.outcome})`
          : `message from ${author.kind} ${author.name}`
    return text.trim() ? [`${from}: ${clip(text, 8_000)}`] : []
  }
  if (message.role === "assistant") return reply(message.content)
  if (message.role !== "toolResult") return []
  const error = message.isError ? " (error)" : ""
  return [`tool result: ${message.toolName}${error}\n${clip(plain(message.content), 8_000)}`]
}

// The question and then the newest steps that fit.
export function trim(parts: readonly string[], limit: number, more = false) {
  const [question, ...steps] = parts
  if (question === undefined) return ""
  const kept: string[] = []
  let remaining = limit - question.length
  let from = steps.length
  while (from > 0 && remaining > 200) {
    const step = steps[--from]!
    if (step.length > remaining) more = true
    kept.unshift(step.slice(-remaining))
    remaining -= step.length + 2
  }
  return [question, ...(more || from > 0 ? ["[earlier steps left out]"] : []), ...kept].join("\n\n")
}

/** A line about the entry a side chat belongs to. */
export function label(entry: EntryRecord) {
  const message = entry.model?.[0]
  let text = said(entry)?.text ?? ""
  if (message?.role === "assistant") {
    text =
      plain(message.content) ||
      message.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : [])).join(", ")
  } else if (message?.role === "toolResult") text = message.toolName
  return text.replace(/\s+/g, " ").trim().slice(0, 80) || null
}

type Path = Pick<Conversation, "entries">
type Query = Parameters<Conversation["entries"]>[0]

// The first entry `match` takes, in the query's order; `last`: the final one read.
async function search(path: Path, query: Query, match: (entry: EntryRecord) => boolean, ctx: Context) {
  let last: EntryRecord | undefined
  let cursor: Parameters<Path["entries"]>[2]
  do {
    const page = await path.entries(query, 100, cursor, ctx)
    const hit = page.items.find(match)
    if (hit) return { hit, last: hit }
    last = page.items.at(-1) ?? last
    cursor = page.next
  } while (cursor)
  return { hit: undefined, last }
}

export async function entryAt(path: Path, id: EntryId, ctx: Context) {
  return (await path.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, ctx)).items[0]
}

/** The entry a side chat belongs to; `live`: it follows the turn that entry's question starts. */
export type Bound = { node: EntryId; live: boolean }

const after = (node: EntryId) => ({ order: "ascending", minEntryId: (node + 1) as EntryId }) as const

/** A side chat asked from the entry `node`: it follows the turn when that is the last question. */
export async function bindAt(path: Path, node: EntryId, ctx: Context): Promise<Bound> {
  const entry = await entryAt(path, node, ctx)
  const live = !!entry && asks(entry) && !(await search(path, after(node), starts, ctx)).hit
  return { node, live }
}

/** A side chat asked from the button: the last question, or the first entry when nobody asked yet. */
export async function bindLast(path: Path, ctx: Context): Promise<Bound | undefined> {
  const { last } = await search(path, { order: "descending" }, starts, ctx)
  return last && { node: last.id, live: true }
}

// What a side chat reads of `path`: the turn that starts at `first`, up to `end` (undefined: it can still grow).
export async function cut(path: Path, { node, live }: Bound, ctx: Context) {
  const first = (await search(path, { order: "descending", maxEntryId: node }, starts, ctx)).last!
  if (live && first.id === node) {
    const next = (await search(path, after(node), starts, ctx)).hit
    return { first, end: next && ((next.id - 1) as EntryId), calls: undefined }
  }
  const message = (await entryAt(path, node, ctx))?.model?.[0]
  const calls =
    message?.role === "assistant"
      ? message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []))
      : []
  if (!calls.length) return { first, end: node, calls: undefined }
  // A node that was a running tool ends with the results of its calls, whenever they come.
  const pending = new Set(calls)
  const { hit } = await search(
    path,
    after(node),
    (entry) => {
      const next = entry.model?.[0]
      if (next?.role === "toolResult") pending.delete(next.toolCallId)
      return !pending.size || next?.role === "assistant" || starts(entry)
    },
    ctx,
  )
  return { first, end: hit && ((pending.size ? hit.id - 1 : hit.id) as EntryId), calls }
}

/**
 * What the model is told about the main conversation: the questions and answers before the node's turn, then that turn
 * in full up to the node. Read `live` before calling: it must not be newer than the entries.
 */
export async function quote(path: Path, bound: Bound, live: LiveState | undefined, ctx: Context) {
  const { first, end, calls } = await cut(path, bound, ctx)
  const page = await path.entries(
    { order: "descending", minEntryId: first.id, maxEntryId: end },
    100,
    undefined,
    ctx,
  )
  const steps = [first, ...page.items.filter(({ id }) => id > first.id).reverse()]
  const parts = [
    ...steps.flatMap(detail),
    ...(end === undefined ? running(live, page.items, calls) : []),
  ]
  const before =
    first.kind === "pi.reset"
      ? []
      : (await path.entries({ order: "descending", maxEntryId: (first.id - 1) as EntryId }, 100, undefined, ctx))
          .items
  const turn = trim(parts, LIMIT - Math.min(snapshot(before).length, BEFORE), page.next !== undefined)
  const earlier = snapshot(before, LIMIT - turn.length)
  return [
    earlier && `Conversation snapshot (quoted):\n${JSON.stringify(earlier)}`,
    turn && `The turn this side chat is about, in full (quoted):\n${JSON.stringify(turn)}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}
