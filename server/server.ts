// Page server entry (Bun runs .ts natively, no build step). Self-contained
// by contract: payload files are installed as `ob-plugin-<id>-<name>`, so a
// frozen install cannot resolve relative imports between payload modules —
// settings, gateway client and graph builder live here, separated by banner
// comments. Env: OPEN_BOT_PAGE_PORT, OPEN_BOT_PAGE_TOKEN, OPEN_BOT_PLUGIN_ID,
// and OPEN_BOT_PAGE_UI on frozen installs (the control plane bundles
// index.html into one self-contained file at install). Reviewed local
// installs import index.html from a snapshot. Only development previews
// hot-reload edits.

import { chmod, mkdir } from "node:fs/promises"

const HOME = process.env.HOME ?? "/home/agent"

// ===== Réglages (module pur, testable hors ligne) ===========================

export type Settings = { configs?: Record<string, unknown> }

export const CONFIG_FILE = `${HOME}/.config/open-bot/plugin-viking-neural.json`

export const readSettings = async (file: string = CONFIG_FILE): Promise<Settings> => {
  try {
    return JSON.parse(await Bun.file(file).text()) as Settings
  } catch {
    // Fichier absent ou illisible : les défauts s'appliquent, jamais une erreur.
    return {}
  }
}

export const num = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def
}

export const options = async (
  file: string = CONFIG_FILE,
): Promise<{ depth: number; maxNodes: number; showSessions: boolean }> => {
  const s = await readSettings(file)
  const c = s.configs ?? {}
  const rawSessions = c.sessions_contenu
  return {
    depth: num(c.profondeur, 5, 1, 12),
    maxNodes: num(c.max_noeuds, 400, 20, 1500),
    showSessions: rawSessions === undefined ? true : rawSessions === true || rawSessions === "true",
  }
}

// ===== Construction du graphe (pur, sans DOM ni réseau) =====================
// COPIE contractuelle de server/graph.ts : une installation figée renomme les
// fichiers de payload (ob-plugin-<id>-<name>), donc l'entrée serveur ne peut
// résoudre aucun import relatif — le graphe vit aussi ici. La chaîne UI
// (app.ts, net.ts) importe server/graph.ts, embarquée par le build du bundle.
// Toute modification doit être répercutée dans les deux copies.

export type TreeEntry = {
  uri?: string
  size?: number
  isDir?: boolean
  modTime?: string
  rel_path?: string
  abstract?: string
}

export type NodeType =
  | "zone"
  | "dir"
  | "memory"
  | "preference"
  | "entity"
  | "session"
  | "resource"
  | "skill"
  | "file"

export type GraphNode = {
  id: string
  label: string
  kind: "dir" | "file"
  type: NodeType
  cluster: string
  depth: number
  mtime: number
  code: string
  snippet: string
  /** 0..1 — connexions + volume de contenu ; pilote la taille du nœud. */
  importance: number
}

export type GraphEdge = { a: string; b: string; kind: "tree" | "synapse"; w: number }

export type Graph = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  clusters: { name: string; count: number }[]
  truncated: boolean
}

export type BuildOptions = {
  maxNodes?: number
  synapseMin?: number
  perNodeCap?: number
  synapseCap?: number
  /** Les dossiers plus profonds que ce seuil sont retirés (fichiers conservés). */
  dirDepthCap?: number
  /** Masquer le contenu des dossiers « sessions » (bruit système). */
  hideSessionsContent?: boolean
}

const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ"

/** FNV-1a 32 bits — même entrée, même valeur, d'un run à l'autre. */
export const hash32 = (s: string): number => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Code décoratif style HUD (« PV-1783 »), stable pour un même chemin. */
export const codeFor = (id: string): string => {
  const h = hash32(id)
  const letter = (shift: number) => ALPHABET[(h >>> shift) % ALPHABET.length]
  return `${letter(4)}${letter(12)}-${String(h % 10000).padStart(4, "0")}`
}

/** Minuscules sans accents, pour recherche et similarité insensibles à la casse. */
export const normalize = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()

