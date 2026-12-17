// Tests d'intégration du serveur de page : instance jetonne (port hors
// 4740-4759, HOME temporaire), passerelle OpenViking factice, jetons jetables.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { joinChildUri, parseListText } from "../server/server.ts"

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

// Arborescence au nouveau format « list » (texte ligne-à-ligne, passerelle ≥ 1.27).
const LISTING: Record<string, { name: string; isDir: boolean }[]> = {
  "viking://": [{ name: "user", isDir: true }, { name: "resources", isDir: true }],
  "viking://user": [{ name: "memo.md", isDir: false }],
  "viking://resources": [],
}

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
        // Contrat métadonnées : tableau JSON complet (uri, size, isDir,
        // modTime, rel_path, abstract) — le chemin primaire vérifié.
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? 0,
            result: { content: [{ type: "text", text: JSON.stringify(FIXTURE) }] },
          }),
          { headers: { "content-type": "application/json" } },
        )
      }
      if (body.method === "tools/call" && body.params?.name === "list" && session === "sess-test") {
        const args = body.params.arguments as { uri?: string; offset?: number }
        const lines = LISTING[args?.uri ?? ""] ?? []
        const offset = Math.max(0, Math.round(Number(args?.offset ?? 0)))
        const page = lines.slice(offset, offset + 100)
        const text = page.length
          ? page
              .map((e) => `[${e.isDir ? "dir" : "file"}] ${e.name}`)
              .join("\n") +
            (offset + 100 < lines.length
              ? "\n(more entries available; use offset and limit to view the next page)"
              : "")
          : `(no entries under ${args?.uri ?? ""})`
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? 0,
            result: { content: [{ type: "text", text }] },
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

  test("passerelle historique sans « list » : l'arbre JSON sert directement", async () => {
    const portL = 48216 // hors 4740-4759
    const homeL = await mkdtemp(join(tmpdir(), "vn-legacy-"))
    const legacy = Bun.serve({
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
            headers: { "content-type": "application/json", "mcp-session-id": "sess-legacy" },
          })
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/call" && session === "sess-legacy") {
          if (body.params?.name === "list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 0,
                error: { message: "Unknown tool: list" },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            )
          }
          if (body.params?.name === "tree") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 0,
                result: { content: [{ type: "text", text: JSON.stringify(FIXTURE) }] },
              }),
              { headers: { "content-type": "application/json" } },
            )
          }
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_unknown" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        )
      },
    })
    const procL = Bun.spawn(["bun", "run", new URL("../server/server.ts", import.meta.url).pathname], {
      env: {
        ...process.env,
        HOME: homeL,
        OPEN_BOT_PAGE_PORT: String(portL),
        OPEN_BOT_PAGE_TOKEN: TOKEN,
        OPENVIKING_URL: `http://127.0.0.1:${legacy.port}`,
        OPENVIKING_API_KEY: "mock-key",
      },
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      let up = false
      for (let i = 0; i < 50 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${portL}/healthz`).then((r) => r.ok).catch(() => false)
        if (!up) await new Promise((r) => setTimeout(r, 100))
      }
      expect(up).toBe(true)
      const res = await fetch(`http://127.0.0.1:${portL}/api/graph`, { headers: auth })
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; graph: { nodes: { id: string }[] } }
      expect(data.ok).toBe(true)
      expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
    } finally {
      procL.kill()
      legacy.stop(true)
      if (homeL.startsWith(tmpdir())) await rm(homeL, { recursive: true, force: true })
    }
  })

  test("passerelle sans « tree » : structure par « list » paginé, métadonnées dégradées", async () => {
    const portF = 48217 // hors 4740-4759
    const homeF = await mkdtemp(join(tmpdir(), "vn-listfallback-"))
    const fallback = Bun.serve({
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
            headers: { "content-type": "application/json", "mcp-session-id": "sess-fallback" },
          })
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        if (body.method === "tools/call" && session === "sess-fallback") {
          if (body.params?.name === "tree") {
            // Passerelle récente : « tree » n'est plus un tableau JSON.
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 0,
                error: { message: "Unknown tool: tree" },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            )
          }
          if (body.params?.name === "list") {
            const args = body.params.arguments as { uri?: string; offset?: number }
            const lines = LISTING[args?.uri ?? ""] ?? []
            const offset = Math.max(0, Math.round(Number(args?.offset ?? 0)))
            const page = lines.slice(offset, offset + 100)
            const text = page.length
              ? page.map((e) => `[${e.isDir ? "dir" : "file"}] ${e.name}`).join("\n")
              : `(no entries under ${args?.uri ?? ""})`
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id ?? 0,
                result: { content: [{ type: "text", text }] },
              }),
              { headers: { "content-type": "application/json" } },
            )
          }
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_unknown" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        )
      },
    })
    const procF = Bun.spawn(["bun", "run", new URL("../server/server.ts", import.meta.url).pathname], {
      env: {
        ...process.env,
        HOME: homeF,
        OPEN_BOT_PAGE_PORT: String(portF),
        OPEN_BOT_PAGE_TOKEN: TOKEN,
        OPENVIKING_URL: `http://127.0.0.1:${fallback.port}`,
        OPENVIKING_API_KEY: "mock-key",
      },
      stdout: "ignore",
      stderr: "ignore",
    })
    try {
      let up = false
      for (let i = 0; i < 50 && !up; i++) {
        up = await fetch(`http://127.0.0.1:${portF}/healthz`).then((r) => r.ok).catch(() => false)
        if (!up) await new Promise((r) => setTimeout(r, 100))
      }
      expect(up).toBe(true)
      const res = await fetch(`http://127.0.0.1:${portF}/api/graph`, { headers: auth })
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; graph: { nodes: { id: string; snippet: string }[] } }
      expect(data.ok).toBe(true)
      expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
      // Contrat dégradé documenté : noms seuls → aucun abstract, l'activité
      // en direct ne peut pas se déclencher (aucun modTime exposé).
      expect(data.graph.nodes.every((n) => n.snippet === "")).toBe(true)
      const act = await fetch(`http://127.0.0.1:${portF}/api/activity?since=0`, { headers: auth })
      expect(act.status).toBe(200)
      const actData = (await act.json()) as { ok: boolean; events: unknown[] }
      expect(actData.ok).toBe(true)
      expect(actData.events).toHaveLength(0)
    } finally {
      procF.kill()
      fallback.stop(true)
      if (homeF.startsWith(tmpdir())) await rm(homeF, { recursive: true, force: true })
    }
  })
})

