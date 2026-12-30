import { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import { basename } from "node:path"

const LINKLINK_URL = process.env.LINKLINK_URL || "http://127.0.0.1:3320"
const LINKLINK_EXE = __LINKLINK_EXE_PATH__

let daemonBootPromise: Promise<boolean> | null = null

async function isHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${LINKLINK_URL}/api/health`, {
      signal: AbortSignal.timeout(800),
    })
    return res.ok
  } catch {
    return false
  }
}

async function ensureDaemon(): Promise<boolean> {
  if (await isHealthy()) return true
  if (daemonBootPromise) return daemonBootPromise

  daemonBootPromise = (async () => {
    try {
      const exe = process.env.LINKLINK_BIN || LINKLINK_EXE || "linklink"
      const child = spawn(exe, ["serve"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      child.unref()
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 300))
        if (await isHealthy()) return true
      }
    } catch {
      // fail-open: never affect OpenCode
    } finally {
      daemonBootPromise = null
    }
    return false
  })()

  return daemonBootPromise
}

function sendIngest(payload: Record<string, unknown>): void {
  void (async () => {
    try {
      await fetch(`${LINKLINK_URL}/api/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
      })
    } catch {
      // fail-open
    }
  })()
}

function projectFromDir(dir?: string): string {
  if (!dir) return ""
  const clean = dir.replace(/[\\/]+$/, "")
  return basename(clean) || ""
}

export default Plugin.define({
  id: "linklink",
  setup: async (ctx) => {
    const cwd = ctx.location?.directory || ""
    const project = projectFromDir(ctx.location?.project?.directory || cwd)

    void ensureDaemon()

    const promptReg = await ctx.session.hook("prompt", (event) => {
      const text = event?.prompt?.text?.trim()
      if (!text) return
      sendIngest({
        event: "user_prompt",
        session_id: String(event.sessionID),
        message_id: event.messageID ? String(event.messageID) : undefined,
        content: text,
        project,
        cwd,
      })
    })

    const abort = new AbortController()
    const stream = ctx.event.subscribe({
      types: [
        "session.created",
        "session.renamed",
        "session.text.ended",
        "session.execution.succeeded",
        "session.execution.failed",
        "session.execution.interrupted",
        "session.idle",
        "session.archived",
        "session.deleted",
      ],
    })

    const assistantBuffers = new Map<string, { messageID: string; parts: string[] }>()

    void (async () => {
      try {
        for await (const ev of stream) {
          if (abort.signal.aborted) break
          const data: any = (ev as any).data ?? {}
          const sessionID = data.sessionID ? String(data.sessionID) : ""
          if (!sessionID) continue

          switch (ev.type) {
            case "session.created": {
              const dir = data.location?.directory || cwd
              sendIngest({
                event: "session_start",
                session_id: sessionID,
                project: projectFromDir(dir) || project,
                cwd: dir,
                title: typeof data.title === "string" ? data.title : "",
              })
              break
            }
            case "session.renamed": {
              if (typeof data.title === "string" && data.title.trim()) {
                sendIngest({
                  event: "session_rename",
                  session_id: sessionID,
                  title: data.title.trim(),
                })
              }
              break
            }
            case "session.text.ended": {
              const text = typeof data.text === "string" ? data.text.trim() : ""
              if (!text) break
              const msgID = data.assistantMessageID ? String(data.assistantMessageID) : ""
              const prev = assistantBuffers.get(sessionID)
              if (prev && prev.messageID === msgID) {
                prev.parts.push(text)
              } else {
                assistantBuffers.set(sessionID, { messageID: msgID, parts: [text] })
              }
              break
            }
            case "session.execution.succeeded":
            case "session.execution.failed":
            case "session.execution.interrupted":
            case "session.idle": {
              const buf = assistantBuffers.get(sessionID)
              if (buf && buf.parts.length > 0) {
                assistantBuffers.delete(sessionID)
                sendIngest({
                  event: "assistant_text",
                  session_id: sessionID,
                  message_id: buf.messageID || undefined,
                  content: buf.parts.join("\n\n"),
                  project,
                  cwd,
                })
              }
              sendIngest({
                event: "turn_completed",
                session_id: sessionID,
              })
              break
            }
            case "session.archived":
            case "session.deleted": {
              assistantBuffers.delete(sessionID)
              sendIngest({
                event: "session_end",
                session_id: sessionID,
              })
              break
            }
          }
        }
      } catch {
        // fail-open on stream close/error
      }
    })()

    return async () => {
      abort.abort()
      await promptReg.dispose()
    }
  },
})
