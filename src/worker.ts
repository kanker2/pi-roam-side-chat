import { type Context, defineFacet, forbidden, invalid, until, uuidv7, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1"
import { conversationId } from "@earendil-works/pi-roam/v1/harness"
import {
  admitBySessionAccess,
  defineExtension,
  defineTask,
  LiveDoc,
  type Message,
  type UserMessage,
} from "@earendil-works/pi-roam/v1/worker"
import { HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness"
import type { EntryId } from "@earendil-works/pi-roam/v1/worker"
import { sideChatPlugin } from "../plugin.ts"
import { snapshot } from "./context.ts"
import { running } from "./live.ts"
import { messages } from "./messages.ts"
import { answer, type Request } from "./model.ts"
import { SideChat, type Summary, type Turn } from "./own.ts"
import { type Saved, Threads } from "./store.ts"

export default defineFacet((host, self) => {
  // The task runtime owns Roam's authorized models. Persist only an opaque ID,
  // never the question, transcript, or reply. A restart must not repeat a request.
  const requests = new Map<string, Request>()
  const Answer = defineTask<string, { phase: "answer" }, null>({
    name: sideChatPlugin.id("answer"),
    version: 1,
    initial: () => ({ phase: "answer" }),
    phases: {
      answer: async ({ input }, runtime, ctx) => {
        const request = requests.get(input)
        if (request)
          request.result = await answer(
            request,
            await runtime.agent(ctx),
            runtime.models,
            runtime.signal,
          )
        await runtime.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
          ctx,
        )
      },
    },
    abort: (_task, runtime, ctx) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
  })
  self.contribute(HarnessPlugins, [
    defineExtension({ name: sideChatPlugin.id("tasks"), tasks: [Answer] }),
  ])

  host.serve(
    SideChat,
    ({ conversation, point: opened }, _principal, _admitted, object) => {
      const harness = object.registry(SessionHarness)
      const turns = object.writable<Turn[]>([])
      const current = object.writable<Turn | null>(null)
      const threads = object.writable<Summary[]>([])
      let history: Message[] = []
      let thread = uuidv7()
      // A new or reopened thread gets a snapshot of the main conversation as it is now.
      let attach = true
      // The point this thread is about (undefined: the conversation as it is), and the entry it comes from.
      let point = opened || undefined
      let from: number | undefined
      const about = object.writable<string | null>(null)
      const branchable = object.writable(false)

      const person = (principal: PiRoamPrincipal | undefined) => {
        if (principal?.kind !== "person") throw forbidden("Side Chat requires a person")
        return principal.person
      }
      const conversationOf = async (ctx: Context) => {
        const open = await until(harness, (value) => value !== undefined, ctx)
        if (!open || open.closing) throw forbidden("Session closed")
        await open.ready(ctx)
        const source = await open.durable.conversation(conversationId(conversation), ctx)
        if (!source) throw invalid("args", "No such conversation")
        return { open, source }
      }
      const saved = async (by: string, ctx: Context) => {
        const { open, source } = await conversationOf(ctx)
        const doc = await open.durable.snapshot(Threads, source.id, ctx)
        return (doc?.threads ?? []).filter((item) => item.person === by)
      }
      // The entries a side chat at `point` may read: those of the conversation that owns it.
      const upTo = async (at: number, ctx: Context) => {
        const { open, source } = await conversationOf(ctx)
        const owner = await source.commit(async (tx) => {
          const entry = await tx.entry(at as EntryId)
          const found = entry && (await tx.conversation(entry.conversationId))
          return found && (!found.owner || found.id === source.id) ? found.id : undefined
        }, ctx)
        const conversation = owner && (await open.durable.conversation(owner, ctx))
        if (!conversation) throw invalid("args", "No such point")
        return (await conversation.entries({ order: "descending", maxEntryId: at as EntryId }, 100, undefined, ctx)).items
      }
      const describe = async (ctx: Context) => {
        const newest = point === undefined ? undefined : snapshot(await upTo(point, ctx)).newest
        about.set(newest?.replace(/^\w+: /, "").replace(/\s+/g, " ").slice(0, 80) ?? null)
      }
      const list = async (by: string, ctx: Context) => {
        threads.set(
          (await saved(by, ctx))
            .map(({ id, at, turns }) => ({ id, at, question: turns[0]!.question.slice(0, 120) }))
            .sort((a, b) => b.at - a.at),
        )
      }
      const idle = () => {
        if (current.value) throw invalid("args", "Side Chat is answering")
      }
      const start = () => {
        history = []
        thread = uuidv7()
        attach = true
        point = opened || undefined
        from = undefined
        branchable.set(false)
        turns.set([])
      }

      const remove = async (id: string, by: string, ctx: Context) => {
        idle()
        const { source } = await conversationOf(ctx)
        await source.commit(async (tx) => {
          const doc = await tx.doc(Threads, source.id)
          const index = doc.threads.findIndex((item) => item.id === id && item.person === by)
          if (index >= 0) doc.threads.splice(index, 1)
        }, ctx)
        if (id === thread) start()
        await describe(ctx)
        await list(by, ctx)
        return null
      }

      return {
        turns: () => object.derive([turns], ([value]) => value),
        current: () => object.derive([current], ([value]) => value),
        threads: () => object.derive([threads], ([value]) => value),
        about: () => object.derive([about], ([value]) => value),
        branchable: () => object.derive([branchable], ([value]) => value),
        read: async (_args, ctx) => {
          const by = person(ctx.principal)
          const found = (await saved(by, ctx)).find((item) => item.id === thread)
          if (found?.from === undefined) throw invalid("args", "No answered Side Chat")
          return { at: found.from, turns: found.turns.map(({ question, reply }) => ({ question, reply })) }
        },
        refresh: async (ctx) => {
          await describe(ctx)
          await list(person(ctx.principal), ctx)
          return null
        },
        show: async (id, ctx) => {
          idle()
          const found = (await saved(person(ctx.principal), ctx)).find((item) => item.id === id)
          if (!found) throw invalid("args", "No such Side Chat")
          thread = found.id
          point = found.point
          from = found.from
          branchable.set(from !== undefined)
          await describe(ctx)
          attach = true
          history = found.turns.flatMap((turn): Message[] => [
            { role: "user", content: turn.question, timestamp: turn.at },
            turn.reply as unknown as Message,
          ])
          turns.set(found.turns.map(({ id, question, answer }) => ({ id, question, answer })))
          return null
        },
        back: async (ctx) => {
          idle()
          start()
          await describe(ctx)
          await list(person(ctx.principal), ctx)
          return null
        },
        remove: (id, ctx) => remove(id, person(ctx.principal), ctx),
        discard: (ctx) => remove(thread, person(ctx.principal), ctx),
        ask: async ({ question: text, model }, ctx) => {
          const by = person(ctx.principal)
          const question = text.trim()
          if (!question || current.value)
            throw invalid("args", "Expected one non-empty Side Chat question at a time")
          const id = uuidv7()
          current.set({ id, question, answer: "" })
          try {
            const { open, source } = await conversationOf(ctx)
            const items =
              point === undefined
                ? (await source.entries({ order: "descending" }, 100, undefined, ctx)).items
                : await upTo(point, ctx)
            const quoted = attach ? snapshot(items) : undefined
            const excerpt = quoted?.text
            // Read at every question, and never kept in the history: it is stale by the next one.
            const now =
              point === undefined
                ? running(await open.durable.snapshot(LiveDoc, source.id, ctx), items)
                : ""
            const user: UserMessage = {
              role: "user",
              content: excerpt
                ? `Conversation snapshot (quoted):\n${JSON.stringify(excerpt)}\n\nSide question: ${question}`
                : question,
              timestamp: Date.now(),
            }
            const request: Request = {
              choice: model,
              messages: [
                ...history,
                now
                  ? {
                      ...user,
                      content: `Tool calls running now in the main conversation (quoted):\n${JSON.stringify(now)}\n\n${user.content}`,
                    }
                  : user,
              ],
              signal: ctx.abortSignal,
              preview: (answer) => current.set({ id, question, answer }),
            }
            requests.set(id, request)
            const task = await source.commit(
              (tx) =>
                tx.createTask(Answer, id, {
                  ownership: { kind: "conversation" },
                  background: true,
                  abandonOnRestart: true,
                }),
              ctx,
            )
            const result = await open.durable.waitForTask(task, ctx)
            ctx.abortSignal?.throwIfAborted()
            const response =
              result.state.outcome.status === "completed" ? request.result : undefined
            if (!response || typeof response === "string") {
              throw invalid("args", "Side Chat request failed", {
                message: messages.message(response ?? "failed"),
              })
            }
            // Kept in memory with its snapshot, for the follow-ups; saved without it.
            history.push(user, response.reply)
            attach = false
            if (quoted) from = point ?? quoted.at
            const turn = { id, question, answer: response.answer, at: user.timestamp, reply: response.reply as unknown as Saved["turns"][number]["reply"] }
            await source.commit(async (tx) => {
              const doc = await tx.doc(Threads, source.id)
              const found = doc.threads.find((item) => item.id === thread && item.person === by)
              const saving: Saved = found ?? { id: thread, person: by, at: turn.at, turns: [] }
              saving.turns.push(turn)
              if (from === undefined) delete saving.from
              else saving.from = from
              if (point !== undefined) saving.point = point
              if (!found) doc.threads.push(saving)
            }, ctx)
            branchable.set(from !== undefined)
            turns.set([...turns.value, { id, question, answer: response.answer }])
            return null
          } finally {
            requests.delete(id)
            current.set(null)
          }
        },
      }
    },
    { admit: admitBySessionAccess(SideChat), untraced: true },
  )
})
