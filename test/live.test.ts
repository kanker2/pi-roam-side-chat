import assert from "node:assert/strict"
import { test } from "node:test"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker"
import { running } from "../src/live.ts"

test("only calls in progress, with arguments and output", () => {
  const call = fauxToolCall("bash", { command: "make" }, { id: "a" })
  const entries = [{ kind: "pi.assistant", model: [fauxAssistantMessage([call])] }] as never
  const live = {
    tools: [
      { callId: "a", name: "bash", status: "running", output: "step 1" },
      { callId: "b", name: "read", status: "done", output: "old" },
    ],
  } as never
  assert.deepEqual(running(live, entries), ['tool running: bash\narguments: {"command":"make"}\noutput so far:\nstep 1'])
  assert.deepEqual(running(undefined, entries), [])
})
