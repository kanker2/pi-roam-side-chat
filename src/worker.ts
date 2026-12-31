import { BACKGROUND_CONTEXT, type Context, defineFacet, forbidden, invalid, until, uuidv7, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1"
import { conversationId } from "@earendil-works/pi-roam/v1/harness"
import {
  admitBySessionAccess,
  type Conversation,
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
import { bindAt, bindLast, type Bound, cut, entryAt, label, quote } from "./context.ts"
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
  // The entry a saved thread belongs to. Older threads asked about an entry hold it in `point`.
  const nodeOf = (item: Saved) => item.point ?? item.origin ?? item.from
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
            const entry = nodeOf(item)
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
      // The entry the open thread belongs to; decided when it opens on one, else at its first question.
      let bound: Bound | undefined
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
      // Whether a conversation's path, forks included, goes through `entry`.
      const through = async (path: Conversation, entry: number, ctx: Context) =>
        !!(await entryAt(path, entry as EntryId, ctx))
      // The conversation that owns `entry`: the one whose path leads to it.
      const ownerOf = async (entry: number, ctx: Context) => {
        const { open, source } = await conversationOf(ctx)
        const owner = await source.commit(async (tx) => {
          const record = await tx.entry(entry as EntryId)
          const found = record && (await tx.conversation(record.conversationId))
          return found && (!found.owner || found.id === source.id) ? found.id : undefined
        }, ctx)
        const conversation = owner && (await open.durable.conversation(owner, ctx))
        if (!conversation) throw invalid("args", "No such point")
        return conversation
      }
      // The path a thread at `entry` reads: that of where it is stored (this one for a new thread) when it goes
      // through the entry, else of the entry's own conversation. The same at every reopening.
      const pathTo = async (entry: number, stored: ConversationId | undefined, ctx: Context) => {
        const { open, source } = await conversationOf(ctx)
        const preferred = stored === undefined ? source : await open.durable.conversation(stored, ctx)
        return preferred && (await through(preferred, entry, ctx)) ? preferred : ownerOf(entry, ctx)
      }
      const bindOpened = async (ctx: Context) =>
        bindAt(await pathTo(opened, undefined, ctx), opened as EntryId, ctx)
      // A thread opened on an entry belongs to it from the start.
      const attach = async (ctx: Context) => {
        if (!opened || bound || history.length) return
        const made = await bindOpened(ctx)
        bound ??= made
      }
      const describe = async (ctx: Context) => {
        const entry = bound && (await entryAt(await pathTo(bound.node, home, ctx), bound.node, ctx))
        about.set((entry && label(entry)) || null)
      }
      const list = async (by: string, ctx: Context) => {
        const { source } = await conversationOf(ctx)
        const here: Summary[] = []
        for (const { home, item } of await saved(by, ctx)) {
          const node = nodeOf(item)
          const listed =
            node === undefined ? home === source.id : node === opened || (await through(source, node, ctx))
          if (listed) here.push({ id: item.id, at: item.at, question: question(item) })
        }
        threads.set(here.sort((a, b) => b.at - a.at))
      }
      const idle = () => {
        if (current.value) throw invalid("args", "Side Chat is answering")
      }
      const start = () => {
        history = []
        thread = uuidv7()
        bound = undefined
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
        if (id === thread) {
          start()
          await attach(ctx)
        }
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
          const match = (await saved(by, ctx)).find(({ item }) => item.id === thread)
          const node = match && nodeOf(match.item)
          if (!match || node === undefined) throw invalid("args", "No answered Side Chat")
          const path = await pathTo(node, match.home, ctx)
          const { end } = await cut(path, { node: node as EntryId, live: match.item.live ?? true }, ctx)
          const turns = match.item.turns.map(({ question, reply }) => ({ question, reply }))
          return { at: node, live: end === undefined, turns }
        },
        refresh: async (ctx) => {
          await attach(ctx)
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
          const node = nodeOf(found) as EntryId | undefined
          bound = node === undefined ? undefined : { node, live: found.live ?? true }
          branchable.set(bound !== undefined)
          await describe(ctx)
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
          await attach(ctx)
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
            let to = bound
            if (!to && !history.length) to = opened ? await bindOpened(ctx) : await bindLast(source, ctx)
            // Rebuilt at every question, and never kept in the history: a turn that is not over grows.
            let quoted = ""
            if (to) {
              const path = await pathTo(to.node, home, ctx)
              // Before the entries, so that nothing of a later turn is ever in it.
              const live = await open.durable.snapshot(LiveDoc, path.id, ctx)
              quoted = await quote(path, to, live, ctx)
            }
            const user: UserMessage = { role: "user", content: question, timestamp: Date.now() }
            const asked: Message[] = [...history, user]
            if (quoted) {
              const first = asked[0] as UserMessage
              asked[0] = { ...first, content: `${quoted}\n\nSide question: ${first.content}` }
            }
            const request: Request = {
              choice: model,
              messages: asked,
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
            history.push(user, response.reply)
            bound = to
            const turn = { id, question, answer: response.answer, at: user.timestamp, reply: response.reply as unknown as Saved["turns"][number]["reply"] }
            await source.commit(async (tx) => {
              const doc = await tx.doc(Threads, home ?? source.id)
              const found = doc.threads.find((item) => item.id === thread && item.person === by)
              const saving: Saved = found ?? { id: thread, person: by, at: turn.at, turns: [] }
              if (bound) {
                saving.origin = bound.node
                saving.live = bound.live
                delete saving.point
                delete saving.from
              }
              saving.turns.push(turn)
              if (!found) doc.threads.push(saving)
            }, ctx)
            changed()
            branchable.set(bound !== undefined)
            turns.set([...turns.value, { id, question, answer: response.answer }])
            return null
          } finally {
            requests.delete(id)
            current.set(null)
          }
        },
      }
    },
    {
      admit: admitBySessionAccess(SideChat),
      untraced: true,
      accepts: { 5: { methods: { read: { result: ({ at, turns }) => ({ at, turns }) } } } },
    },
  )
})