// Mots structurels ou génériques : ils relierait tout à tout et bruitent le maillage.
const STOP = new Set([
  "memoire", "memoires", "memory", "memories", "profil", "profile", "preferences", "preference",
  "entities", "entity", "entreprise", "entreprises", "organisation", "projet", "projets",
  "project", "projects", "resources", "resource", "company", "skills", "agent", "user", "index",
  "logiciel", "environnement", "directory", "abstract", "ready", "notes", "cases", "peers",
  "remembered", "people", "organized", "category", "this", "that", "with", "from", "other",
])

const tokenize = (label: string, snippet: string): Set<string> => {
  const out = new Set<string>()
  for (const w of normalize(`${label} ${snippet}`).split(/[^a-z0-9]+/)) {
    if (w.length >= 4 && !STOP.has(w)) out.add(w)
  }
  return out
}

const partsOf = (id: string): string[] => id.replace(/^viking:\/\//, "").split("/").filter(Boolean)
const parentOf = (id: string): string => {
  const parts = partsOf(id)
  return parts.length > 1 ? `viking://${parts.slice(0, -1).join("/")}` : ""
}

/** Nettoie l'abstrait OpenViking (titre markdown, marqueurs « not ready », espaces). */
const cleanSnippet = (raw: string | undefined): string => {
  if (!raw) return ""
  const s = raw
    .replace(/^#.*$/m, "")
    .replace(/\[Directory abstract is not ready\]/gi, "")
    .replace(/\s+/g, " ")
    .trim()
  return s.length > 180 ? `${s.slice(0, 177)}…` : s
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n))

/** Type de nœud dérivé du chemin — pilote la couleur et la légende. */
export const classify = (parts: string[], isDir: boolean): NodeType => {
  if (isDir) return parts.length <= 1 ? "zone" : "dir"
  const p = parts.join("/")
  if (p.includes("/preferences/")) return "preference"
  if (p.includes("/entities/")) return "entity"
  if (p.includes("/sessions")) return "session"
  if (p.includes("/memories")) return "memory"
  if (p.startsWith("resources/") || p.includes("/resources/")) return "resource"
  if (p.includes("/skills")) return "skill"
  return "file"
}

export function buildGraph(entries: TreeEntry[], opts: BuildOptions = {}): Graph {
  const maxNodes = clamp(Math.round(opts.maxNodes ?? 300), 1, 2000)
  const synapseMin = opts.synapseMin ?? 0.22
  const perNodeCap = opts.perNodeCap ?? 3
  const synapseCap = opts.synapseCap ?? 400
  const dirDepthCap = clamp(Math.round(opts.dirDepthCap ?? 6), 1, 12)
  const hideSessions = opts.hideSessionsContent ?? false

  // Déduplication.
  const seen = new Set<string>()
  const clean: TreeEntry[] = []
  for (const e of entries) {
    const uri = typeof e?.uri === "string" && e.uri.trim() !== "" ? e.uri : ""
    if (!uri || seen.has(uri)) continue
    seen.add(uri)
    clean.push(e)
  }

  // Éligibilité : le contenu des sessions (bruit système) et les dossiers très
  // profonds sautent — les fichiers profonds se re-rattachent à l'ancêtre gardé.
  const eligible: TreeEntry[] = []
  for (const e of clean) {
    const parts = partsOf(e.uri ?? "")
    const si = parts.indexOf("sessions")
    if (hideSessions && si !== -1 && si < parts.length - 1) continue
    if (e.isDir && parts.length > dirDepthCap) continue
    eligible.push(e)
  }

  // Priorité aux vrais souvenirs : les dossiers (peu nombreux après plafond de
  // profondeur) d'abord, puis les fichiers par volume puis fraîcheur.
  const dirs = eligible
    .filter((e) => e.isDir)
    .sort(
      (a, b) => partsOf(a.uri ?? "").length - partsOf(b.uri ?? "").length ||
        (a.uri ?? "").localeCompare(b.uri ?? ""),
    )
  const fileWeight = (e: TreeEntry): number => {
    const size = typeof e.size === "number" && e.size > 0 ? e.size : 0
    const mod = e.modTime ? Date.parse(e.modTime) : 0
    return (Number.isFinite(mod) ? mod : 0) + size
  }
  const files = eligible
    .filter((e) => !e.isDir)
    .sort((a, b) => {
      const d = fileWeight(b) - fileWeight(a)
      return d !== 0 ? d : (a.uri ?? "").localeCompare(b.uri ?? "")
    })
  // Budget garanti : les dossiers ne peuvent pas manger toutes les places —
  // 45 % max de dossiers, le reste en vrais souvenirs (fichiers).
  const dirBudget = Math.min(dirs.length, Math.ceil(maxNodes * 0.45))
  const fileBudget = maxNodes - dirBudget
  const kept = [...dirs.slice(0, dirBudget), ...files.slice(0, fileBudget)]
  const truncated = dirs.length + files.length > maxNodes

  // Placement des tailles de contenu (octets) — entre dans l'importance.
  const sizes = new Map<string, number>()
  const nodes: GraphNode[] = kept.map((e) => {
    const id = e.uri ?? ""
    const parts = partsOf(id)
    const label = parts.length ? parts[parts.length - 1] : "racine"
    const mod = e.modTime ? Date.parse(e.modTime) : NaN
    sizes.set(id, typeof e.size === "number" && e.size > 0 ? e.size : 0)
    return {
      id,
      label,
      kind: e.isDir ? "dir" : "file",
      type: classify(parts, !!e.isDir),
      cluster: parts[0] ?? "racine",
      depth: Math.max(1, parts.length),
      mtime: Number.isFinite(mod) ? mod : 0,
      code: codeFor(id),
      snippet: cleanSnippet(e.abstract),
      importance: 0,
    }
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))

  // Arêtes d'arborescence : chaque nœud vers son ancêtre le plus proche présent.
  const edges: GraphEdge[] = []
  for (const n of nodes) {
    let parts = partsOf(n.id)
    while (parts.length > 1) {
      parts = parts.slice(0, -1)
      const pid = `viking://${parts.join("/")}`
      if (byId.has(pid)) {
        edges.push({ a: pid, b: n.id, kind: "tree", w: 1 })
        break
      }
    }
  }

  // Synapses : similarité de texte (Jaccard) entre branches différentes seulement.
  const toks = new Map(nodes.map((n) => [n.id, tokenize(n.label, n.snippet)]))
  const synCount = new Map<string, number>()
  const linked = new Set(edges.map((e) => (e.a < e.b ? `${e.a}\u0000${e.b}` : `${e.b}\u0000${e.a}`)))
  let total = 0
  for (let i = 0; i < nodes.length && total < synapseCap; i++) {
    const a = nodes[i]
    for (let j = i + 1; j < nodes.length && total < synapseCap; j++) {
      const b = nodes[j]
      if ((synCount.get(a.id) ?? 0) >= perNodeCap || (synCount.get(b.id) ?? 0) >= perNodeCap) continue
      if (parentOf(a.id) === parentOf(b.id)) continue
      const ta = toks.get(a.id) ?? new Set()
      const tb = toks.get(b.id) ?? new Set()
      if (ta.size < 2 || tb.size < 2) continue
      let inter = 0
      for (const w of ta) if (tb.has(w)) inter++
      const union = ta.size + tb.size - inter
      if (inter / union < synapseMin) continue
      const key = a.id < b.id ? `${a.id}\u0000${b.id}` : `${b.id}\u0000${a.id}`
      if (linked.has(key)) continue
      linked.add(key)
      edges.push({ a: a.id, b: b.id, kind: "synapse", w: 2 })
      synCount.set(a.id, (synCount.get(a.id) ?? 0) + 1)
      synCount.set(b.id, (synCount.get(b.id) ?? 0) + 1)
      total++
    }
  }

  // Importance 0..1 : connexions (55 %) + volume de contenu (45 %), échelle
  // logarithmique — un gros fichier très lié domine, une note isolée rapetisse.
  const degImp = new Map<string, number>()
  for (const e of edges) {
    degImp.set(e.a, (degImp.get(e.a) ?? 0) + 1)
    degImp.set(e.b, (degImp.get(e.b) ?? 0) + 1)
  }
  for (const n of nodes) {
    const degScore = Math.log2(1 + (degImp.get(n.id) ?? 0)) / 5
    const sizeScore = Math.log2(1 + (sizes.get(n.id) ?? 0) / 400) / 8
    n.importance = Math.min(1, Math.max(0, 0.55 * degScore + 0.45 * sizeScore))
  }

  const counts = new Map<string, number>()
  for (const n of nodes) counts.set(n.cluster, (counts.get(n.cluster) ?? 0) + 1)
  const clusters = [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name))

  return { nodes, edges, clusters, truncated }
}

