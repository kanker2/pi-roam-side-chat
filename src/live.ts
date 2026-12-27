import type { EntryRecord, LiveState } from "@earendil-works/pi-roam/v1/worker"

type Slot = NonNullable<LiveState["tools"]>[number] | NonNullable<LiveState["nestedTools"]>[number]

const active = (slot: Slot) => ["running", "waiting", "sleeping"].includes(slot.status)

// The tool calls in progress now, with their arguments and the tail of their output so far.
// A nested call carries its arguments; a model's own call has them in its assistant entry.
export function running(live: LiveState | undefined, entries: readonly EntryRecord[]): string {
  const slots: Slot[] = [...(live?.tools ?? []), ...(live?.nestedTools ?? [])].filter(active)
  return slots
    .map((slot) => {
      const args =
        "arguments" in slot
          ? slot.arguments
          : entries
              .flatMap((entry) => (entry.kind === "pi.assistant" ? (entry.model ?? []) : []))
              .flatMap((message) => (message.role === "assistant" ? message.content : []))
              .flatMap((part) => (part.type === "toolCall" && part.id === slot.callId ? [part] : []))[0]
              ?.arguments
      const call = JSON.stringify(args) ?? ""
      return `tool: ${slot.name}\narguments: ${call.slice(0, 4_000)}\noutput so far:\n${(slot.output ?? "").slice(-8_000)}`
    })
    .join("\n\n")
}
