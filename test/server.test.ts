// Tests d'intégration du serveur de page : instance jetonne (port hors
// 4740-4759, HOME temporaire), passerelle OpenViking factice, jetons jetables.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PORT = 48213 // hors 4740-4759
const TOKEN = "test-page-token-1"

const FIXTURE = [
  { uri: "viking://user", isDir: true, rel_path: "user", abstract: "Racine utilisateur" },
  {
    uri: "viking://user/memo.md",
    isDir: false,
    rel_path: "user/memo.md",
    abstract: "Une note de test",
    modTime: "2026-12-01T00:00:00.000Z",
  },
]

let home = ""
let mock: Bun.Server | undefined
let proc: Bun.Subprocess<"ignore", "ignore", "ignore"> | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "vn-server-"))

  // Passerelle OpenViking factice : MCP minimal (initialize + tree).
  mock = Bun.serve({
    port: 0,
    fetch: async (req: Request) => {
      let body: { id?: number; method?: string; params?: { name?: string } } = {}
      try {
        body = (await req.json()) as typeof body
      } catch {
        return new Response("bad json", { status: 400 })
      }
      const session = req.headers.get("mcp-session-id") ?? ""
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, result: {} }), {
          headers: { "content-type": "application/json", "mcp-session-id": "sess-test" },
        })
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
      if (body.method === "tools/call" && body.params?.name === "tree" && session === "sess-test") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? 0,
            result: { content: [{ type: "text", text: JSON.stringify(FIXTURE) }] },
          }),
          { headers: { "content-type": "application/json" } },
        )
      }
      if (body.method === "tools/call" && body.params?.name === "read" && session === "sess-test") {
        const args = body.params.arguments as { uris?: string }
        if (args?.uris === "viking://user/memo.md") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id ?? 0,
              result: { content: [{ type: "text", text: "# Mémo\nContenu complet de la mémoire de test." }] },
            }),
            { headers: { "content-type": "application/json" } },
          )
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_not_found" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        )
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_unknown" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      )
    },
  })

  proc = Bun.spawn(
    ["bun", "run", new URL("../server/server.ts", import.meta.url).pathname],
    {
      env: {
        ...process.env,
        HOME: home,
        OPEN_BOT_PAGE_PORT: String(PORT),
        OPEN_BOT_PAGE_TOKEN: TOKEN,
        OPENVIKING_URL: `http://127.0.0.1:${mock.port}`,
        OPENVIKING_API_KEY: "mock-key",
      },
      stdout: "ignore",
      stderr: "ignore",
    },
  )

  // Attendre que /healthz réponde (démarrage Bun ≈ instantané).
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok) break
    } catch {
      // pas encore en écoute
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}, 20000)

afterAll(async () => {
  proc?.kill()
  mock?.stop(true)
  // Ne supprimer que le dossier temporaire créé par ce test.
  if (home.startsWith(tmpdir())) await rm(home, { recursive: true, force: true })
})

const url = (path: string) => `http://127.0.0.1:${PORT}${path}`
const auth = { "x-open-bot-page-token": TOKEN }

