import { defineDoc } from "@earendil-works/pi-roam/v1/worker"
import { sideChatPlugin } from "../plugin.ts"

// An AssistantMessage as JSON.
type Reply = { [key: string]: never }

export type Saved = {
  id: string
  person: string
  at: number
  // The entry it belongs to: it reads nothing after it, and every path through it shows the thread.
  origin?: number
  // It follows the turn `origin`'s question starts. Threads saved without it do, when `origin` is a question.
  live?: boolean
  // Only in threads saved before they belonged to one entry: the one asked about, and the one last seen.
  point?: number
  from?: number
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
