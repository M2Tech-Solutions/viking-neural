// Tests d'intégration du serveur de page (framework @open-bot/plugin-server) :
// instances jetables (ports hors 4740-4759, HOME temporaire, OPEN_BOT_PLUGIN_ID
// de test), passerelle OpenViking factice, jetons jetables, WebSocket d'activité.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { joinChildUri, parseListText } from "../server/server.ts"

const PORT = 48213 // hors 4740-4759
const PAGE_TOKEN = "test-page-token-1"
const OWNER_TOKEN = "test-owner-token-1"

const OWNER = { "x-open-bot-owner-token": OWNER_TOKEN }
const PAGE_ONLY = { "x-open-bot-page-token": PAGE_TOKEN }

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

// Arborescence au format « list » (texte ligne-à-ligne, passerelle ≥ 1.27).
const LISTING: Record<string, { name: string; isDir: boolean }[]> = {
  "viking://": [{ name: "user", isDir: true }, { name: "resources", isDir: true }],
  "viking://user": [{ name: "memo.md", isDir: false }],
  "viking://resources": [],
}

const serverEnv = (home: string, port: number, vikingUrl: string, pageToken = PAGE_TOKEN) => ({
  ...process.env,
  HOME: home,
  OPEN_BOT_PLUGIN_ID: "viking-neural",
  OPEN_BOT_PAGE_PORT: String(port),
  OPEN_BOT_PAGE_TOKEN: pageToken,
  OPEN_BOT_PAGE_OWNER_TOKEN: pageToken === PAGE_TOKEN ? OWNER_TOKEN : "",
  OPENVIKING_URL: vikingUrl,
  OPENVIKING_API_KEY: "mock-key",
})

// Passerelle MCP factice : initialize + tree JSON + list paginé + read.
const mockGateway = (opts: { tree: boolean } = { tree: true }) =>
  Bun.serve({
    port: 0,
    fetch: async (req: Request) => {
      let body: { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } } = {}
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
      if (body.method !== "tools/call" || session !== "sess-test") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_unknown" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        )
      }
      const name = body.params?.name
      if (name === "tree") {
        if (!opts.tree) {
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "Unknown tool: tree" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          )
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? 0,
            result: { content: [{ type: "text", text: JSON.stringify(FIXTURE) }] },
          }),
          { headers: { "content-type": "application/json" } },
        )
      }
      if (name === "list") {
        const args = body.params?.arguments as { uri?: string; offset?: number } | undefined
        const lines = LISTING[args?.uri ?? ""] ?? []
        const offset = Math.max(0, Math.round(Number(args?.offset ?? 0)))
        const page = lines.slice(offset, offset + 100)
        const text = page.length
          ? page.map((e) => `[${e.isDir ? "dir" : "file"}] ${e.name}`).join("\n") +
            (offset + 100 < lines.length ? "\n(more entries available; use offset and limit)" : "")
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
      if (name === "read") {
        const args = body.params?.arguments as { uris?: string } | undefined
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
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id ?? 0, error: { message: "mock_unknown" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      )
    },
  })

const spawnServer = (env: Record<string, string | undefined>) =>
  Bun.spawn(["bun", "run", new URL("../server/server.ts", import.meta.url).pathname], {
    env,
    stdout: "ignore",
    stderr: "ignore",
  })

// Tue le serveur et attend sa sortie (2 s max) : pas de fuite entre suites.
const killProc = async (p: Bun.Subprocess<"ignore", "ignore", "ignore">): Promise<void> => {
  p.kill()
  await Promise.race([p.exited, new Promise<void>((r) => setTimeout(() => r(), 2000))])
}

const waitHealthy = async (port: number): Promise<boolean> => {
  for (let i = 0; i < 60; i++) {
    const ok = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok).catch(() => false)
    if (ok) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

let home = ""
let mock: ReturnType<typeof Bun.serve> | undefined
let proc: Bun.Subprocess<"ignore", "ignore", "ignore"> | undefined

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "vn-server-"))
  mock = mockGateway()
  proc = spawnServer(serverEnv(home, PORT, `http://127.0.0.1:${mock.port}`))
  expect(await waitHealthy(PORT)).toBe(true)
}, 20000)

afterAll(async () => {
  mock?.stop(true)
  if (proc) await killProc(proc)
  // Ne supprimer que le dossier temporaire créé par ce test.
  if (home.startsWith(tmpdir())) await rm(home, { recursive: true, force: true })
})

const url = (path: string) => `http://127.0.0.1:${PORT}${path}`

// Bun accepte des en-têtes personnalisés sur le client WebSocket (extension
// Bun absente du lib DOM) — contournement de typage local uniquement.
const wsHeaders = (headers: Record<string, string>) => ({ headers }) as unknown as string[]

