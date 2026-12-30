# Side Chat

Ask side questions in a floating window over a Pi Roam conversation, while Pi keeps working. Nothing you ask there goes into the main conversation.

![Side Chat window over a conversation, answering what Pi is running and a follow-up question](docs/window.png)

- **Sees running tools:** ask what Pi is doing and how far it got.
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

### Saved side chats

**All side chats** lists, with their first question and time, those started here since your last question to Pi. Select one to continue it, or **×** to delete it.

![List of two saved side chats with their time and a delete button](docs/saved.png)

### Model and thinking

The picker under the question changes the model and thinking level until the window closes.

**Known bug:** for now, only the models the session already uses can answer: its own, or the one of any of its conversations. Picking another model shows an error; pick the chat’s model again.

![Model picker open in the Side Chat window](docs/models.png)

### On a phone

<img src="docs/phone.png" alt="Side Chat filling a phone screen" width="300">

The screenshots use example data and a simulated model (`faux-1`).

## For other plugins

`pi-roam-side-chat/contract.web` lets a plugin open the window at a point of the conversation (`Showing`), at a saved thread, or with a list of chosen saved threads, add actions to the top of a thread (`ThreadActions`, which can read it, discard it and close the window), ask if the person may send (`useCanAsk`) and list the person's saved threads of the session with the entry each started at (`useMyThreads`). Side Chat does not need any other plugin.

## What it sends and stores

Side Chat sends your question and a text snapshot to the model provider. The snapshot uses up to 40,000 characters of user messages and Pi replies from the latest 100 entries. It excludes finished tool calls (those running when you ask are sent, with their output so far), thinking, attachments and expanded mentions. Follow-ups use the same snapshot and completed side answers, not later main messages. A side chat asked about an entry gets only the messages up to that entry, and no running tools. Model usage may incur charges.

Side Chat has no tools and never posts to the main conversation. Answered side chats are saved on the server, visible only to the person who asked, until deleted. A side chat belongs where it was started: at the end of the conversation, or at the entry it was asked about. It is listed there until the next question to Pi, and nowhere later; it is kept. One asked about an entry gets the conversation only up to that entry. Another goes on with the conversation as it is until your next question to Pi (or on another branch); from then on, reopened or followed up, it gets the conversation only up to where it started, and no running tools. A reopened side chat gets a new snapshot, which is never stored. An answer in progress is discarded if the window closes. Open Side Chat from its button or the command palette, not with a slash command in the main composer.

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
