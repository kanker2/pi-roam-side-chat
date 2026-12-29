import { defineDoc } from "@earendil-works/pi-roam/v1/worker"
import { sideChatPlugin } from "../plugin.ts"

// An AssistantMessage as JSON.
type Reply = { [key: string]: never }

export type Saved = {
  id: string
  person: string
  at: number
  // The entry the thread is about, and the point it was opened at, if it was.
  from?: number
  point?: number
  // The question and the reply only: the snapshot of the main conversation is never stored.
  turns: { id: string; question: string; answer: string; at: number; reply: Reply }[]
}

// Saved side threads of a conversation; each person sees only their own.
export const Threads = defineDoc<{ threads: Saved[] }>({
  kind: sideChatPlugin.id("threads"),
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ threads: [] }),
  checkpointWhen: () => true,
})
