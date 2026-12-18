// Page server entry built on @open-bot/plugin-server (strict TypeScript,
// zero boilerplate: auth, opaque-frame CORS, /healthz, frozen OPEN_BOT_PAGE_UI
// vs live index.html bundling, WS bounds, and shutdown are enforced by the
// host). Self-contained by contract: frozen installs rename payload files
// (`ob-plugin-<id>-<name>`), so a frozen entry cannot resolve relative
// imports between payload modules — settings, graph builder and gateway
// client live here, separated by banner comments. Env: OPENVIKING_URL,
// OPENVIKING_API_KEY (never printed, never sent elsewhere). Reviewed local
// installs import index.html from a snapshot; only dev previews hot-reload.

import { rename } from "node:fs/promises"
import {
  definePluginServer,
  servePlugin,
  type PluginRequestContext,
  type PluginRuntime,
} from "@open-bot/plugin-server"

/** Version du plugin — une seule source de vérité pour l'identité client MCP. */
export const PLUGIN_VERSION = "0.5.1"

// ===== Réglages (module pur, testable hors ligne) ============================

/** Réglages du plugin : clés plates du fichier `plugin-viking-neural.json`
 * (section `settings` lue par le framework). Les valeurs arrivent typiquement
 * en chaînes (champs du tableau de bord) — `num` coércit proprement. */
export const num = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def
}

export type GraphOptions = { depth: number; maxNodes: number; showSessions: boolean }