// ===== Client MCP minimal pour la passerelle OpenViking du bureau ===========
// JSON-RPC en POST, aucune dépendance : fetch suffit. Les identifiants viennent
// de l'environnement du serveur de page et ne sont jamais imprimés ni transmis
// ailleurs.

const BASE = (process.env.OPENVIKING_URL ?? "").replace(/\/$/, "")
const KEY = process.env.OPENVIKING_API_KEY ?? ""

let sessionId = ""
// Passerelle sans état (aucun « mcp-session-id » renvoyé) : une seule
// négociation suffit, les appels suivants partent directement en tools/call.
let sessionReady = false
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
    sessionReady = false
    throw new Error("session_expired")
  }
  if (!res.ok) {
    // Préférer le message JSON-RPC de la passerelle (ex. « Unknown tool »)
    // au code HTTP brut : c'est lui qui pilote les replis applicatifs.
    let detail = `mcp_http_${res.status}`
    try {
      const body = await parseBody(res)
      if (body?.error?.message) detail = body.error.message
    } catch {
      // corps non JSON-RPC : garder le code HTTP
    }
    throw new Error(detail)
  }
  const body = await parseBody(res)
  if (!body || body.error) throw new Error(body?.error?.message ?? "mcp_error")
  return body.result
}

// Poignée de main MCP partagée : les N zones parallèles de buildLive
// réutilisent la même initialisation en cours au lieu d'en ouvrir N. La
// passerelle peut être sans état (aucun « mcp-session-id » renvoyé) : une
// seule négociation suffit, les appels suivants partent directement en
// tools/call.
let sessionPromise: Promise<void> | null = null

