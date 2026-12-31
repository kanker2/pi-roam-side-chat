import assert from "node:assert/strict"
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import {
  BACKGROUND_CONTEXT as context,
  sessionOf,
  until,
  uuidv7,
  withTicks,
} from "@earendil-works/pi-roam/v1"
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server"
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers"
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions"
import {
  callAnswer,
  ids,
  owner,
  ROOT_CONVERSATION,
  TEST_MODEL_PROVIDER,
  testServer,
  within,
} from "@earendil-works/pi-roam/v1/testing"
import type { ConversationView } from "@earendil-works/pi-roam/v1/web"
import { SideChat } from "../src/own.ts"

// The test model provider, changed to answer a side question with what it was asked, and to think before a tool call.
async function echoingProvider() {
  const dir = await mkdtemp(join(tmpdir(), "echo-provider-"))
  await cp(TEST_MODEL_PROVIDER, dir, { recursive: true })
  await symlink(join(import.meta.dirname, "..", "node_modules"), join(dir, "node_modules"))
  let code = await readFile(join(dir, "worker.ts"), "utf8")
  const patch = (from: string, to: string) => {
    assert.ok(code.includes(from), `the test model provider changed: ${from}`)
    code = code.replace(from, to)
  }
  patch(
    "streamSimple: (model, context, options) => {",
    `streamSimple: (model, context, options) => {
			if (JSON.stringify(context).includes("You are Side Chat,")) {
				const asked = context.messages.filter(({ role }) => role === "user");
				faux.setResponses([fauxAssistantMessage(asked.map(({ content }) => String(content)).join("\\n"))]);
				return faux.provider.streamSimple(model, context, options);
			}`,
  )
  patch(
    "return fauxAssistantMessage([fauxToolCall(rest.slice(0, space), args)]",
    `return fauxAssistantMessage([{ type: "thinking", thinking: "MID THOUGHT" }, fauxToolCall(rest.slice(0, space), args)]`,
  )
  await writeFile(join(dir, "worker.ts"), code)
  // A plugin of its own: "pi." names are Pi Roam's.
  for (const file of ["plugin.json", "contract.ts"]) {
    const text = await readFile(join(dir, file), "utf8")
    const renamed = text.replaceAll("pi.test-model-provider", "test.echo-provider")
    await writeFile(join(dir, file), renamed.replace('"title"', '"version": "0.0.0",\n\t"title"'))
  }
  return dir
}

