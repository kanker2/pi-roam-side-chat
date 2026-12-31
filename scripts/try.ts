// Steps for a plugin try-out tool: a side question, its thread, the list of saved side chats, one of them opened again,
// and a side chat from an entry when Session tree is there (with its bridge, which the last step needs), with screenshots.
export default async ({ b, step, shot, press }: any) => {
  const sheet = "[data-sheet-frame]"
  const field = '[aria-label="Ask a side question…"]'
  const followUp = '[aria-label="Ask a follow-up…"]'
  const button = (text: string) =>
    `[...document.querySelectorAll('${sheet} button')].some((each) => each.innerText.includes("${text}"))`
  await step("ask a side question", async () => {
    await press("Side Chat")
    await b.wait(`document.querySelector('${field}')`)
    await b.settled(sheet)
    await shot("intro")
    await b.type(field, "What did we just say?")
    await b.enter()
    await b.wait(button("All side chats"))
    await b.settled(sheet)
    await shot("thread")
  })
  await step("view all side chats", async () => {
    await press("All side chats")
    await b.wait(`document.querySelector('[aria-label="Previous side chats"]')`)
    await shot("list")
  })
  await step("continue a saved side chat", async () => {
    await b.evaluate(`document.querySelector('[aria-label="Previous side chats"] button').click()`)
    await b.wait(`document.querySelector('${followUp}') && document.querySelector('${sheet}').innerText.includes("About")`)
    await b.settled(sheet)
    await shot("reopened")
    await press("Close")
    await b.wait(`!document.querySelector('${sheet}')`)
  })
  if (!(await b.evaluate(`!!document.querySelector('[aria-label="Session tree"]')`))) return
  await step("open a side chat from an entry (needs session.tree-side-chat)", async () => {
    const entry = `[...document.querySelectorAll("[data-point]")].find((each) => each.innerText.includes("Day 1"))`
    await press("Session tree")
    await b.wait(entry)
    await b.settled(sheet)
    await b.evaluate(`(${entry}).click()`)
    await b.wait(`[...document.querySelectorAll("[role=menuitem]")].some((each) => each.innerText.includes("Side chat here"))`)
    await press("Side chat here")
    await b.wait(`document.querySelector('${field}') && document.querySelector('${sheet}').innerText.includes("About")`)
    await b.settled(sheet)
    await shot("from-entry")
  })
}
