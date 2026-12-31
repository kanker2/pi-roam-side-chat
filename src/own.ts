import {
  arr,
  bool,
  evolve,
  int,
  unknown,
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

// A saved thread of the whole session: its first question, the entry it started at and when.
const Mine = obj({ id: str(), question: str(), entry: int(), at: num() })
export type Mine = Static<typeof Mine>

/** The caller's saved threads in every branch of a session, for `contract.web`. */
export const MyThreads = sideChatPlugin.remote("mine", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { threads: arr(Mine) },
  methods: {},
  ticks: { send: { gives: ["threads"] } },
})

const SideChatV5 = sideChatPlugin.remote("thread", {
  version: 5,
  params: { session: SessionId, conversation: ConversationKey, pane: str({ min: 1, max: 64 }), point: int({ min: 0 }) },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  state: { turns: arr(Turn), current: union([Turn, nul()]), threads: arr(Summary),
    // A line about the entry the open thread belongs to, when it was opened on one.
    about: union([str(), nul()]),
    // The open thread knows which entry it is about, so `read` answers.
    branchable: bool(),
  },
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
    // Removes the open thread.
    discard: method(),
    read: method(
      obj({}),
      obj({ at: int(), turns: arr(obj({ question: str(), reply: unknown() })) }),
    ),
  },
  ticks: { send: { gives: ["turns", "current", "threads", "about", "branchable", "read", "ask", "refresh", "show", "back", "remove", "discard"] } },
})
// Version 6: `read` also says whether the thread is live. Plugins built with version 5 are still served.
export const SideChat = evolve(SideChatV5, (e) =>
  e.result("read", obj({ at: int(), live: bool(), turns: arr(obj({ question: str(), reply: unknown() })) })),
)
