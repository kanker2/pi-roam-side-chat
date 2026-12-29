// What other plugins may use of Side Chat (page only): open its window at a point, add actions to a thread.
import { type Context, plugin as base, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1"
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness"
import { plugin, useHeld } from "@earendil-works/pi-roam/v1/web"
import type { ComponentType } from "react"
import { useState } from "react"
import { SideChat } from "./src/own.ts"

/** `point`: a durable entry id; the side chat then sees the conversation up to it, inclusive. */
export type Place = { session: SessionId; conversation: ConversationKey; point?: number }

/** Setting it opens the window. */
export const Showing = plugin("session.side-chat").pageSlot<Place | undefined>("showing", {
  initial: undefined,
})

/** A thread's questions and text answers. `at`: the entry of the conversation it is about. */
export type Exported = { at: number; turns: { question: string; reply: unknown }[] }

export type ThreadActionProps = {
  session: SessionId
  conversation: ConversationKey
  read: (context: Context) => Promise<Exported>
  /** Deletes the open thread from the caller's saved side chats; your action is unmounted by it. */
  discard: (context: Context) => Promise<void>
  /** Closes the Side Chat window. Works after `discard`. */
  close: () => void
}
/** Drawn at the top right of the window, over an open thread that has answers and none in progress. */
export type ThreadAction = { id: string; component: ComponentType<ThreadActionProps> }
export const ThreadActions = base("session.side-chat").registry<
  readonly ThreadAction[],
  readonly ThreadAction[]
>("thread-actions", { version: 1 })

/** Whether the person may ask a side question here; false while loading. */
export function useCanAsk({ session, conversation }: Place): boolean {
  const [pane] = useState(() => uuidv7())
  const hold = useHeld(SideChat, { session, conversation, pane, point: 0 }, [])
  return hold.kind === "ready" && !!hold.held.can.send
}
