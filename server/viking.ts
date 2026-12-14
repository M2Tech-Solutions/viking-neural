// Client MCP minimal pour la passerelle OpenViking du bureau (JSON-RPC en POST).
// Aucune dépendance : fetch suffit. Les identifiants viennent de l'environnement
// du serveur de page et ne sont jamais imprimés ni transmis ailleurs.

import type { TreeEntry } from "./graph"

const BASE = (process.env.OPENVIKING_URL ?? "").replace(/\/$/, "")
const KEY = process.env.OPENVIKING_API_KEY ?? ""

let sessionId = ""
let nextId = 1

type JsonRpc = { result?: unknown; error?: { message?: string } }

const headers = (): Record<string, string> => {
  const h: Record<string, string> = {
    authorization: `Bearer ${KEY}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  }
  if (sessionId) h["mcp-session-id"] = sessionId
  return h
}

const parseBody = async (res: Response): Promise<JsonRpc> => {
  const text = await res.text()
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = text.split("\n").filter((l) => l.startsWith("data:")).pop()
    return JSON.parse((data ?? "").slice(5).trim() || "null") as JsonRpc
  }
  return JSON.parse(text || "null") as JsonRpc
}

// Délai d'attente : une passerelle qui accepte la connexion sans répondre ne
// doit pas laisser les requêtes pendre indéfiniment (normalisée gateway_error).
const TIMEOUT_MS = 15000

async function rpc(method: string, params: unknown): Promise<unknown> {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const sid = res.headers.get("mcp-session-id")
  if (sid) sessionId = sid
  if (res.status === 404 && sessionId) {
    sessionId = ""
    throw new Error("session_expired")
  }
  if (!res.ok) throw new Error(`mcp_http_${res.status}`)
  const body = await parseBody(res)
  if (!body || body.error) throw new Error(body?.error?.message ?? "mcp_error")
  return body.result
}

const ensureSession = async (): Promise<void> => {
  if (sessionId) return
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "viking-neural", version: "0.1.0" },
  })
  try {
    await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    // La notification « initialized » est protocolaire ; un échec isolé ne bloque pas.
  }
}

export const vikingConfigured = (): boolean => BASE !== "" && KEY !== ""

const resultText = (result: unknown): string => {
  const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content
  return content?.[0]?.text ?? "[]"
}

/** Arborescence OpenViking (outil MCP « tree »), avec relance une fois si la session a expiré. */
export async function fetchTree(uri: string, levelLimit: number, nodeLimit: number): Promise<TreeEntry[]> {
  if (!vikingConfigured()) throw new Error("openviking_unconfigured")
  const call = async (): Promise<TreeEntry[]> => {
    const result = await rpc("tools/call", {
      name: "tree",
      arguments: { uri, level_limit: levelLimit, node_limit: nodeLimit },
    })
    const arr: unknown = JSON.parse(resultText(result))
    if (!Array.isArray(arr)) throw new Error("tree_payload_inattendu")
    return arr as TreeEntry[]
  }
  try {
    await ensureSession()
    return await call()
  } catch (err) {
    if ((err as Error).message === "session_expired") {
      // rpc() a déjà vidé la session expirée : re-négocier avant de relancer.
      await ensureSession()
      return await call()
    }
    throw err
  }
}

/** Contenu complet d'une mémoire (outil MCP « read »), avec relance une fois. */
export async function readMemory(uri: string, limit = 60000): Promise<string> {
  if (!vikingConfigured()) throw new Error("openviking_unconfigured")
  const call = async (): Promise<string> => {
    const result = await rpc("tools/call", {
      name: "read",
      arguments: { uris: uri, limit },
    })
    return resultText(result).replace(/\u0000/g, "")
  }
  try {
    await ensureSession()
    return await call()
  } catch (err) {
    if ((err as Error).message === "session_expired") {
      await ensureSession()
      return await call()
    }
    throw err
  }
}