const initSession = async (): Promise<void> => {
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "viking-neural", version: "0.3.0" },
  })
  sessionReady = true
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

const ensureSession = (): Promise<void> => {
  if (sessionId || sessionReady) return Promise.resolve()
  if (!sessionPromise) {
    sessionPromise = initSession().finally(() => {
      sessionPromise = null
    })
  }
  return sessionPromise
}

export const vikingConfigured = (): boolean => BASE !== "" && KEY !== ""

const resultText = (result: unknown): string => {
  const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content
  return content?.[0]?.text ?? "[]"
}

/** Arborescence OpenViking, avec relance une fois si la session a expiré.
 *
 * Métadonnées d'abord : l'outil « tree » renvoie le tableau JSON complet
 * (uri, size, isDir, modTime, abstract) — contrat vérifié sur la passerelle
 * de ce bureau ; il nourrit l'activité en direct, les synapses et
 * l'importance. Si « tree » est indisponible ou ne répond plus en JSON
 * (arbre textuel des passerelles récentes), la structure se reconstruit par
 * « list » paginé — noms seuls, voir walkList : activité et synapses y sont
 * dégradées faute de métadonnées (documenté dans CONFIG.md).
 */
export async function fetchTree(uri: string, levelLimit: number, nodeLimit: number): Promise<TreeEntry[]> {
  if (!vikingConfigured()) throw new Error("openviking_unconfigured")
  const depth = Math.max(1, Math.min(12, Math.round(levelLimit) || 1))
  const budget = Math.max(1, Math.round(nodeLimit) || 1)
  const treeJson = async (): Promise<TreeEntry[]> => {
    const result = await rpc("tools/call", {
      name: "tree",
      arguments: { uri, level_limit: levelLimit, node_limit: nodeLimit },
    })
    const arr: unknown = JSON.parse(resultText(result))
    if (!Array.isArray(arr)) throw new Error("tree_payload_textuel")
    return arr as TreeEntry[]
  }
  try {
    await ensureSession()
    return await treeJson()
  } catch (err) {
    const msg = (err as Error).message ?? ""
    if (msg === "session_expired") {
      // rpc() a déjà vidé la session expirée : re-négocier avant de relancer.
      await ensureSession()
      return await treeJson()
    }
    // « tree » indisponible ou non JSON : structure par « list » paginé.
    // Une passerelle morte échoue ici aussi et se propage telle quelle.
    return await walkList(uri, depth, budget)
  }
}

