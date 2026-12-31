import assert from "node:assert/strict"
import { test } from "node:test"
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1"
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing"
import { insertText, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page"
import { waitFor } from "@testing-library/dom"
import { SideChat, type Summary, type Turn } from "../src/own.ts"
import { SideChatPane } from "../src/web.tsx"
import sideChatWeb from "../web.tsx"

const target = { session: ids.session("s1"), conversation: ROOT_CONVERSATION }

test("the window: sending and stopping a follow-up leave the main draft alone", async (t) => {
  const questions: string[] = []
  let stopped = false
  const page = await pageStandIns(
    {
      as: { person: ids.person("owner"), name: "Owner", owner: true },
      builtIns: ["commands", "things", "transcript", "mentions", "preferences"],
      facets: [{ name: "session.side-chat", facet: sideChatWeb }],
      serve: [
        {
          session: target.session,
          serve(host) {
            host.serve(
              SideChat,
              ({ session, conversation }, _principal, _admitted, self) => {
                assert.deepEqual({ session, conversation }, target)
                const turns = self.writable<Turn[]>([])
                const current = self.writable<Turn | null>(null)
                const threads = self.writable<Summary[]>([])
                return {
                  turns: () => self.derive([turns], ([value]) => value),
                  current: () => self.derive([current], ([value]) => value),
                  threads: () => self.derive([threads], ([value]) => value),
                  about: () => self.derive([threads], () => null),
                  branchable: () => self.derive([threads], () => false),
                  read: async () => ({ at: 1, live: false, turns: [] }),
                  discard: async () => null,
                  refresh: async () => {
                    threads.set([{ id: "old", question: "Old question", at: 0 }])
                    return null
                  },
                  show: async () => {
                    turns.set([{ id: "o", question: "Old question", answer: "Old answer" }])
                    return null
                  },
                  back: async () => {
                    turns.set([])
                    return null
                  },
                  remove: async () => {
                    threads.set([])
                    return null
                  },
                  ask: async ({ question }, ctx) => {
                    questions.push(question)
                    if (questions.length === 1) {
                      turns.set([{ id: "one", question, answer: "First reply" }])
                    } else {
                      current.set({ id: "two", question, answer: "Partial reply" })
                      await new Promise<void>((resolve) =>
                        ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true }),
                      )
                      stopped = true
                      current.set(null)
                    }
                    return null
                  },
                }
              },
              { admit: () => constant(allow({ granted: ["send"] })) },
            )
          },
        },
      ],
    },
    context,
  )
  t.after(() => page.close(context))
  // A page hold mounts in the app's frame, not here: render what the window holds.
  page.render(
    <>
      <textarea aria-label="Main draft" defaultValue="Stay here" />
      <SideChatPane {...target} />
    </>,
  )
  const { screen, user } = page
  const field = await screen.findByRole("textbox", { name: "Ask a side question…" })
  assert.ok(screen.getByRole("log", { name: "Side Chat" }))
  assert.deepEqual(questions, [])
  await user.click(await screen.findByRole("button", { name: /^Old question/ }))
  await screen.findByText("Old answer")
  await user.click(screen.getByRole("button", { name: "All side chats" }))
  await user.click(await screen.findByRole("button", { name: "Delete: Old question" }))
  await waitFor(() => assert.ok(!screen.queryByText("Old question")))
  await user.click(field)
  insertText(field, "Explain?")
  await user.keyboard("{Enter}")
  await screen.findByText("First reply")
  await user.click(screen.getByRole("button", { name: "Copy answer" }))
  assert.equal(await navigator.clipboard.readText(), "First reply")
  await user.click(field)
  insertText(field, "Why?")
  await user.click(screen.getByRole("button", { name: "Send to Side Chat" }))
  await screen.findByText("Partial reply")
  // Only the finished answer has a copy button, not the one still being written.
  assert.equal(screen.getAllByRole("button", { name: "Copy answer" }).length, 1)
  await user.click(screen.getByRole("button", { name: "Stop Side Chat" }))
  await waitFor(() => assert.equal(stopped, true))
  await screen.findByRole("button", { name: "Send to Side Chat" })
  assert.deepEqual(questions, ["Explain?", "Why?"])
  assert.equal(field.textContent, "Why?")
  assert.ok(!screen.queryByText("Partial reply"))
  assert.ok(screen.getByText("First reply"))
  assert.equal(screen.getByDisplayValue("Stay here").getAttribute("aria-label"), "Main draft")
})
