# Side Chat

Ask side questions in a floating window over a Pi Roam conversation, while Pi keeps working. Nothing you ask there goes into the main conversation.

![Side Chat window over a conversation, answering what Pi is running and a follow-up question](docs/window.png)

- **Sees the work:** ask what Pi is doing and why. It reads the reasoning, tool calls and results of the turn you ask about.
- **Copies answers:** the button under a finished answer copies its Markdown text.
- **Stays on its question:** later messages never enter it.
- **Keeps your side chats:** continue or delete them later.
- **Picks its own model and thinking level:** by default, the chat's model with the least thinking.
- **Works on phones:** the window fills the screen.

**Works with Session tree:** with [Session tree](https://github.com/kanker2/pi-roam-session-navigation) installed, add [Tree side chat](https://github.com/kanker2/pi-roam-tree-side-chat) to open a side chat from any entry of the tree, and to turn a side chat into a branch.

## Install

Requires Pi Roam 1.10 or later. Run the command below, or paste the source in **Plugins → Add plugin**. Choose **Apply** if prompted.

```sh
pi-roam plugin install git:github.com/kanker2/pi-roam-side-chat
```

## Use

1. Open a session with a model selected and permission to send messages.
2. Select the chat bubble button in the message box, or press **Ctrl+K** (**Cmd+K** on macOS) and search for **Side Chat**.
3. Type a question and press **Enter** (**Shift+Enter** for a new line). Follow up in the same window.

### What a side chat reads

A side chat belongs to one entry of the conversation: the last question (a person's message) when you first ask, or the entry you open it on. It reads the questions and text answers before that entry's turn, and that turn in full up to the entry. A turn goes from a question to the next one.

| Entry | The side chat reads of its turn |
| --- | --- |
| The last question | Everything so far, also the answer and tool output still being written. The next question closes the turn. |
| An older question | The question only, without its answer. |
| An answer | The turn up to that answer. |
| A finished tool | The turn up to that tool and its result. |
| A running tool | The turn up to that tool: its output so far, then its result. |

### Saved side chats

**All side chats** lists them with their first question and time. Select one to continue it, or **×** to delete it. A side chat you continue reads the same part of the conversation as before, and **About** shows its entry.

![List of two saved side chats with their time and a delete button](docs/saved.png)

### Model and thinking

The picker under the question changes the model and thinking level until the window closes.

**Known bug:** for now, only the models the session already uses can answer: its own, or the one of any of its conversations. Picking another model shows an error; pick the chat’s model again.

![Model picker open in the Side Chat window](docs/models.png)

### On a phone

<img src="docs/phone.png" alt="Side Chat filling a phone screen" width="300">

The screenshots use example data and a simulated model (`faux-1`).

## For other plugins

`pi-roam-side-chat/contract.web` lets a plugin open the window on an entry of the conversation (`Showing`), or at a saved thread, add actions to the top of a thread (`ThreadActions`, which can read it, discard it and close the window), ask if the person may send (`useCanAsk`) and list the person's saved threads of the session with the entry each belongs to (`useMyThreads`). `read` gives that entry (`at`, where to branch from) and whether what the thread reads can still grow (`live`). Side Chat does not need any other plugin.

## What it sends and stores

Side Chat sends your question, your earlier side questions and answers, and a text copy of part of the conversation to the model provider:

- Before the entry's turn: questions and text answers only.
- The entry's turn (see [What a side chat reads](#what-a-side-chat-reads)): also **the model's reasoning, tool calls with their arguments, tool results and running output**, and reports from subagents, other agents and plugins. These can contain file contents, command output and secrets that a tool printed.

It never sends attachments, expanded mentions or anything after the entry's cut.

**Limits:** 40,000 characters, from up to 100 entries of the turn and 100 before it. The turn comes first: its question, then its newest steps; older steps are left out. Up to 10,000 characters stay for the conversation before it, and more if the turn is short. Long reasoning and tool arguments are cut to 4,000 characters, long results and messages to 8,000, keeping their start and end. Running output keeps its last 8,000.

Follow-ups build the copy again, so a turn that goes on is up to date. Model usage may incur charges.

Side Chat has no tools and never posts to the main conversation. Answered side chats are saved on the server, visible only to the person who asked, until deleted: your questions, the answers and the entry, never the copy of the conversation. A side chat is listed in every branch that goes through its entry. An answer in progress is discarded if the window closes. Open Side Chat from its button or the command palette, not with a slash command in the main composer.

Side chats saved by an earlier version are kept. Each belongs to the entry it was opened on, or else to the newest question or answer it had seen.

## Origin

Copy of `packages/side-chat/` from https://github.com/narumiruna/pi-roam-plugins (MIT, see `LICENSE`), with local changes.

Inspired by [@narumitw/pi-btw](https://www.npmjs.com/package/@narumitw/pi-btw).

## Development

```sh
npm ci
npm run build
npm test
npm run check
```