test("the model reads the chat up to the side chat's entry, with that turn in full", {
  timeout: 120_000,
}, async (t) => {
  const echo = await echoingProvider()
  const gate = await mkdtemp(join(tmpdir(), "side-chat-gate-"))
  t.after(() => Promise.all([echo, gate].map((dir) => rm(dir, { recursive: true, force: true }))))
  const server = await testServer({ plugins: [resolve(import.meta.dirname, ".."), echo] }, context)
  t.after(() => server.close(context))
  const by = await owner(server, context)
  const root = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context)
  // The script picks by how many answers the chat has: two per turn with a tool call.
  const open_ = `echo half way; while [ ! -e ${gate}/go ]; do sleep 0.1; done; echo all done`
  const { FauxModelProvider } = await import(join(echo, "contract.ts"))
  const script = ["first answer", callAnswer("bash", { command: open_ }), "second answer", "third answer"]
  const provider = await server.host.root(async (ctx) => {
    const made = await makeThing(
      await ctx.get(Things, {}),
      FauxModelProvider,
      { workspace: root, name: "Echo", input: { script }, by: { kind: "person", person: by.person } },
      ctx,
    )
    return made.thing as ProviderId
  }, context)
  const session = await server.host.root(async (ctx) => {
    const made = await makeWorkspace(
      await ctx.get(Things, {}),
      SessionWorkspace,
      {
        workspace: root,
        name: "Side Chat nodes",
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
        by: { kind: "person", person: by.person },
      },
      ctx,
    )
    return sessionOf(made.workspace)
  }, context)
  const client = await server.client(by, context)

  await client.root(async (ctx) => {
    const feed = withTicks(
      await ctx.get(AgentConversation, { session, conversation: ROOT_CONVERSATION }),
      "send",
      "read",
    )
    assert.ok(feed)
    const say = (text: string) => feed.submit({ parts: [text], requestId: uuidv7(), whenBusy: "steer" }, ctx)
    const entries = async () =>
      (await feed.entries({ limit: 100 }, ctx)).items as { id: number; kind: string; model?: { role: string }[] }[]
    const answered = (text: string) =>
      until(
        feed.view,
        (view) =>
          (view as ConversationView | null)?.entries.some(
            (entry) => entry.kind === "pi.assistant" && JSON.stringify(entry.model).includes(text),
          ) ?? false,
        within(text, ctx),
      )
    const open = async (pane: string, point = 0) => {
      const chat = withTicks(
        await ctx.get(SideChat, { session, conversation: ROOT_CONVERSATION, pane, point }),
        "send",
      )
      assert.ok(chat)
      await chat.refresh(ctx)
      return chat
    }
    // What the model got, as the echo answered it.
    const ask = async (chat: Awaited<ReturnType<typeof open>>, question: string) => {
      await chat.ask({ question, model: null }, ctx)
      return chat.turns.value.at(-1)!.answer.replaceAll("\\", "")
    }

    await say("first question")
    await answered("first answer")
    await say("second question")
    await until(
      feed.view,
      (view) => JSON.stringify((view as ConversationView | null)?.docs ?? {}).includes("half way"),
      within("running tool", ctx),
    )
    const running = (await entries()).find((e) => JSON.stringify(e).includes("toolCall"))!.id

    const button = await open("button")
    const during = await ask(button, "what now?")
    assert.match(during, /Conversation snapshot.*first question.*first answer/s)
    assert.match(during, /turn this side chat is about.*second question.*reasoning: MID THOUGHT.*tool call: bash/s)
    assert.match(during, /tool running: bash.*output so far:.{0,3}half way/s)
    const { at, live } = await button.read({}, ctx)
    assert.equal(live, true)
    // On the running tool itself: the same partial output.
    const onTool = await open("tool", running)
    assert.match(await ask(onTool, "the tool?"), /tool running: bash.*half way/s)

    await writeFile(join(gate, "go"), "")
    await answered("second answer")
    const later = await ask(button, "and now?")
    assert.match(later, /tool result: bash.{0,3}half way.{0,3}all done.*assistant: second answer/s)
    assert.doesNotMatch(later, /tool running/)

    // The next question closes the turn: nothing of it ever enters.
    await say("third question")
    await answered("third answer")
    const frozen = await ask(button, "still?")
    assert.match(frozen, /second answer/)
    assert.doesNotMatch(frozen, /third/)
    assert.deepEqual(await button.read({}, ctx).then((read) => [read.at, read.live]), [at, false])
    // A running tool stays cut at its result.
    const cutTool = await ask(onTool, "after?")
    assert.match(cutTool, /tool result: bash.*all done/s)
    assert.doesNotMatch(cutTool, /second answer|third/)

    // Reopened: the same cut, with the side chat's own questions kept.
    const again = await open("again")
    const thread = again.threads.value.find(({ question }) => question === "what now?")!
    await again.show(thread.id, ctx)
    assert.equal(again.about.value, "second question")
    const reopened = await ask(again, "reopened?")
    assert.match(reopened, /second answer.*what now\?.*still\?.*reopened\?/s)
    assert.doesNotMatch(reopened, /third/)

    // Opened on an older question: up to the question, without its answer.
    const old = await ask(await open("old", at), "about the question")
    assert.match(old, /first answer.*second question/s)
    assert.doesNotMatch(old, /MID THOUGHT|second answer|third/)

    const all = await entries()
    const find = (text: string, role: string) =>
      all.find((e) => e.model?.[0]?.role === role && JSON.stringify(e.model).includes(text))!.id
    // On an answer: its turn up to it.
    const onAnswer = await ask(await open("answer", find("second answer", "assistant")), "about the answer")
    assert.match(onAnswer, /second question.*MID THOUGHT.*second answer/s)
    assert.doesNotMatch(onAnswer, /third/)
    // On the last question: it follows the turn.
    const last = await ask(await open("last", find("third question", "user")), "about the last")
    assert.match(last, /second answer.*third question.*third answer/s)
  }, context)
})
