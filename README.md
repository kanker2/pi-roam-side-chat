# Side Chat

Ask side questions in a floating window over the Pi Roam conversation. Pi keeps working meanwhile. Inspired by [@narumitw/pi-btw](https://www.npmjs.com/package/@narumitw/pi-btw).

## Quick start

Requires Pi Roam 1.10 or later. Run the command below, or paste the source in **Plugins → Add plugin**. Choose **Apply** if prompted.

```sh
pi-roam plugin install git:github.com/kanker2/pi-roam-side-chat
```

1. Open a session with a model selected and permission to send messages.
2. Select the chat bubble button in the message box, or press **Ctrl+K** (**Cmd+K** on macOS) and search for **Side Chat**.
3. Type a question in the Side Chat window and press **Enter**. Use **Shift+Enter** for a new line. Follow up in the same window, or use **All side chats** to start a new one or return to an old one.

Side Chat sends your question and a text snapshot to the conversation’s model provider. The snapshot uses up to 40,000 characters of user messages and Pi replies from the latest 100 entries. It excludes finished tool calls (those running when you ask are sent, with their output so far), thinking, attachments and expanded mentions. Follow-ups use the same snapshot and completed side answers, not later main messages. Model usage may incur charges.

By default it uses the model of the chat with the least thinking that model has; the picker under the question changes both until the window closes.

Side Chat has no tools and never posts to the main conversation. Answered side chats are saved on the server per conversation, visible only to the person who asked, until deleted. The window lists them with their first question and time; select one to continue it. A reopened side chat gets a new snapshot, which is never stored. An answer in progress is discarded if the window closes. Open Side Chat from that button or the command palette, not with a slash command in the main composer.

## Origin

Copy of `packages/side-chat/` from https://github.com/narumiruna/pi-roam-plugins (MIT, see `LICENSE`), with local changes.
