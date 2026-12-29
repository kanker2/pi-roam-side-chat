# TODO

- Refactor Side Chat so that it can be an add-on of `pi-roam-session-navigation`.
- Bug: a model that the session does not already use cannot answer (`noModel`), also with the same provider.
  - Cause: Pi Roam, `plugins/providers/models-in-use.ts`: the worker only defines the models that the session settings name. `TypedModels` gives only image and classifier models.
  - Options: ask Pi Roam for a public way to get a chat model for one call; make Side Chat own a conversation that names the chosen model (it can show in the session tree); or offer only the thinking level.
- Bug: a change between phone and desktop width mounts the window again, and it shows the list, not the open thread. Cause not confirmed.