const LIST_PAGE = 100
const LIST_PAGES_MAX = 12 // garde-fou : 1200 entrées max par répertoire

/** Analyse une page du listing « list » : lignes « [dir] nom » / « [file] nom »,
 * pied de page « (more entries available…) », vide « (no entries under…) ». */
export const parseListText = (text: string): { entries: { name: string; isDir: boolean }[]; more: boolean } => {
  const entries: { name: string; isDir: boolean }[] = []
  let more = false
  for (const raw of text.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith("(more entries available")) {
      more = true
      continue
    }
    if (line.startsWith("(")) continue // « (no entries under …) » : répertoire vide
    const m = /^\[(dir|file)\]\s+(.+)$/.exec(line)
    if (m) {
      const name = m[2].trim()
      if (name && name !== "." && name !== "..") entries.push({ name, isDir: m[1] === "dir" })
    }
  }
  return { entries, more }
}

/** Fils d'un répertoire (outil MCP « list »), paginé, plafonné à « cap » entrées. */
const listDir = async (uri: string, cap: number): Promise<{ name: string; isDir: boolean }[]> => {
  const out: { name: string; isDir: boolean }[] = []
  let offset = 0
  for (let page = 0; page < LIST_PAGES_MAX && out.length < cap; page++) {
    const result = await rpc("tools/call", { name: "list", arguments: { uri, limit: LIST_PAGE, offset } })
    const { entries, more } = parseListText(resultText(result))
    out.push(...entries.slice(0, Math.max(0, cap - out.length)))
    // Page courte ou dernier lot : pas de page suivante fiable → s'arrêter.
    if (!more || entries.length < LIST_PAGE || entries.length === 0) break
    offset += LIST_PAGE
  }
  return out
}

