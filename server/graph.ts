// Construction pure du graphe à partir d'un listing d'arborescence OpenViking.
// Aucun DOM, aucun réseau — entièrement testable hors ligne.
// Importé par la chaîne UI (app.ts, net.ts) et embarqué dans le bundle du
// tableau de bord. L'entrée serveur (server/server.ts) garde une COPIE
// contractuelle de ce module : une installation figée renomme les fichiers de
// payload et ne résout aucun import relatif depuis l'entrée serveur. Toute
// modification doit être répercutée dans les deux copies.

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
