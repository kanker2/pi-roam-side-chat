import { BACKGROUND_CONTEXT, type Context, defineFacet, forbidden, invalid, until, uuidv7, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1"
import { conversationId } from "@earendil-works/pi-roam/v1/harness"
import {
  admitBySessionAccess,
  type ConversationId,
  type Harness,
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
import { type Mine, MyThreads, SideChat, type Summary, type Turn } from "./own.ts"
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

  // Every write of saved threads goes through this facet: the live lists reload after each one.
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach((listener) => listener())

  // A person's threads in every conversation of the session, each with the conversation that stores it.
  const stored = async (durable: Harness, by: string, ctx: Context) => {
    const homes = await durable.commit(async (tx) => {
      const found: ConversationId[] = []
      let cursor: Parameters<typeof tx.scanConversations>[2]
      do {
        const page = await tx.scanConversations({}, 128, cursor)
        found.push(...page.items.map((item) => item.id))
        cursor = page.next
      } while (cursor)
      return found
    }, ctx)
    const all: { home: ConversationId; item: Saved }[] = []
    for (const home of homes) {
      const doc = await durable.snapshot(Threads, home, ctx)
      for (const item of doc?.threads ?? []) if (item.person === by) all.push({ home, item })
    }
    return all
  }
  const originOf = (item: Saved) => item.origin ?? item.point ?? item.from
  const question = (item: Saved) => item.turns[0]!.question.slice(0, 120)

  host.serve(
    MyThreads,
    (_params, principal, _admitted, object) => {
      const harness = object.registry(SessionHarness)
      const threads = object.writable<Mine[]>([])
      const load = async (ctx: Context) => {
        if (principal.kind !== "person") return
        const open = await until(harness, (value) => value !== undefined, ctx)
        if (!open || open.closing) return
        await open.ready(ctx)
        threads.set(
          (await stored(open.durable, principal.person, ctx)).flatMap(({ item }) => {
            const entry = originOf(item)
            return entry === undefined
              ? []
              : [{ id: item.id, question: question(item), entry, at: item.turns[0]!.at }]
          }),
        )
      }
      let queue = Promise.resolve()
      object.open(
        async (ctx) => {
          const reload = () => {
            queue = queue.then(() => load(BACKGROUND_CONTEXT)).catch(() => {})
          }
          listeners.add(reload)
          await load(ctx)
          return reload
        },
        (reload) => void listeners.delete(reload),
      )
      return { threads: () => object.derive([threads], ([value]) => value) }
    },
    { admit: admitBySessionAccess(MyThreads), untraced: true },
  )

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
      // The entry the question is about, if it was asked from one, and where its context ends (undefined: the
      // conversation as it is, unless the thread started off this path). `from` is the entry it saw last.
      let asked = opened || undefined
      let limit: number | undefined
      let from: number | undefined
      // Where the open thread is stored, when it was saved in another conversation.
      let home: ConversationId | undefined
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
      const saved = async (by: string, ctx: Context) =>
        stored((await conversationOf(ctx)).open.durable, by, ctx)
      // Whether this conversation's path, forks included, goes through `entry`.
      const onPath = async (entry: number, ctx: Context) => {
        const { source } = await conversationOf(ctx)
        const id = entry as EntryId
        return (await source.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, ctx)).items.length > 0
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
        const newest = asked === undefined ? undefined : snapshot(await upTo(asked, ctx)).newest
        about.set(newest?.replace(/^\w+: /, "").replace(/\s+/g, " ").slice(0, 80) ?? null)
      }
      const list = async (by: string, ctx: Context) => {
        const { source } = await conversationOf(ctx)
        const here: Summary[] = []
        for (const { home, item } of await saved(by, ctx)) {
          const origin = originOf(item)
          if (origin === undefined ? home === source.id : await onPath(origin, ctx))
            here.push({ id: item.id, at: item.at, question: question(item) })
        }
        threads.set(here.sort((a, b) => b.at - a.at))
      }
      const idle = () => {
        if (current.value) throw invalid("args", "Side Chat is answering")
      }
      const start = () => {
        history = []
        thread = uuidv7()
        attach = true
        asked = opened || undefined
        limit = undefined
        from = undefined
        home = undefined
        branchable.set(false)
        turns.set([])
      }

      const remove = async (id: string, by: string, ctx: Context) => {
        idle()
        const { source } = await conversationOf(ctx)
        const found = (await saved(by, ctx)).find(({ item }) => item.id === id)
        if (found) {
          await source.commit(async (tx) => {
            const doc = await tx.doc(Threads, found.home)
            const index = doc.threads.findIndex((item) => item.id === id && item.person === by)
            if (index >= 0) doc.threads.splice(index, 1)
          }, ctx)
          changed()
        }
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
          const found = (await saved(by, ctx)).find(({ item }) => item.id === thread)?.item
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
          const match = (await saved(person(ctx.principal), ctx)).find(({ item }) => item.id === id)
          if (!match) throw invalid("args", "No such Side Chat")
          const found = match.item
          thread = found.id
          home = match.home
          // On this path it goes on with the conversation as it is; elsewhere it stays where it started.
          const origin = originOf(found)
          limit = origin === undefined || (await onPath(origin, ctx)) ? undefined : origin
          asked = found.point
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
              limit === undefined
                ? (await source.entries({ order: "descending" }, 100, undefined, ctx)).items
                : await upTo(limit, ctx)
            // The entry asked about is quoted apart: it may be on another branch, so not in the snapshot.
            const target =
              attach && asked !== undefined
                ? snapshot(await upTo(asked, ctx)).newest?.slice(0, 4_000)
                : undefined
            const quoted = attach ? snapshot(items) : undefined
            const excerpt = quoted?.text
            // Read at every question, and never kept in the history: it is stale by the next one.
            const now =
              limit === undefined
                ? running(await open.durable.snapshot(LiveDoc, source.id, ctx), items)
                : ""
            const user: UserMessage = {
              role: "user",
              content: [
                excerpt && `Conversation snapshot (quoted):\n${JSON.stringify(excerpt)}`,
                target && `The side question is about this earlier entry (quoted):\n${JSON.stringify(target)}`,
                excerpt || target ? `Side question: ${question}` : question,
              ]
                .filter(Boolean)
                .join("\n\n"),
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
            if (quoted) from = limit ?? quoted.at
            const turn = { id, question, answer: response.answer, at: user.timestamp, reply: response.reply as unknown as Saved["turns"][number]["reply"] }
            await source.commit(async (tx) => {
              const doc = await tx.doc(Threads, home ?? source.id)
              const found = doc.threads.find((item) => item.id === thread && item.person === by)
              const saving: Saved = found ?? { id: thread, person: by, at: turn.at, turns: [] }
              const origin = originOf(saving) ?? from
              if (origin !== undefined) saving.origin = origin
              saving.turns.push(turn)
              if (from === undefined) delete saving.from
              else saving.from = from
              if (asked !== undefined) saving.point = asked
              if (!found) doc.threads.push(saving)
            }, ctx)
            changed()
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