/** Construit l'URI enfant (« viking:// » + nom, ou parent + « / » + nom). */
export const joinChildUri = (parent: string, name: string): string =>
  parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`

/** Descend « depth » niveaux sous « uri » par « list » paginé, plafonné à
 * « budget » entrées au total (DFS ordonné : le listing d'abord, puis les
 * sous-dossiers tant que le budget tient). Chemin de repli sans
 * métadonnées — voir fetchTree. */
const walkList = async (uri: string, depth: number, budget: number): Promise<TreeEntry[]> => {
  const out: TreeEntry[] = []
  const visit = async (dir: string, level: number): Promise<void> => {
    const lines = await listDir(dir, budget - out.length)
    const dirs: string[] = []
    for (const line of lines) {
      if (out.length >= budget) break
      const child = joinChildUri(dir, line.name)
      out.push({ uri: child, isDir: line.isDir })
      if (line.isDir) dirs.push(child)
    }
    if (level > 1 && out.length < budget) {
      for (const child of dirs) {
        if (out.length >= budget) break
        await visit(child, level - 1)
      }
    }
  }
  await visit(uri, depth)
  return out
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

// ===== Serveur de page ======================================================

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 4740)

// API auth for anything beyond /healthz. The dashboard proxy and public
// /hooks inject the page token. Plugin previews inject fresh local tokens.
const expectedToken = process.env.OPEN_BOT_PAGE_TOKEN ?? ""
const authorized = (req: Request) =>
  expectedToken !== "" && expectedToken !== "dev-preview" &&
  req.headers.get("x-open-bot-page-token") === expectedToken

// HOME-based paths; réglages et cache vivent hors du checkout.
const DATA_DIR = `${HOME}/.open-bot/pages-data/viking-neural`
const CACHE_FILE = `${DATA_DIR}/graph.json`
const TTL_MS = 10 * 60_000

// La passerelle ne recurse pas sous la racine « viking:// » (les zones de
// premier niveau sont des magasins séparés) : on liste la racine, puis un
// appel par zone avec la profondeur restante. Une zone qui échoue ne prive
// pas les autres — sa branche reste au niveau du dossier racine.
const buildLive = async (): Promise<Graph> => {
  const { depth, maxNodes, showSessions } = await options()
  const roots = await fetchTree("viking://", 1, 100)
  const per = Math.max(1, depth - 1)
  const branches = await Promise.all([
    Promise.resolve(roots),
    ...roots
      .map((r) => r.uri)
      .filter((u): u is string => typeof u === "string" && u.trim() !== "")
      .map((uri) => fetchTree(uri, per, maxNodes * 3).catch(() => [] as TreeEntry[])),
  ])
  return buildGraph(branches.flat(), {
    maxNodes,
    dirDepthCap: 6,
    hideSessionsContent: !showSessions,
  })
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
      // Le cache contient des extraits de mémoire : lisible par le propriétaire seul.
      await chmod(CACHE_FILE, 0o600)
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

// ===== Activité en direct ====================================================
// Diff des écritures : on relit l'arborescence (même ventilation par zone)
// et on ne garde que ce qui a changé depuis « since » — c'est la trace
// visible de la pensée au travail (remember, edit, write). Le résultat est
// partagé 3 s pour ne pas marteler la passerelle si plusieurs clients sondent.
type ActivityEvent = { uri: string; label: string; at: number }

let activityCache: { polledAt: number; events: ActivityEvent[] } | null = null
let activityPolling = false

const pollActivity = async (): Promise<void> => {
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
  const events: ActivityEvent[] = []
  for (const e of branches.flat()) {
    if (!e.uri || !e.modTime) continue
    const at = Date.parse(e.modTime)
    if (!Number.isFinite(at)) continue
    const parts = e.uri.replace(/^viking:\/\//, "").split("/").filter(Boolean)
    events.push({ uri: e.uri, label: parts[parts.length - 1] ?? e.uri, at })
  }
  events.sort((a, b) => b.at - a.at)
  activityCache = { polledAt: Date.now(), events: events.slice(0, 120) }
}

const serveActivity = async (since: number): Promise<Response> => {
  if (!vikingConfigured()) {
    return Response.json({ ok: false, error: "openviking_unconfigured" })
  }
  if (!activityCache) {
    // Premier sondage : réponse synchrone (la passerelle répond en <2 s).
    try {
      await pollActivity()
    } catch {
      return Response.json({ ok: false, error: "gateway_error" }, { status: 502 })
    }
  } else if (Date.now() - activityCache.polledAt > 3000 && !activityPolling) {
    // Rafraîchissement en arrière-plan, la réponse part du cache existant.
    activityPolling = true
    pollActivity()
      .catch(() => {
        activityCache = null
      })
      .finally(() => {
        activityPolling = false
      })
  }
  const events = (activityCache?.events ?? []).filter((e) => e.at > since).slice(0, 60)
  return Response.json({ ok: true, events, now: Date.now() })
}

// The "/" route branches on the mode: the HTML import is only valid as a
// static routes value, so pick the table before the server starts. Startup
// stays behind import.meta.main: tests import the pure functions above
// without binding a port or loading the UI.
if (import.meta.main) {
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
    if (url.pathname === "/api/activity") {
      return await serveActivity(Number(url.searchParams.get("since") ?? "0") || 0)
    }
      return new Response("not found", { status: 404 })
    },
  })

  console.log(`viking-neural page server on :${server.port}`)
}
