// Page server entry (Bun runs .ts natively, no build step).
// Env: OPEN_BOT_PAGE_PORT, OPEN_BOT_PAGE_TOKEN, OPEN_BOT_PLUGIN_ID, and
// OPEN_BOT_PAGE_UI on frozen installs (the control plane bundles index.html
// into one self-contained file at install). Reviewed local installs import
// index.html from a snapshot. Only development previews hot-reload edits.

import { mkdir } from "node:fs/promises"
import { buildGraph, type Graph, type TreeEntry } from "./graph"
import { options } from "./settings"
import { fetchTree, readMemory, vikingConfigured } from "./viking"

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 4740)

// API auth for anything beyond /healthz. The dashboard proxy and public
// /hooks inject the page token. Plugin previews inject fresh local tokens.
const expectedToken = process.env.OPEN_BOT_PAGE_TOKEN ?? ""
const authorized = (req: Request) =>
  expectedToken !== "" && expectedToken !== "dev-preview" &&
  req.headers.get("x-open-bot-page-token") === expectedToken

// HOME-based paths; réglages et cache vivent hors du checkout.
const HOME = process.env.HOME ?? "/home/agent"
const DATA_DIR = `${HOME}/.open-bot/pages-data/viking-neural`
const CACHE_FILE = `${DATA_DIR}/graph.json`
const TTL_MS = 10 * 60_000

// La passerelle ne recurse pas sous la racine « viking:// » (les zones de
// premier niveau sont des magasins séparés) : on liste la racine, puis un
// appel par zone avec la profondeur restante. Une zone qui échoue ne prive
// pas les autres — sa branche reste au niveau du dossier racine.
const buildLive = async (): Promise<Graph> => {
  const { depth, maxNodes } = await options()
  const roots = await fetchTree("viking://", 1, 100)
  const per = Math.max(1, depth - 1)
  const branches = await Promise.all([
    Promise.resolve(roots),
    ...roots
      .map((r) => r.uri)
      .filter((u): u is string => typeof u === "string" && u.trim() !== "")
      .map((uri) => fetchTree(uri, per, maxNodes * 3).catch(() => [] as TreeEntry[])),
  ])
  return buildGraph(branches.flat(), { maxNodes })
}

const serveGraph = async (refresh: boolean): Promise<Response> => {
  if (!vikingConfigured()) {
    // 200 : l'état « non configuré » est une réponse applicative, pas un
    // échec transport — la page affiche son message dédié.
    return Response.json({ ok: false, error: "openviking_unconfigured" })
  }
  const cache = Bun.file(CACHE_FILE)
  if (!refresh && (await cache.exists()) && Date.now() - cache.lastModified < TTL_MS) {
    return new Response(await cache.text(), { headers: { "content-type": "application/json" } })
  }
  try {
    const graph = await buildLive()
    const payload = JSON.stringify({ ok: true, stale: false, graph })
    try {
      await mkdir(DATA_DIR, { recursive: true })
      await Bun.write(CACHE_FILE, payload)
    } catch {
      // Cache non bloquant : la réponse part même si l'écriture échoue.
    }
    return new Response(payload, { headers: { "content-type": "application/json" } })
  } catch {
    // La dernière carte valide reste servie (marquée « stale ») tant qu'un
    // cache existe : la page montre l'avis plutôt qu'un écran d'erreur.
    if (await cache.exists()) {
      try {
        const stale = JSON.parse(await cache.text()) as Record<string, unknown>
        stale.stale = true
        return Response.json(stale)
      } catch {
        // Cache illisible : on tombe sur l'erreur normalisée ci-dessous.
      }
    }
    return Response.json({ ok: false, error: "gateway_error" }, { status: 502 })
  }
}

// Contenu complet d'une mémoire : uri validée (préfixe viking://, longueur
// bornée), lecture via la passerelle, taille plafonnée par readMemory.
const serveMemory = async (uri: string | null): Promise<Response> => {
  if (!vikingConfigured()) {
    return Response.json({ ok: false, error: "openviking_unconfigured" })
  }
  if (!uri || !uri.startsWith("viking://") || uri.includes("..") || uri.length > 512) {
    return Response.json({ ok: false, error: "uri_invalide" }, { status: 400 })
  }
  try {
    const content = await readMemory(uri)
    return Response.json({ ok: true, uri, content, truncated: content.length >= 60000 })
  } catch {
    return Response.json({ ok: false, error: "gateway_error" }, { status: 502 })
  }
}

// The "/" route branches on the mode: the HTML import is only valid as a
// static routes value, so pick the table before the server starts.
const routes = process.env.OPEN_BOT_PAGE_UI
  ? {
      "/": () =>
        new Response(Bun.file(process.env.OPEN_BOT_PAGE_UI as string), {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    }
  : { "/": await import("./index.html").then((m) => m.default) }

const server = Bun.serve({
  port,
  routes,
  async fetch(req) {
    const url = new URL(req.url)
    // /healthz is the control plane's readiness probe. Answer 503 from it
    // while the server is still loading: the control plane then keeps
    // waiting (up to dashboard.pages.startTimeoutSeconds) and answers
    // requests "starting" instead of forwarding them to a half-ready server.
    if (url.pathname === "/healthz") return new Response("ok")
    if (!authorized(req)) return new Response("unauthorized", { status: 401 })
    if (url.pathname === "/api/ping") return Response.json({ pong: Date.now() })
    if (url.pathname === "/api/graph") return await serveGraph(url.searchParams.get("refresh") === "1")
    if (url.pathname === "/api/memory") return await serveMemory(url.searchParams.get("uri"))
    return new Response("not found", { status: 404 })
  },
})

console.log(`viking-neural page server on :${server.port}`)
