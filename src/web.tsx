import { imageLinks, Markdown } from "@earendil-works/elanor-markdown/react"
import {
  Composer,
  type ComposerActions,
  type ComposerValue,
  Button,
  IconButton,
  Message,
  Text,
} from "@earendil-works/elanor-react"
import {
  type Context,
  defineFacet,
  type SessionId,
  Translations,
  uuidv7,
  withCancel,
} from "@earendil-works/pi-roam/v1"
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness"
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions"
import {
  type Access,
  ArrowBackIcon,
  CloseIcon,
  ChatBubbleIcon,
  type Command,
  command,
  ErrorLine,
  NotAvailable,
  pageHold,
  SheetFrame,
  slotOf,
  useAction,
  useCommand,
  useHeld,
  useHost,
  useRegistry,
  useMessages,
  usePageSlot,
  useSheet,
} from "@earendil-works/pi-roam/v1/web"
import {
  type ComposerButtonProps,
  composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript"
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers"
import { memo, useEffect, useRef, useState } from "react"
import { type Exported, type Place, Showing, ThreadActions, useMyThreads } from "../contract.web.ts"
import { sideChatPlugin } from "../plugin.ts"
import { messages } from "./messages.ts"
import { QUESTION_LIMIT, SideChat, type Summary, type Turn } from "./own.ts"
import styles from "./side-chat.module.css"

const askCommand: Command = {
  id: sideChatPlugin.id("ask"),
  title: messages.message("command"),
  icon: ChatBubbleIcon,
}

export default defineFacet((host, self) => {
  host.serve(ThreadActions, {
    compose: (table) => [...new Map(table.flatMap(({ value }) => value).map((a) => [a.id, a])).values()],
  })
  command(self, askCommand)
  self.contribute(Translations, messages.translations)
  composerPart(self, { slot: "controls", part: sideChatPlugin.id("button"), component: SideChatButton })
  pageHold(self, SideChatSheet)
})

function SideChatButton({ where: { session, conversation } }: ComposerButtonProps) {
  return session && conversation ? (
    <Launcher session={session} conversation={conversation} />
  ) : null
}

function Launcher(place: Place) {
  const { t } = useMessages(messages)
  const host = useHost()
  const show = () => {
    slotOf(host, Showing).set(place)
  }
  useCommand(askCommand, show)
  return (
    <IconButton aria-label={t("title")} title={t("title")} hierarchy="tertiary" onClick={show}>
      <ChatBubbleIcon />
    </IconButton>
  )
}

// A floating window, not a pane: closing it discards the thread.
function SideChatSheet() {
  const { t } = useMessages(messages)
  const [place, setPlace] = usePageSlot(Showing)
  const { open, isOpen, close } = useSheet()
  useEffect(() => {
    if (place) open("side-chat", { ended: () => setPlace(undefined) })
  }, [open, place, setPlace])
  if (!place || !isOpen("side-chat")) return null
  return (
    <SheetFrame title={t("title")} onClose={close}>
      <SideChatPane
        key={`${place.session}/${place.conversation}/${place.point}/${place.thread}/${place.threads}`}
        {...place}
        close={close}
      />
    </SheetFrame>
  )
}

const READ = ["turns", "current", "threads", "about", "branchable"] as const
const CHOICE = ["model"] as const

export function SideChatPane({
  session,
  conversation,
  point,
  thread,
  threads: only,
  close = () => {},
}: Place & { close?: () => void }) {
  const [pane] = useState(() => uuidv7())
  const hold = useHeld(
    SideChat,
    { session, conversation, pane, point: point ?? 0 },
    READ,
  )
  const { t } = useMessages(messages)
  switch (hold.kind) {
    case "loading":
      return <Text>{t("loading")}</Text>
    case "failed":
      return <ErrorLine text={hold.error} />
    case "unavailable":
      return <NotAvailable />
    case "ready": {
      const send = hold.held.can.send
      return send ? (
        <Thread
          key={`${session}/${conversation}`}
          session={session}
          conversation={conversation}
          open={thread}
          only={only}
          send={send}
          close={close}
          {...hold.held.data}
        />
      ) : (
        <NotAvailable />
      )
    }
  }
}

function Thread({
  session,
  conversation,
  open,
  only,
  send,
  close,
  turns,
  current,
  threads: here,
  about,
  branchable,
}: {
  session: SessionId
  conversation: ConversationKey
  // A saved thread to show at once.
  open?: string
  // The saved threads to list instead of those of this place.
  only?: string[]
  send: Access<typeof SideChat, "send">
  close: () => void
  turns: Turn[]
  current: Turn | null
  threads: Summary[]
  about: string | null
  branchable: boolean
}) {
  const { t } = useMessages(messages)
  const mine = useMyThreads(session)
  const threads = only
    ? mine.filter(({ id }) => only.includes(id)).sort((a, b) => b.at - a.at)
    : here
  const actions = useRegistry(ThreadActions)
  const read = (context: Context): Promise<Exported> => send.read({}, context)
  const discard = async (context: Context) => {
    await send.discard(context)
  }
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const editor = useRef<ComposerActions>(null)
  const stop = useRef<() => void>(undefined)
  const [draft, setDraft] = useState<ComposerValue>([])
  const [error, setError] = useState<string>()
  // `null` until picked: the chat's model with the least thinking.
  const [model, setModel] = useState<ModelChoice | null>(null)
  const chat = useHeld(ConversationChoice, { session, conversation }, CHOICE)
  const offered = useSessionModels(session, "own")
  const chatModel = chat.kind === "ready" ? chat.held.data.model : null
  const shown = model ?? (chatModel && { ...chatModel, thinking: "off" as const })
  const { run, pending } = useAction(send)
  const { overlap } = useAction(send)
  const busy = pending || current !== null
  const text = draft.join("").trim()
  const tooLong = text.length > QUESTION_LIMIT
  const placeholder = t(turns.length || current ? "followUp" : "placeholder")

  useEffect(() => {
    editor.current?.focus()
    void overlap((ctx) => send.refresh(ctx))
    if (open) {
      void overlap((ctx) => send.show(open, ctx)).then((result) => {
        if (result.kind === "failed") setError(result.error)
      })
    }
    return () => stop.current?.()
  }, [send, overlap, open])

  // Opening, leaving and deleting a saved thread.
  const act = async (action: Parameters<typeof overlap>[0]) => {
    setError(undefined)
    const result = await overlap(action)
    if (result.kind === "failed") setError(result.error)
    editor.current?.focus()
  }

  useEffect(() => {
    const list = scroll.current
    if (list && follow.current) list.scrollTop = list.scrollHeight
  }, [turns, current])

  const submit = async (value: ComposerValue) => {
    const question = value.join("").trim()
    if (busy || !question || question.length > QUESTION_LIMIT) return
    const result = await run(async (ctx) => {
      const { context, cancel } = withCancel(ctx)
      stop.current = cancel
      follow.current = true
      setError(undefined)
      setDraft([])
      await send.ask({ question, model }, context)
    })
    if (result.kind === "busy") return
    if (result.kind === "failed") {
      if (stop.current) setError(result.error)
      setDraft((next) => [question + (next.length ? `\n${next.join("")}` : "")])
    }
    stop.current = undefined
  }

  const cancel = () => {
    stop.current?.()
    stop.current = undefined
  }

  return (
    <div className={styles.pane}>
      {turns.length > 0 && !current && (
        <div className={styles.top}>
          <Button hierarchy="tertiary" density="compact" onClick={() => act((ctx) => send.back(ctx))}>
            <ArrowBackIcon /> {t("back")}
          </Button>
          {/* Away from the question box, where they were easy to press by mistake. */}
          {branchable && (
            <div className={styles.actions}>
              {actions?.map(({ id, component: Action }) => (
                <Action
                  key={id}
                  session={session}
                  conversation={conversation}
                  read={read}
                  discard={discard}
                  close={close}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {about && (
        <Text className={styles.about}>
          {t("about")} “{about}”
        </Text>
      )}
      <div
        className={styles.thread}
        ref={scroll}
        role="log"
        aria-label={t("title")}
        onScroll={({ currentTarget: list }) => {
          follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40
        }}
      >
        {turns.length === 0 && !current && threads.length === 0 && (
          <div className={styles.intro}>{t("intro")}</div>
        )}
        {turns.length === 0 && !current && threads.length > 0 && (
          <ul className={styles.list} aria-label={t("previous")}>
            {threads.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={styles.saved}
                  onClick={() => act((ctx) => send.show(item.id, ctx))}
                >
                  <span className={styles.question}>{item.question}</span>
                  <time dateTime={new Date(item.at).toISOString()}>
                    {new Date(item.at).toLocaleString(undefined, {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </time>
                </button>
                <IconButton
                  aria-label={`${t("remove")}: ${item.question}`}
                  title={t("remove")}
                  hierarchy="tertiary"
                  onClick={() => act((ctx) => send.remove(item.id, ctx))}
                >
                  <CloseIcon />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        {turns.map((turn) => (
          <Exchange key={turn.id} turn={turn} />
        ))}
        {current && <Exchange key={current.id} turn={current} writing />}
      </div>
      <ErrorLine text={tooLong ? t("tooLong") : error} />
      <Composer.Root
        actionsRef={editor}
        value={draft}
        onValueChange={setDraft}
        toText={(value) => value.join("")}
        onSubmit={submit}
        submitShortcut="enter"
      >
        <Composer.Panel>
          <Composer.InputGroup>
            <Composer.Prompt aria-label={placeholder} placeholder={placeholder} />
            <Composer.Controls className={styles.controls}>
              {busy ? (
                <Composer.Stop key="stop" aria-label={t("stop")} onClick={cancel} />
              ) : (
                <Composer.Submit key="send" aria-label={t("send")} disabled={!text || tooLong} />
              )}
            </Composer.Controls>
          </Composer.InputGroup>
          <Composer.Footer className={styles.footer}>
            <ModelPicker
              models={offered.kind === "ready" ? offered.rows : undefined}
              value={shown}
              onChange={setModel}
              variant="ghost"
            />
            <span>{t("footer")}</span>
          </Composer.Footer>
        </Composer.Panel>
      </Composer.Root>
    </div>
  )
}

const Exchange = memo(function Exchange({
  turn,
  writing = false,
}: {
  turn: Turn
  writing?: boolean
}) {
  const { t } = useMessages(messages)
  return (
    <>
      <Message.Root align="end" aria-label={t("you")}>
        <Message.Bubble>
          <Message.Text>{turn.question}</Message.Text>
        </Message.Bubble>
      </Message.Root>
      <article className={styles.answer} aria-label={t("title")}>
        {turn.answer ? (
          <Markdown text={turn.answer} components={imageLinks} breaks writing={writing} />
        ) : (
          <Text>{t("waiting")}</Text>
        )}
      </article>
    </>
  )
})
