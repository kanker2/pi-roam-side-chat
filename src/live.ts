import type { EntryRecord, LiveState } from "@earendil-works/pi-roam/v1/worker"
import { clip, reply } from "./context.ts"

type Slot = NonNullable<LiveState["tools"]>[number] | NonNullable<LiveState["nestedTools"]>[number]

const active = (slot: Slot) => ["running", "waiting", "sleeping"].includes(slot.status)

// What is in progress now and not in `entries` yet: the answer being written, then the running tool calls with their
// arguments and the tail of their output. `calls`: only these calls (and those they made), and no answer.
// A nested call carries its arguments; a model's own call has them in its assistant entry.
export function running(
  live: LiveState | undefined,
  entries: readonly EntryRecord[],
  calls?: readonly string[],
): string[] {
  const messages = entries.flatMap((entry) => entry.model ?? [])
  const done = new Set(messages.flatMap((m) => (m.role === "toolResult" ? [m.toolCallId] : [])))
  const partial = live?.generation?.message as unknown as
    | Extract<(typeof messages)[number], { role: "assistant" }>
    | undefined
  const written =
    !calls && partial && !messages.some((m) => m.role === "assistant" && m.timestamp === partial.timestamp)
      ? reply(partial.content).map((part) => `still being written, ${part}`)
      : []
  const slots: Slot[] = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].filter(
    (slot) =>
      active(slot) &&
      !done.has(slot.callId) &&
      (!calls || calls.some((id) => slot.callId === id || slot.callId.startsWith(`${id}/`))),
  )
  return [
    ...written,
    ...slots.map((slot) => {
      const args =
        "arguments" in slot
          ? slot.arguments
          : messages
              .flatMap((message) => (message.role === "assistant" ? message.content : []))
              .flatMap((part) => (part.type === "toolCall" && part.id === slot.callId ? [part] : []))[0]
              ?.arguments
      return `tool running: ${slot.name}\narguments: ${clip(JSON.stringify(args) ?? "", 4_000)}\noutput so far:\n${(slot.output ?? "").slice(-8_000)}`
    }),
  ]
}
