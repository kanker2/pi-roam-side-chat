import { defineDoc } from "@earendil-works/pi-roam/v1/worker"
import { sideChatPlugin } from "../plugin.ts"

// An AssistantMessage as JSON.
type Reply = { [key: string]: never }

export type Saved = {
  id: string
  person: string
  at: number
  // The entry it started at (every path through it shows the thread), the one its last question saw,
  // and the entry it was asked about, if it was asked from one. Threads saved before `origin` lack it.
  origin?: number
  from?: number
  point?: number
  // The question and the reply only: the snapshot of the main conversation is never stored.
  turns: { id: string; question: string; answer: string; at: number; reply: Reply }[]
}

// Saved side threads, in the conversation each one started in; each person sees only their own.
export const Threads = defineDoc<{ threads: Saved[] }>({
  kind: sideChatPlugin.id("threads"),
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ threads: [] }),
  checkpointWhen: () => true,
})
