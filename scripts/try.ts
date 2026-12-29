// Steps for a plugin try-out tool: a side question, its thread and the list of saved side chats, with screenshots.
// The bridge to Session tree, when it is there, adds "Create branch" to the thread.
export default async ({ b, step, shot, press }: any) => {
  const sheet = "[data-sheet-frame]"
  const field = '[aria-label="Ask a side question…"]'
  const button = (text: string) =>
    `[...document.querySelectorAll('${sheet} button')].some((each) => each.innerText.includes("${text}"))`
  await step("ask a side question", async () => {
    await press("Side Chat")
    await b.wait(`document.querySelector('${field}')`)
    await b.settled(sheet)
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
}