describe("serveur de page (framework)", () => {
  test("healthz : sonde ouverte sans jeton", async () => {
    const res = await fetch(url("/healthz"))
    expect(res.status).toBe(200)
  })

  test("auth : 401 anonyme, 403 page-seul, 200 propriétaire", async () => {
    expect((await fetch(url("/api/graph"))).status).toBe(401)
    expect((await fetch(url("/api/graph"), { headers: PAGE_ONLY })).status).toBe(403)
    expect((await fetch(url("/api/graph"), { headers: OWNER })).status).toBe(200)
  })

  test("jeton faux : 401 (jamais de dev-preview accepté)", async () => {
    expect(
      (await fetch(url("/api/graph"), { headers: { "x-open-bot-owner-token": "dev-preview" } })).status,
    ).toBe(401)
    expect(
      (await fetch(url("/api/graph"), { headers: { "x-open-bot-owner-token": "faux" } })).status,
    ).toBe(401)
  })

  test("chemin heureux : graphe de la passerelle factice, cache écrit", async () => {
    const res = await fetch(url("/api/graph"), { headers: OWNER })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; degraded: boolean; graph: { nodes: { id: string }[] } }
    expect(data.ok).toBe(true)
    // Métadonnées « tree » disponibles : pas de mode dégradé.
    expect(data.degraded).toBe(false)
    expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
    const cachePath = join(home, ".open-bot", "pages-data", "viking-neural", "graph.json")
    expect((await stat(cachePath)).isFile()).toBe(true)
  })

  test("changement de réglages : le cache est invalidé sans refresh (signalement v0.5.1)", async () => {
    const dir1 = join(home, ".config", "open-bot")
    await mkdir(dir1, { recursive: true })
    const cfgPath = join(dir1, "plugin-viking-neural.json")
    // Réglages A → construit (empreinte A) ; réglages B → la requête SANS
    // refresh doit reconstruire (nouvelle empreinte), pas servir le cache.
    await writeFile(cfgPath, JSON.stringify({ settings: { max_noeuds: "30" }, language: "fr" }))
    const a = (await (await fetch(url("/api/graph"), { headers: OWNER })).json()) as { fp?: string }
    await writeFile(cfgPath, JSON.stringify({ settings: { max_noeuds: "60" }, language: "fr" }))
    const b = (await (await fetch(url("/api/graph"), { headers: OWNER })).json()) as {
      fp?: string
      ok?: boolean
    }
    expect(a.fp).toBeDefined()
    expect(b.ok).toBe(true)
    expect(b.fp).not.toBe(a.fp)
    // Réglages absents à nouveau pour les tests suivants.
    await rm(cfgPath)
  })

  test("route inconnue : 401 sans jeton, 404 avec jeton propriétaire", async () => {
    expect((await fetch(url("/api/secret"))).status).toBe(401)
    expect((await fetch(url("/api/secret"), { headers: OWNER })).status).toBe(404)
    expect((await fetch(url("/api/graph?refresh=1&x=1"))).status).toBe(401)
  })

  test("lecture complète : uri invalide 400, sans jeton 401, chemin heureux", async () => {
    expect((await fetch(url("/api/memory?uri=mauvais"))).status).toBe(401)
    expect((await fetch(url("/api/memory?uri=mauvais"), { headers: OWNER })).status).toBe(400)
    const bad = await fetch(url(`/api/memory?uri=${encodeURIComponent("http://evil/x")}`), { headers: OWNER })
    expect(bad.status).toBe(400)
    const res = await fetch(url(`/api/memory?uri=${encodeURIComponent("viking://user/memo.md")}`), { headers: OWNER })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; content: string }
    expect(data.ok).toBe(true)
    expect(data.content).toContain("Contenu complet")
  })

  test("activité par WebSocket : instantané puis événements poussés", async () => {
    const messages: string[] = []
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`, wsHeaders(OWNER))
    ws.onmessage = (ev) => messages.push(String(ev.data))
    // L'ouverture envoie un instantané {type:"activity"} ; la marche lancée
    // pour le premier client diffuse ensuite les écritures de la passerelle.
    let got = false
    for (let i = 0; i < 60 && !got; i++) {
      await new Promise((r) => setTimeout(r, 100))
      got = messages.some((m) => {
        try {
          const parsed = JSON.parse(m) as { type?: string; events?: { uri: string }[] }
          return parsed.type === "activity" && (parsed.events ?? []).some((e) => e.uri === "viking://user/memo.md")
        } catch {
          return false
        }
      })
    }
    ws.close()
    expect(got).toBe(true)
    const snapshot = messages.some((m) => (JSON.parse(m) as { type?: string }).type === "activity")
    expect(snapshot).toBe(true)
  })

  test("WebSocket refusé sans jeton ou avec page-seul (upgrade rejeté)", async () => {
    const attempt = (headers?: Record<string, string>) =>
      new Promise<boolean>((resolve) => {
        let opened = false
        const ws = headers
          ? new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`, wsHeaders(headers))
          : new WebSocket(`ws://127.0.0.1:${PORT}/api/ws`)
        ws.onopen = () => {
          opened = true
          ws.close()
          resolve(opened)
        }
        ws.onerror = () => resolve(opened)
        ws.onclose = () => resolve(opened)
        setTimeout(() => resolve(opened), 2000)
      })
    expect(await attempt()).toBe(false)
    expect(await attempt(PAGE_ONLY)).toBe(false)
  })

  test("passerelle historique sans « list » : l'arbre JSON sert directement", async () => {
    const portL = 48216 // hors 4740-4759
    const homeL = await mkdtemp(join(tmpdir(), "vn-legacy-"))
    const legacy = mockGateway({ tree: true })
    const procL = spawnServer(serverEnv(homeL, portL, `http://127.0.0.1:${legacy.port}`))
    try {
      expect(await waitHealthy(portL)).toBe(true)
      const res = await fetch(`http://127.0.0.1:${portL}/api/graph`, { headers: OWNER })
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; graph: { nodes: { id: string }[] } }
      expect(data.ok).toBe(true)
      expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
    } finally {
      legacy.stop(true)
      await killProc(procL)
      if (homeL.startsWith(tmpdir())) await rm(homeL, { recursive: true, force: true })
    }
  })

  test("passerelle sans « tree » : structure par « list » paginé, métadonnées dégradées", async () => {
    const portF = 48217 // hors 4740-4759
    const homeF = await mkdtemp(join(tmpdir(), "vn-listfallback-"))
    const fallback = mockGateway({ tree: false })
    const procF = spawnServer(serverEnv(homeF, portF, `http://127.0.0.1:${fallback.port}`))
    try {
      expect(await waitHealthy(portF)).toBe(true)
      const res = await fetch(`http://127.0.0.1:${portF}/api/graph`, { headers: OWNER })
      expect(res.status).toBe(200)
      const data = (await res.json()) as {
        ok: boolean
        degraded: boolean
        graph: { nodes: { id: string; snippet: string }[] }
      }
      expect(data.ok).toBe(true)
      expect(data.graph.nodes.map((n) => n.id)).toContain("viking://user/memo.md")
      // Contrat dégradé documenté : repli « list » → badge annoncé.
      expect(data.degraded).toBe(true)
      expect(data.graph.nodes.every((n) => n.snippet === "")).toBe(true)
    } finally {
      fallback.stop(true)
      await killProc(procF)
      if (homeF.startsWith(tmpdir())) await rm(homeF, { recursive: true, force: true })
    }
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
    const proc3 = spawnServer(serverEnv(home3, port3, "http://127.0.0.1:1"))
    try {
      expect(await waitHealthy(port3)).toBe(true)
      // refresh=1 force la passerelle (sinon le cache frais répond stale:false).
      const res = await fetch(`http://127.0.0.1:${port3}/api/graph?refresh=1`, { headers: OWNER })
      expect(res.status).toBe(200)
      const data = (await res.json()) as { ok: boolean; stale: boolean }
      expect(data.ok).toBe(true)
      expect(data.stale).toBe(true)
    } finally {
      await killProc(proc3)
      // Ne supprimer que le dossier temporaire créé par ce test.
      if (home3.startsWith(tmpdir())) await rm(home3, { recursive: true, force: true })
    }
  })

  test("instance sans jetons configurés : tout est refusé sauf healthz", async () => {
    const port2 = 48214 // hors 4740-4759
    const home2 = await mkdtemp(join(tmpdir(), "vn-notoken-"))
    const proc2 = spawnServer({
      ...process.env,
      HOME: home2,
      OPEN_BOT_PLUGIN_ID: "viking-neural",
      OPEN_BOT_PAGE_PORT: String(port2),
      OPEN_BOT_PAGE_TOKEN: "",
      OPEN_BOT_PAGE_OWNER_TOKEN: "",
    })
    try {
      expect(await waitHealthy(port2)).toBe(true)
      // Aucun jeton configuré : même un en-tête page ne peut pas appairer
      // (isConfiguredToken refuse « ») — tout est 401, jamais 403.
      expect((await fetch(`http://127.0.0.1:${port2}/api/graph`)).status).toBe(401)
      expect(
        (await fetch(`http://127.0.0.1:${port2}/api/graph`, { headers: PAGE_ONLY })).status,
      ).toBe(401)
    } finally {
      await killProc(proc2)
      // Ne supprimer que le dossier temporaire créé par ce test.
      if (home2.startsWith(tmpdir())) await rm(home2, { recursive: true, force: true })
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