export const optionsOf = (settings: Record<string, unknown> | undefined): GraphOptions => {
  const s = settings ?? {}
  const rawSessions = s.sessions_contenu
  return {
    depth: num(s.profondeur, 5, 1, 12),
    maxNodes: num(s.max_noeuds, 400, 20, 3000),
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
  const letter = (shift: number) => ALPHABET[(h >>> shift) % ALPHABET.length] ?? "A"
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
  const maxNodes = clamp(Math.round(opts.maxNodes ?? 300), 1, 3000)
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
    const label = (parts.length > 0 ? parts[parts.length - 1] : undefined) ?? "racine"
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
    if (!a) continue
    for (let j = i + 1; j < nodes.length && total < synapseCap; j++) {
      const b = nodes[j]
      if (!b) continue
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
// négociation suffit, les appels suivants partient directement en tools/call.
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
// seule négociation suffit, les appels suivants partient directement en
// tools/call.
let sessionPromise: Promise<void> | null = null

const initSession = async (): Promise<void> => {
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "viking-neural", version: PLUGIN_VERSION },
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
export async function fetchTree(uri: string, levelLimit: number, nodeLimit: number, meta?: { degraded: boolean }): Promise<TreeEntry[]> {
  if (!vikingConfigured()) throw new Error("openviking_unconfigured")
  const depth = Math.max(1, Math.min(12, Math.round(levelLimit) || 1))
  const budget = Math.max(1, Math.round(nodeLimit) || 1)
  const treeJson = async (): Promise<TreeEntry[]> => {
    const result = await rpc("tools/call", {
      name: "tree",
      arguments: { uri, level_limit: depth, node_limit: budget },
    })
    const arr: unknown = JSON.parse(resultText(result))
    if (!Array.isArray(arr)) throw new Error("tree_payload_textuel")
    if (meta) meta.degraded = false
    return arr as TreeEntry[]
  }
  const degraded = async (): Promise<TreeEntry[]> => {
    if (meta) meta.degraded = true
    return await walkList(uri, depth, budget)
  }
  try {
    await ensureSession()
    return await treeJson()
  } catch (err) {
    const msg = (err as Error).message ?? ""
    if (msg === "session_expired") {
      // rpc() a déjà vidé la session expirée : re-négocier avant de relancer.
      await ensureSession()
      try {
        return await treeJson()
      } catch {
        // La relance a échoué aussi : même repli dégradé qu'un premier échec.
        return await degraded()
      }
    }
    // « tree » indisponible ou non JSON : structure par « list » paginé.
    // Une passerelle morte échoue ici aussi et se propage telle quelle.
    return await degraded()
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
      const name = (m[2] ?? "").trim()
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

// ===== Carte : cache mémoire + fichier, ventilation par zone =================

const TTL_MS = 10 * 60_000
// Budget racine : la passerelle ne recurse pas sous « viking:// » (les zones
// de premier niveau sont des magasins séparés) — on liste la racine (plafond
// documenté : ~100 zones), puis un appel par zone avec la profondeur restante.
const ROOT_ZONE_BUDGET = 100

/** Marche racine + zones partagée par la carte et le diff d'activité (les
 * budgets restent identiques entre les deux chemins). `meta.degraded` passe à
 * true dès qu'une zone (ou la racine) est tombée sur le repli « list ». */
const fetchZones = async (depth: number, maxNodes: number, meta?: { degraded: boolean }): Promise<TreeEntry[]> => {
  const roots = await fetchTree("viking://", 1, ROOT_ZONE_BUDGET, meta)
  const per = Math.max(1, depth - 1)
  const branches = await Promise.all([
    Promise.resolve(roots),
    ...roots
      .map((r) => r.uri)
      .filter((u): u is string => typeof u === "string" && u.trim() !== "")
      .map((uri) => fetchTree(uri, per, maxNodes * 3, meta).catch(() => [] as TreeEntry[])),
  ])
  return branches.flat()
}

const buildLive = async (opts: GraphOptions): Promise<{ graph: Graph; degraded: boolean }> => {
  const meta = { degraded: false }
  const entries = await fetchZones(opts.depth, opts.maxNodes, meta)
  return {
    graph: buildGraph(entries, {
      maxNodes: opts.maxNodes,
      dirDepthCap: 6,
      hideSessionsContent: !opts.showSessions,
    }),
    degraded: meta.degraded,
  }
}

// Cache mémoire (une lecture disque économisée par requête chaude) — l'entrée
// contient des extraits de mémoire : jamais imprimée ni journalisée. Chaque
// entrée porte l'empreinte des réglages qui l'ont produite : un changement de
// réglage invalide le cache immédiatement (signalement v0.5.1 — les réglages
// semblaient sans effet pendant le TTL de 10 min).
let graphMemCache: { text: string; at: number; fp: string } | null = null

const serveGraph = async (ctx: PluginRequestContext, refresh: boolean): Promise<Response> => {
  if (!vikingConfigured()) {
    // 200 : l'état « non configuré » est une réponse applicative, pas un
    // échec transport — la page affiche son message dédié.
    return Response.json({ ok: false, error: "openviking_unconfigured" })
  }
  // Réglages lus à CHAQUE requête : l'empreinte pilote la validité du cache.
  const { settings } = ctx.config.read<Record<string, unknown>>()
  const opts = optionsOf(settings)
  const fp = JSON.stringify(opts)
  if (!refresh && graphMemCache && graphMemCache.fp === fp && Date.now() - graphMemCache.at < TTL_MS) {
    return new Response(graphMemCache.text, { headers: { "content-type": "application/json" } })
  }
  const cacheFile = `${ctx.dataDir(true)}/graph.json`
  const cache = Bun.file(cacheFile)
  if (!refresh && (await cache.exists()) && Date.now() - cache.lastModified < TTL_MS) {
    const text = await cache.text()
    try {
      const parsed = JSON.parse(text) as { fp?: string }
      if (parsed.fp === fp) {
        graphMemCache = { text, at: Date.now(), fp }
        return new Response(text, { headers: { "content-type": "application/json" } })
      }
      // Réglages changés depuis la construction : cache ignoré, reconstruction.
    } catch {
      // Cache illisible : reconstruction ci-dessous.
    }
  }
  try {
    const { graph, degraded } = await buildLive(opts)
    const payload = JSON.stringify({ ok: true, stale: false, degraded, fp, graph })
    try {
      // Écriture temporaire créée directement 0o600 (mode d'ouverture) puis
      // rename atomique : le fichier ne porte JAMAIS les extraits avec des
      // permissions par défaut, pas même pendant l'écriture.
      const tmpFile = `${cacheFile}.tmp`
      await Bun.write(tmpFile, payload, { mode: 0o600 })
      await rename(tmpFile, cacheFile)
      graphMemCache = { text: payload, at: Date.now(), fp }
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
        const text = JSON.stringify(stale)
        // fp volontairement absent : la prochaine requête retentera la
        // passerelle (l'empreinte ne correspond pas à ce cache périmé).
        graphMemCache = { text, at: Date.now(), fp: "" }
        return new Response(text, { headers: { "content-type": "application/json" } })
      } catch {
        // Cache illisible : on tombe sur l'erreur normalisée ci-dessous.
      }
    }
    return Response.json({ ok: false, error: "gateway_error" }, { status: 502 })
  }
}

// Contenu complet d'une mémoire : uri validée D'ABORD (préfixe viking://,
// longueur bornée), puis état non configuré, puis lecture via la passerelle
// (taille plafonnée par readMemory).
const serveMemory = async (uri: string | null): Promise<Response> => {
  if (!uri || !uri.startsWith("viking://") || uri.includes("..") || uri.length > 512) {
    return Response.json({ ok: false, error: "uri_invalide" }, { status: 400 })
  }
  if (!vikingConfigured()) {
    return Response.json({ ok: false, error: "openviking_unconfigured" })
  }
  try {
    const content = await readMemory(uri)
    return Response.json({ ok: true, uri, content, truncated: content.length >= 60000 })
  } catch {
    return Response.json({ ok: false, error: "gateway_error" }, { status: 502 })
  }
}

// ===== Activité en direct (WebSocket, marche plafonnée) ======================
// Diff des écritures : on relit l'arborescence (même ventilation que la carte)
// et on ne garde que ce qui a changé récemment — c'est la trace visible de la
// pensée au travail (remember, edit, write). v0.4.0 : plus de sondage HTTP —
// le serveur pousse sur le WebSocket `/api/ws` et ne marche la passerelle
// qu'au plus toutes les 15 s ET seulement quand au moins un client est
// connecté (le client ferme le socket quand l'onglet est masqué). v0.3.0
// martelait la passerelle d'une marche complète toutes les ~4 s : c'était la
// source principale du lag.
type ActivityEvent = { uri: string; label: string; at: number }

const ACTIVITY_MIN_INTERVAL_MS = 15_000
const ACTIVITY_CACHE_LIMIT = 120
const ACTIVITY_PUSH_LIMIT = 60

let activityCache: { polledAt: number; events: ActivityEvent[] } | null = null
let activityWalking = false
let lastWalkAt = 0

const activitySnapshot = (): Record<string, unknown> => ({
  type: "activity",
  events: (activityCache?.events ?? []).slice(0, ACTIVITY_PUSH_LIMIT),
  now: Date.now(),
})

const walkActivity = async (rt: PluginRuntime): Promise<void> => {
  if (activityWalking) return
  activityWalking = true
  // Horodaté dès l'entrée : même une marche en échec est throttlée — une
  // passerelle morte ne doit pas être sondée toutes les 5 s par le timer.
  lastWalkAt = Date.now()
  try {
    const opts = optionsOf(rt.config.read<Record<string, unknown>>().settings)
    const entries = await fetchZones(opts.depth, opts.maxNodes)
    const events: ActivityEvent[] = []
    for (const e of entries) {
      if (!e.uri || !e.modTime) continue
      const at = Date.parse(e.modTime)
      if (!Number.isFinite(at)) continue
      const parts = e.uri.replace(/^viking:\/\//, "").split("/").filter(Boolean)
      events.push({ uri: e.uri, label: parts[parts.length - 1] ?? e.uri, at })
    }
    events.sort((a, b) => b.at - a.at)
    activityCache = { polledAt: Date.now(), events: events.slice(0, ACTIVITY_CACHE_LIMIT) }
    if (rt.hub.size("activity") > 0) rt.hub.broadcast("activity", activitySnapshot())
  } catch {
    // Passerelle injoignable : on vide le cache ; les clients gardent leur état.
    activityCache = null
  } finally {
    activityWalking = false
  }
}

/** Marche plafonnée : clients abonnés requis + intervalle minimum respecté. */
const maybeWalk = (rt: PluginRuntime, minIntervalMs: number): void => {
  if (activityWalking || rt.hub.size("activity") === 0) return
  if (Date.now() - lastWalkAt < minIntervalMs) return
  void walkActivity(rt)
}

// ===== Définition du serveur =================================================

export const app = definePluginServer({
  ui: {
    routes: ["/"],
    html: () => import("./index.html"),
  },

  routes: {
    "GET /api/graph": (ctx) => serveGraph(ctx, ctx.url.searchParams.get("refresh") === "1"),
    "GET /api/memory": (ctx) => serveMemory(ctx.url.searchParams.get("uri")),
  },

  ws: {
    "/api/ws": {
      auth: "owner",
      maxPayloadLength: 4096,
      open(ws, rt) {
        rt.hub.add("activity", ws)
        // Instantané immédiat depuis le cache existant (peut être vide).
        ws.send(JSON.stringify(activitySnapshot()))
        // Premier client : marche immédiate si le cache est vide ou périmé
        // (après une marche en échec, sans ce contournement, l'instantané
        // resterait vide jusqu'à 10-15 s).
        maybeWalk(rt, activityCache === null ? 0 : 10_000)
      },
    },
  },

  onStart(rt) {
    // Veille d'activité : ne marche la passerelle que pour des auditeurs
    // présents, au plus toutes les 15 s. Nettoyage au signal d'arrêt.
    const timer = setInterval(() => maybeWalk(rt, ACTIVITY_MIN_INTERVAL_MS), 5_000)
    rt.signal.addEventListener(
      "abort",
      () => {
        clearInterval(timer)
        activityCache = null
      },
      { once: true },
    )
  },

  // Runs inside ob-sandbox during `ob-plugin doctor`, `ob-plugin compat-test`,
  // and automatically after open-bot framework updates. Hermetic: no network,
  // no host filesystem reads, no subprocesses, no CPU spin loops.
  async selfTest(t) {
    await t.check("réglages : défauts, chaînes du tableau de bord et bornage", () => {
      t.assertEqual(optionsOf(undefined), { depth: 5, maxNodes: 400, showSessions: true })
      t.assertEqual(optionsOf({}), { depth: 5, maxNodes: 400, showSessions: true })
      t.assertEqual(
        optionsOf({ profondeur: "10", max_noeuds: "1500", sessions_contenu: "true" }),
        { depth: 10, maxNodes: 1500, showSessions: true },
      )
      t.assertEqual(
        optionsOf({ profondeur: "99", max_noeuds: "abc", sessions_contenu: false }),
        { depth: 12, maxNodes: 400, showSessions: false },
      )
    })

    await t.check("graphe : fixture pure avec arêtes d'arbre et synapse", () => {
      const g = buildGraph(
        [
          { uri: "viking://user", isDir: true },
          { uri: "viking://user/memoires", isDir: true },
          { uri: "viking://user/memoires/alpha.md", abstract: "Pommes et poires du verger" },
          { uri: "viking://resources/gamma.md", abstract: "Pommes et poires du verger partagé" },
        ],
        { maxNodes: 100, synapseMin: 0.3 },
      )
      t.assertEqual(g.nodes.length, 4)
      t.assert(
        g.edges.some((e) => e.kind === "tree" && e.a === "viking://user" && e.b === "viking://user/memoires"),
        "arête parent→enfant attendue",
      )
      t.assert(g.edges.some((e) => e.kind === "synapse"), "synapse inter-branche attendue")
      for (const n of g.nodes) {
        t.assert(n.importance >= 0 && n.importance <= 1, "importance bornée 0..1")
        t.assert(/^[A-Z]{2}-\d{4}$/.test(n.code), "code HUD stable")
      }
    })

    await t.check("listing paginé et URI enfant", () => {
      const ok = parseListText("[dir] agent\n[file] memo.md\n(more entries available)")
      t.assertEqual(ok.entries.length, 2)
      t.assert(ok.more, "pied de page pagination")
      t.assertEqual(parseListText("(no entries under rien)").entries.length, 0)
      t.assertEqual(joinChildUri("viking://", "agent"), "viking://agent")
      t.assertEqual(joinChildUri("viking://user", "memo.md"), "viking://user/memo.md")
    })

    await t.check("auth : 401 anonyme, 403 page-seul sur /api/graph", async () => {
      t.assertEqual((await t.fetch("/api/graph")).status, 401)
      t.assertEqual((await t.fetch("/api/graph", { auth: "page" })).status, 403)
    })

    await t.check("graphe sans passerelle configurée : état applicatif 200", async () => {
      const res = await t.fetch("/api/graph", { auth: "owner" })
      t.assertEqual(res.status, 200)
      const body = (await res.json()) as { ok?: boolean; error?: string }
      t.assertEqual(body.ok, false)
      t.assertEqual(body.error, "openviking_unconfigured")
    })

    await t.check("lecture : URI invalide rejetée 400", async () => {
      t.assertEqual((await t.fetch("/api/memory?uri=mauvais", { auth: "owner" })).status, 400)
      t.assertEqual(
        (await t.fetch(`/api/memory?uri=${encodeURIComponent("http://evil/x")}`, { auth: "owner" })).status,
        400,
      )
    })
  },
})

if (import.meta.main) {
  await servePlugin(app)
}
