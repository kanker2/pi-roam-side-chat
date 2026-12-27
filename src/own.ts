import {
  arr,
  method,
  nul,
  num,
  obj,
  Session,
  SessionId,
  type Static,
  str,
  union,
} from "@earendil-works/pi-roam/v1"
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness"
import { sideChatPlugin } from "../plugin.ts"

export const QUESTION_LIMIT = 16_000
const Turn = obj({ id: str(), question: str(), answer: str() })
export type Turn = Static<typeof Turn>

// A saved thread in the list: its first question and when it was asked.
const Summary = obj({ id: str(), question: str(), at: num() })
export type Summary = Static<typeof Summary>

export const SideChat = sideChatPlugin.remote("thread", {
  version: 3,
  params: { session: SessionId, conversation: ConversationKey, pane: str({ min: 1, max: 64 }) },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { turns: arr(Turn), current: union([Turn, nul()]), threads: arr(Summary) },
  methods: {
    // `model: null`: the chat's model, with the least thinking it has.
    ask: method(
      obj({ question: str({ min: 1, max: QUESTION_LIMIT }), model: union([ModelChoice, nul()]) }),
    ),
    // The list of the caller's saved threads; `show` opens one, `back` leaves it.
    refresh: method(),
    show: method(str()),
    back: method(),
    remove: method(str()),
  },
  ticks: { send: { gives: ["turns", "current", "threads", "ask", "refresh", "show", "back", "remove"] } },
})