describe("serveur de page", () => {
  test("healthz : sonde ouverte sans jeton", async () => {
    const res = await fetch(url("/healthz"))
    expect(res.status).toBe(200)
  })

  test("jeton manquant, dev-preview ou faux : 401", async () => {
    expect((await fetch(url("/api/graph"))).status).toBe(401)
    expect(
      (await fetch(url("/api/graph"), { headers: { "x-open-bot-page-token": "dev-preview" } })).status,
    ).toBe(401)
    expect(
      (await fetch(url("/api/graph"), { headers: { "x-open-bot-page-token": "faux" } })).status,
    ).toBe(401)
  })

  test("chemin heureux : graphe de la passerelle factice, cache écrit", async () => {
    const res = await fetch(url("/api/graph"), { headers: auth })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; graph: { nodes: { id: string }[] } }
    expect(data.ok).toBe(true)
    expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
    const cachePath = join(home, ".open-bot", "pages-data", "viking-neural", "graph.json")
    expect((await stat(cachePath)).isFile()).toBe(true)
  })

  test("route inconnue : 401 sans jeton (auth d'abord), 404 avec jeton ; hostile : 401", async () => {
    expect((await fetch(url("/api/secret"))).status).toBe(401)
    expect((await fetch(url("/api/secret"), { headers: auth })).status).toBe(404)
    expect((await fetch(url("/api/graph?refresh=1&x=1"))).status).toBe(401)
  })

  test("instance sans jeton configuré : tout est refusé sauf healthz", async () => {
    const port2 = 48214 // hors 4740-4759
    const home2 = await mkdtemp(join(tmpdir(), "vn-notoken-"))
    const proc2 = Bun.spawn(["bun", "run", new URL("../server/server.ts", import.meta.url).pathname], {
      env: { ...process.env, HOME: home2, OPEN_BOT_PAGE_PORT: String(port2), OPEN_BOT_PAGE_TOKEN: "" },
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      let up = false
      for (let i = 0; i < 50 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${port2}/healthz`).then((r) => r.ok).catch(() => false)
        if (!up) await new Promise((r) => setTimeout(r, 100))
      }
      expect(up).toBe(true)
      expect((await fetch(`http://127.0.0.1:${port2}/api/ping`)).status).toBe(401)
      expect((await fetch(`http://127.0.0.1:${port2}/api/graph`)).status).toBe(401)
    } finally {
      proc2.kill()
      // Ne supprimer que le dossier temporaire créé par ce test.
      if (home2.startsWith(tmpdir())) await rm(home2, { recursive: true, force: true })
    }
  })

  test("lecture complète : uri invalide 400, sans jeton 401, chemin heureux", async () => {
    expect((await fetch(url("/api/memory?uri=mauvais"))).status).toBe(401)
    expect((await fetch(url("/api/memory?uri=mauvais"), { headers: auth })).status).toBe(400)
    const bad = await fetch(url(`/api/memory?uri=${encodeURIComponent("http://evil/x")}`), { headers: auth })
    expect(bad.status).toBe(400)
    const res = await fetch(url(`/api/memory?uri=${encodeURIComponent("viking://user/memo.md")}`), { headers: auth })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; content: string }
    expect(data.ok).toBe(true)
    expect(data.content).toContain("Contenu complet")
  })

  test("cache périmé servi (stale:true) quand la passerelle est morte", async () => {
    const port3 = 48215 // hors 4740-4759
    const home3 = await mkdtemp(join(tmpdir(), "vn-stale-"))
    const cacheDir = join(home3, ".open-bot", "pages-data", "viking-neural")
    await mkdir(cacheDir, { recursive: true })
    const cached = {
      ok: true,
      stale: false,
      graph: {
        nodes: [{ id: "viking://user", label: "user", kind: "dir", cluster: "user", depth: 1, mtime: 0, code: "AB-1234", snippet: "" }],
        edges: [],
        clusters: [{ name: "user", count: 1 }],
        truncated: false,
      },
    }
    await writeFile(join(cacheDir, "graph.json"), JSON.stringify(cached))
    // Passerelle morte : le build échoue, le cache doit partir avec stale:true.
    const proc3 = Bun.spawn(["bun", "run", new URL("../server/server.ts", import.meta.url).pathname], {
      env: {
        ...process.env,
        HOME: home3,
        OPEN_BOT_PAGE_PORT: String(port3),
        OPEN_BOT_PAGE_TOKEN: TOKEN,
        OPENVIKING_URL: "http://127.0.0.1:1",
        OPENVIKING_API_KEY: "mock-key",
      },
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      let up = false
      for (let i = 0; i < 50 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${port3}/healthz`).then((r) => r.ok).catch(() => false)
        if (!up) await new Promise((r) => setTimeout(r, 100))
      }
      expect(up).toBe(true)
      // refresh=1 force la passerelle (sinon le cache frais répond stale:false).
      const res = await fetch(`http://127.0.0.1:${port3}/api/graph?refresh=1`, { headers: auth })
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; stale: boolean }
      expect(data.ok).toBe(true)
      expect(data.stale).toBe(true)
    } finally {
      proc3.kill()
      // Ne supprimer que le dossier temporaire créé par ce test.
      if (home3.startsWith(tmpdir())) await rm(home3, { recursive: true, force: true })
    }
  })
})