describe("analyse du listing « list »", () => {
  test("lignes [dir]/[file], pied de page et vide", () => {
    const ok = parseListText("[dir] agent\n[file] memo.md\n(more entries available; use offset and limit)")
    expect(ok.entries).toEqual([
      { name: "agent", isDir: true },
      { name: "memo.md", isDir: false },
    ])
    expect(ok.more).toBe(true)
    const empty = parseListText("(no entries under quelque part)")
    expect(empty.entries).toEqual([])
    expect(empty.more).toBe(false)
  })

  test("noms ambigus et jetables ignorés", () => {
    const odd = parseListText("[file] rapport [dir] piégé.md\n[dir] ..\n[file] .\nnon conforme\n")
    expect(odd.entries).toEqual([{ name: "rapport [dir] piégé.md", isDir: false }])
  })

  test("joinChildUri : racine et profondeur", () => {
    expect(joinChildUri("viking://", "agent")).toBe("viking://agent")
    expect(joinChildUri("viking://user", "memo.md")).toBe("viking://user/memo.md")
  })
})

describe("serveur de page (suite)", () => {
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

  test("activité : écritures depuis un instant, sans jeton 401, filtrage", async () => {
    expect((await fetch(url("/api/activity?since=0"))).status).toBe(401)
    const res = await fetch(url("/api/activity?since=0"), { headers: auth })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; events: { uri: string; at: number }[] }
    expect(data.ok).toBe(true)
    expect(data.events.some((e) => e.uri === "viking://user/memo.md")).toBe(true)
    const res2 = await fetch(url(`/api/activity?since=${Date.now() + 86400000}`), { headers: auth })
    const data2 = (await res2.json()) as { ok: boolean; events: unknown[] }
    expect(data2.ok).toBe(true)
    expect(data2.events).toHaveLength(0)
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
