import assert from "node:assert/strict"
import { resolve } from "node:path"
import { test } from "node:test"
import {
  BACKGROUND_CONTEXT as context,
  sessionOf,
  until,
  uuidv7,
  withTicks,
} from "@earendil-works/pi-roam/v1"
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server"
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions"
import {
  callAnswer,
  ids,
  owner,
  person,
  ROOT_CONVERSATION,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
  within,
} from "@earendil-works/pi-roam/v1/testing"
import type { ConversationView } from "@earendil-works/pi-roam/v1/web"
import { MyThreads, SideChat } from "../src/own.ts"

test("Side Chat uses the session model, keeps follow-ups per pane and leaves the transcript untouched", {
  timeout: 60000,
}, async (t) => {
  const server = await testServer(
    { plugins: [resolve(import.meta.dirname, ".."), TEST_MODEL_PROVIDER] },
    context,
  )
  t.after(() => server.close(context))
  const by = await owner(server, context)
  const root = await server.host.root(
    async (ctx) => (await ctx.get(Things, {})).pi({}, ctx),
    context,
  )
  const provider = await testModelProvider(
    server,
    {
      workspace: root,
      by,
      script: ["First reply", "Follow-up reply", "Later reply", "Earlier reply", "Second main reply", "Again"],
    },
    context,
  )
  const session = await server.host.root(async (ctx) => {
    const made = await makeWorkspace(
      await ctx.get(Things, {}),
      SessionWorkspace,
      {
        workspace: root,
        name: "Side Chat test",
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
        by: { kind: "person", person: by.person },
      },
      ctx,
    )
    return sessionOf(made.workspace)
  }, context)
  const target = { session, conversation: ROOT_CONVERSATION }
  const viewer = await person(server, { name: "Reader", in: [session], role: "viewer" }, context)
  const readOnly = await server.client(viewer, context)
  await readOnly.root(async (ctx) => {
    const ref = await ctx.get(SideChat, { ...target, pane: "one", point: 0 })
    assert.equal(withTicks(ref, "send"), undefined)
  }, context)
  const client = await server.client(by, context)
  await client.root(async (ctx) => {
    const feed = withTicks(await ctx.get(AgentConversation, target), "send", "read")
    assert.ok(feed)
    await feed.submit({ parts: ["Main task"], requestId: uuidv7(), whenBusy: "steer" }, ctx)
    await until(
      feed.view,
      (view) =>
        (view as ConversationView | null)?.entries.some((entry) => entry.kind === "pi.assistant") ??
        false,
      within("main reply", ctx),
    )
    const before = await feed.entries({ limit: 100 }, ctx)
    const side = withTicks(await ctx.get(SideChat, { ...target, pane: "one", point: 0 }), "send")
    assert.ok(side)
    await side.ask({ question: "Why?", model: null }, ctx)
    await side.ask({ question: "Tell me more", model: null }, ctx)
    assert.deepEqual(
      side.turns.value.map(({ question, answer }) => [question, answer]),
      [
        ["Why?", "First reply"],
        ["Tell me more", "Follow-up reply"],
      ],
    )
    assert.equal(side.current.value, null)
    const fresh = withTicks(await ctx.get(SideChat, { ...target, pane: "two", point: 0 }), "send")
    assert.ok(fresh)
    assert.deepEqual(fresh.turns.value, [])
    // The answered thread is saved: another window lists it, continues it and deletes it.
    await fresh.refresh(ctx)
    assert.deepEqual(
      fresh.threads.value.map(({ question }) => question),
      ["Why?"],
    )
    const [thread] = fresh.threads.value
    await fresh.show(thread!.id, ctx)
    await fresh.ask({ question: "And later?", model: null }, ctx)
    assert.deepEqual(
      fresh.turns.value.map(({ answer }) => answer),
      ["First reply", "Follow-up reply", "Later reply"],
    )
    // The thread knows the entry it is about and gives its text turns, nothing of the snapshot.
    const exported = await fresh.read({}, ctx)
    const newest = (before.items as { id: number }[]).map((entry) => entry.id).sort((a, b) => b - a)[0]
    assert.equal(exported.at, newest)
    assert.deepEqual(
      exported.turns.map(({ question }) => question),
      ["Why?", "Tell me more", "And later?"],
    )
    assert.doesNotMatch(JSON.stringify(exported), /Main task/)
    // Asked about an earlier entry, it belongs to that entry and sees nothing after it.
    const first = (before.items as { id: number }[]).map((entry) => entry.id).sort((a, b) => a - b)[0]!
    const earlier = withTicks(await ctx.get(SideChat, { ...target, pane: "three", point: first }), "send")
    assert.ok(earlier)
    await earlier.refresh(ctx)
    assert.equal(earlier.about.value, "Main task")
    await earlier.ask({ question: "Before that?", model: null }, ctx)
    assert.equal((await earlier.read({}, ctx)).at, first)
    await earlier.back(ctx)
    assert.deepEqual(
      earlier.threads.value.map(({ question }) => question),
      ["Before that?"],
    )
    // At the end of the conversation too: it is of the current turn.
    await fresh.back(ctx)
    assert.deepEqual(
      fresh.threads.value.map(({ question }) => question),
      ["Before that?", "Why?"],
    )
    await earlier.show(earlier.threads.value[0]!.id, ctx)
    await earlier.discard(ctx)
    assert.deepEqual(earlier.turns.value, [])
    assert.equal(earlier.branchable.value, false)
    await earlier.refresh(ctx)
    assert.equal(earlier.threads.value.length, 0)
    await fresh.show(thread!.id, ctx)
    assert.deepEqual(await feed.entries({ limit: 100 }, ctx), before)
    // The whole session's list, live, with the entry each thread started at; nobody else's.
    const mine = withTicks(await ctx.get(MyThreads, { session }), "send")
    assert.ok(mine)
    assert.deepEqual(
      mine.threads.value.map(({ id, entry }) => [id, entry]),
      [[thread!.id, newest]],
    )
    const other = await person(server, { name: "Writer", in: [session], role: "editor" }, context)
    const theirs = await server.client(other, context)
    await theirs.root(async (inner) => {
      const list = withTicks(await inner.get(MyThreads, { session }), "send")
      assert.ok(list)
      assert.deepEqual(list.threads.value, [])
    }, context)
    await fresh.back(ctx)
    assert.deepEqual(fresh.turns.value, [])
    assert.equal(fresh.threads.value.length, 1)
    // After the next question it is no longer listed, except from the entry it started at; it is kept.
    await feed.submit({ parts: ["Next task"], requestId: uuidv7(), whenBusy: "steer" }, ctx)
    await until(
      feed.view,
      (view) =>
        (view as ConversationView | null)?.entries.filter((entry) => entry.kind === "pi.assistant")
          .length === 2,
      within("second main reply", ctx),
    )
    await fresh.refresh(ctx)
    assert.equal(fresh.threads.value.length, 0)
    assert.equal(mine.threads.value.length, 1)
    const there = withTicks(await ctx.get(SideChat, { ...target, pane: "four", point: newest! }), "send")
    assert.ok(there)
    await there.refresh(ctx)
    assert.equal(there.threads.value.length, 1)
    // Followed up in a window opened before that question, or reopened, it sees up to where it started.
    await fresh.show(thread!.id, ctx)
    await fresh.ask({ question: "Still?", model: null }, ctx)
    assert.equal((await fresh.read({}, ctx)).at, newest)
    await fresh.back(ctx)
    await fresh.remove(thread!.id, ctx)
    assert.equal(fresh.threads.value.length, 0)
    await until(mine.threads, (list) => list.length === 0, within("list reload", ctx))
  }, context)
})
