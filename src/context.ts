import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness"
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker"

/** A question a person typed. */
export const typed = (entry: EntryRecord) =>
  entry.model?.[0]?.role === "user" &&
  (entry.kind === "pi.user" || (entry.kind === INPUT_ENTRY && inputAuthor(entry)?.kind === "person"))

// Durable returns newest first. Keep only what people typed and Pi answered, never
// sender blocks, expanded mentions, chat digests, tool traffic or hidden reasoning.
export function snapshot(entries: readonly EntryRecord[]) {
  const lines: string[] = []
  let remaining = 40_000
  // The newest entry actually quoted.
  let at: number | undefined
  for (const entry of entries) {
    if (entry.kind === "pi.reset" || remaining <= 0) break
    const message = entry.model?.[0]
    let content: string | readonly { type: string; text?: string }[]
    if (entry.kind === INPUT_ENTRY && message?.role === "user") {
      if (!typed(entry) || typeof message.content === "string") continue
      content = saidParts(message.content, entry)
    } else if (entry.kind === "pi.user" && message?.role === "user") {
      content = message.content
    } else if (entry.kind === "pi.assistant" && message?.role === "assistant") {
      if (message.content.some((part) => part.type === "toolCall")) continue
      content = message.content
    } else continue

    const text =
      typeof content === "string"
        ? content
        : content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
    if (!text.trim()) continue
    const line = `${message.role}: ${text}`.slice(-remaining)
    lines.push(line)
    at ??= entry.id
    remaining -= line.length + 2
  }
  const newest = lines[0]
  return { text: lines.reverse().join("\n\n"), at, newest }
}
