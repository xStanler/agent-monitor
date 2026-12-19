// Agent Monitor plugin for OpenCode 1. Added by "Connect" in Agent Monitor, removed by "Disconnect".
// Tells the Agent Monitor app on this computer what OpenCode is doing, shows its permission prompts and
// questions there, and passes your answer back. The prompt stays open in OpenCode too: first answer wins.
// It never answers by itself.
import { readFile } from "node:fs/promises"

const SERVER_FILE = "__SERVER_FILE__"

async function post(url, body, signal) {
  try {
    const server = JSON.parse(await readFile(SERVER_FILE, "utf8"))
    const res = await fetch(`http://127.0.0.1:${server.port}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-agent-dock-token": server.token },
      body: JSON.stringify({ agent: "opencode", at: Date.now(), pid: process.pid, ...body }),
      signal: signal || AbortSignal.timeout(2500),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null // the app is not running
  }
}

// "a, b, own words" back to the list OpenCode expects
function toList(question, text) {
  if (!question.multiple) return [text]
  const picked = []
  let rest = text
  for (const { label } of question.options || []) {
    if (rest === label || rest.startsWith(label + ", ")) { picked.push(label); rest = rest.slice(label.length + 2) }
  }
  return rest ? [...picked, rest] : picked
}

export const AgentMonitor = async ({ client, directory }) => {
  const children = new Map() // subagent session -> its parent
  const waiting = new Map() // request id -> AbortController
  const texts = new Map() // session -> last text written
  const roles = new Map() // message -> "user" | "assistant"
  const models = new Map() // session -> model
  let queue = Promise.resolve()
  const send = (event, sessionID, payload = {}) => {
    const parent = children.get(sessionID)
    queue = queue.then(() => post("/event", { event, payload: { sessionID: parent || sessionID, child: parent ? sessionID : undefined, cwd: directory, ...payload } }))
  }
  const reply = (url, requestID, body) => client._client.post({ url, path: { requestID }, body, headers: { "content-type": "application/json" } })

  async function ask(sessionID, requestID, body, answer) {
    const stop = new AbortController()
    waiting.set(requestID, stop)
    const r = await post("/permission", { event: "ask", open: true, cwd: directory, session_id: children.get(sessionID) || sessionID, ...body }, stop.signal)
    if (!waiting.delete(requestID) || !r) return // answered in OpenCode, or the app was closed
    await answer(r).catch(() => {})
  }

  return {
    event: async ({ event }) => {
      const p = event.properties || {}
      const info = p.info || {}
      switch (event.type) {
        case "session.created":
        case "session.updated":
          if (info.parentID) {
            const isNew = !children.has(info.id)
            children.set(info.id, info.parentID)
            if (isNew && event.type === "session.created") send("sub-start", info.id, { description: info.title })
          } else if (event.type === "session.created") send("start", info.id)
          break
        case "session.deleted":
          send("end", info.id)
          break
        case "session.status":
          if (p.status?.type !== "idle") send("working", p.sessionID)
          break
        case "session.idle":
          send("idle", p.sessionID, { text: (texts.get(p.sessionID) || "").slice(-4000) })
          break
        case "message.updated":
          roles.set(info.id, info.role)
          if (info.role === "assistant" && info.modelID && models.get(info.sessionID) !== info.modelID) { models.set(info.sessionID, info.modelID); send("model", info.sessionID, { model: info.modelID }) }
          break
        case "message.part.updated": {
          const part = p.part || {}
          if (part.type === "text" && part.text) {
            if (roles.get(part.messageID) === "user") { if (!part.synthetic) send("prompt", part.sessionID, { prompt: part.text.slice(0, 4000) }) }
            else texts.set(part.sessionID, part.text)
          } else if (part.type === "tool" && ["running", "completed", "error"].includes(part.state?.status)) {
            send(part.state.status === "running" ? "tool" : "tool-done", part.sessionID,
              { id: part.callID, tool: part.tool, input: part.state.input, error: part.state.status === "error" })
          }
          break
        }
        case "permission.asked":
          ask(p.sessionID, p.id, {
            tool_name: p.permission === "bash" ? "Bash" : p.permission,
            tool_input: p.permission === "bash" ? { command: p.metadata?.command || (p.patterns || []).join("\n") } : { for: (p.patterns || []).join("\n"), ...p.metadata },
          }, async (r) => {
            if (r.decision === "allow") await reply("/permission/{requestID}/reply", p.id, { reply: "once" })
            else if (r.decision === "deny") await reply("/permission/{requestID}/reply", p.id, { reply: "reject" })
          })
          break
        case "question.asked":
          ask(p.sessionID, p.id, {
            tool_name: "AskUserQuestion",
            tool_input: { questions: p.questions.map((q) => ({ question: q.question, header: q.header, options: q.options, multiSelect: !!q.multiple })) },
          }, async (r) => {
            const answers = r.updatedInput?.answers
            if (r.decision === "allow" && answers) await reply("/question/{requestID}/reply", p.id, { answers: p.questions.map((q) => toList(q, answers[q.question])) })
          })
          break
        case "permission.replied":
        case "question.replied":
        case "question.rejected": {
          const stop = waiting.get(p.requestID)
          if (stop) { waiting.delete(p.requestID); stop.abort() }
          break
        }
      }
    },
  }
}
