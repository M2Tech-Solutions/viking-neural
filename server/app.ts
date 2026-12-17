// Code navigateur : chargement des données, HUD, interactions 3D (orbite,
// zoom, pincement), panneau d'inspection avec lecture complète, et boucle de
// rendu. Chemins de fetch relatifs uniquement (« api/graph », jamais
// « /api/... ») — le tableau de bord proxifie la page sous /api/pages/<id>/.

import { createEngine, type Engine, type Palette } from "./net"
import { normalize, type Graph, type GraphNode, type NodeType } from "./graph"

type Payload = { ok: boolean; stale?: boolean; error?: string; graph?: Graph }
type MemoPayload = { ok: boolean; content?: string; error?: string }

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const canvas = el<HTMLCanvasElement>("net")
const overlay = el("overlay")
const overlaySpin = el("overlay-spin")
const overlayMsg = el<HTMLParagraphElement>("overlay-msg")
const retryBtn = el<HTMLButtonElement>("overlay-retry")
const search = el<HTMLInputElement>("search")
const countEl = el("count")
const statsEl = el("hud-stats")
const staleEl = el("stale")
const partialEl = el("partial")
const activityEl = el("activity")
const activityLabel = el("activity-label")
const activityCount = el("activity-count")
const refreshBtn = el<HTMLButtonElement>("refresh")
const panel = el("panel")
const panelBody = el("panel-body")
const panelClose = el<HTMLButtonElement>("panel-close")
const hintEl = el("hint")
const titleMain = el("title-main")
const titleDim = el("title-dim")
const legendEl = el("legend")
const inspectEl = el("inspect")

const STR: Record<string, Record<Key, string>> = {
  fr: {
    title: "Réseau neuronal",
    subtitle: "mémoire OpenViking",
    load: "Interrogation de la mémoire…",
    err: "Mémoire injoignable",
    retry: "Réessayer",
    empty: "Aucune mémoire indexée à la racine OpenViking.",
    unconf: "OpenViking n'est pas configuré sur ce bureau.",
    search: "Rechercher un nœud…",
    nodes: "NŒUDS",
    links: "LIENS",
    matches: "résultat(s)",
    dir: "Dossier",
    file: "Fichier",
    modified: "Modifié :",
    linksOf: "Connexions",
    none: "Aucune.",
    refresh: "Rafraîchir",
    close: "Fermer le panneau",
    inspect: "Inspection",
    legendTree: "Arborescence",
    legendSyn: "Lien sémantique",
    stale: "cache antérieur — serveur injoignable",
    partial: "carte partielle",
    activityOn: "activité",
    ariaCanvas: "Carte interactive tridimensionnelle de la mémoire OpenViking",
    searchLabel: "Rechercher dans la mémoire",
    docTitle: "Mémoire neuronale — OpenViking",
    hint: "Glisser : pivoter · Molette : zoom · 0 : recadrer",
    seeMore: "Voir plus",
    seeLess: "Réduire",
    memoErr: "Lecture impossible.",
    memoEmpty: "(mémoire vide)",
    memoTrunc: "— contenu tronqué (60 000 caractères max)",
    memoOf: "Contenu",
    importance: "Importance",
    tZone: "Zones",
    tDir: "Dossiers",
    tMemory: "Mémoires",
    tPreference: "Préférences",
    tEntity: "Entités",
    tSession: "Sessions",
    tResource: "Ressources",
    tSkill: "Habiletés",
    tFile: "Fichiers",
  },
  en: {
    title: "Neural network",
    subtitle: "OpenViking memory",
    load: "Querying memory…",
    err: "Memory unreachable",
    retry: "Retry",
    empty: "No memory indexed at the OpenViking root.",
    unconf: "OpenViking is not configured on this desktop.",
    search: "Search a node…",
    nodes: "NODES",
    links: "LINKS",
    matches: "match(es)",
    dir: "Folder",
    file: "File",
    modified: "Modified:",
    linksOf: "Connections",
    none: "None.",
    refresh: "Refresh",
    close: "Close panel",
    inspect: "Inspect",
    legendTree: "Hierarchy",
    legendSyn: "Semantic link",
    stale: "stale cache — server unreachable",
    partial: "partial map",
    activityOn: "activity",
    ariaCanvas: "Interactive 3D map of the OpenViking memory",
    searchLabel: "Search the memory",
    docTitle: "Neural memory — OpenViking",
    hint: "Drag: orbit · Wheel: zoom · 0: reset",
    seeMore: "Read more",
    seeLess: "Collapse",
    memoErr: "Could not read.",
    memoEmpty: "(empty memory)",
    memoTrunc: "— content truncated (60 000 character cap)",
    memoOf: "Content",
    importance: "Importance",
    tZone: "Zones",
    tDir: "Folders",
    tMemory: "Memories",
    tPreference: "Preferences",
    tEntity: "Entities",
    tSession: "Sessions",
    tResource: "Resources",
    tSkill: "Skills",
    tFile: "Files",
  },
}
type Key = keyof (typeof STR)["fr"]
const lang = (new URLSearchParams(location.search).get("lang") ?? "").toLowerCase().startsWith("en") ? "en" : "fr"
document.documentElement.lang = lang
const t = (k: Key): string => STR[lang][k] ?? STR.fr[k]

const TYPE_KEYS: { type: NodeType; key: Key }[] = [
  { type: "zone", key: "tZone" },
  { type: "dir", key: "tDir" },
  { type: "memory", key: "tMemory" },
  { type: "preference", key: "tPreference" },
  { type: "entity", key: "tEntity" },
  { type: "resource", key: "tResource" },
  { type: "skill", key: "tSkill" },
  { type: "session", key: "tSession" },
  { type: "file", key: "tFile" },
]
const typeLabel = (type: string): string => {
  const k = TYPE_KEYS.find((x) => x.type === type)?.key
  return k ? t(k) : t("file")
}

const css = getComputedStyle(document.documentElement)
const vec = (name: string, fallback: string): [number, number, number] => {
  const raw = (css.getPropertyValue(name) || fallback).trim().split(/\s+/).map(Number)
  if (raw.length === 3 && raw.every(Number.isFinite)) return raw as [number, number, number]
  return fallback.trim().split(/\s+/).map(Number) as [number, number, number]
}
const PAL: Palette = {
  canvas: vec("--net-canvas", "4 6 11"),
  vignette: vec("--net-vignette", "10 16 30"),
  edge: vec("--net-edge", "235 242 252"),
  synapse: vec("--net-synapse", "56 189 248"),
  node: vec("--net-node", "236 244 255"),
  cyan: vec("--net-cyan", "34 211 238"),
  amber: vec("--net-amber", "251 191 36"),
  sky: vec("--net-sky", "125 211 252"),
  violet: vec("--net-violet", "167 139 250"),
  teal: vec("--net-teal", "45 212 191"),
  slate: vec("--net-slate", "100 116 139"),
  gold: vec("--net-gold", "245 158 11"),
}

let engine: Engine | null = null
let hover: string | null = null
let sel: string | null = null
let matches: Set<string> | null = null
let raf = 0
let nodeIndex = new Map<string, GraphNode>()
let edgeList: Graph["edges"] = []

titleMain.textContent = t("title")
titleDim.textContent = `// ${t("subtitle")}`
inspectEl.textContent = t("inspect")
search.placeholder = t("search")
retryBtn.textContent = t("retry")
refreshBtn.textContent = t("refresh")
hintEl.textContent = t("hint")
panelClose.setAttribute("aria-label", t("close"))
staleEl.textContent = t("stale")
partialEl.textContent = t("partial")
el("activity-on").textContent = t("activityOn")
document.title = t("docTitle")
canvas.setAttribute("aria-label", t("ariaCanvas"))
el("search-label").textContent = t("searchLabel")

// Légende : deux types de liens, puis un point par type de nœud.
const buildLegend = () => {
  legendEl.replaceChildren()
  const mkLine = (cls: string, label: string) => {
    const span = document.createElement("span")
    span.className = "leg"
    const i = document.createElement("i")
    i.className = cls
    const s = document.createElement("span")
    s.textContent = label
    span.append(i, s)
    return span
  }
  const mkDot = (type: string, label: string) => {
    const span = document.createElement("span")
    span.className = "leg"
    const i = document.createElement("i")
    i.className = `dot dot-${type}`
    const s = document.createElement("span")
    s.textContent = label
    span.append(i, s)
    return span
  }
  legendEl.append(mkLine("leg-tree", t("legendTree")), mkLine("leg-syn", t("legendSyn")))
  for (const { type, key } of TYPE_KEYS) legendEl.append(mkDot(type, t(key)))
}
buildLegend()

const fmtDate = (ms: number): string => {
  if (!ms) return "—"
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-CA" : "fr-CA", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms))
  } catch {
    return "—"
  }
}

function linkedOf(id: string): GraphNode[] {
  const out: { n: GraphNode; syn: boolean }[] = []
  const seen = new Set<string>()
  for (const e of edgeList) {
    const other = e.a === id ? e.b : e.b === id ? e.a : null
    if (!other || seen.has(other)) continue
    const n = nodeIndex.get(other)
    if (!n) continue
    seen.add(other)
    out.push({ n, syn: e.kind === "synapse" })
  }
  out.sort((x, y) => Number(y.syn) - Number(x.syn) || x.n.label.localeCompare(y.n.label))
  return out.slice(0, 14).map((o) => o.n)
}

async function loadMemo(id: string, btn: HTMLButtonElement, box: HTMLDivElement) {
  if (!box.hidden) {
    box.hidden = true
    btn.textContent = t("seeMore")
    return
  }
  btn.disabled = true
  try {
    const res = await fetch(`api/memory?uri=${encodeURIComponent(id)}`)
    const data = (await res.json()) as MemoPayload & { truncated?: boolean }
    if (!data.ok) throw new Error(data.error ?? "?")
    box.textContent = (data.content || t("memoEmpty")) + (data.truncated ? `\n\n${t("memoTrunc")}` : "")
    box.hidden = false
    btn.textContent = t("seeLess")
  } catch {
    box.textContent = t("memoErr")
    box.hidden = false
    btn.textContent = t("seeMore")
  } finally {
    btn.disabled = false
  }
}

function renderPanel(node: GraphNode) {
  panelBody.replaceChildren()
  const kind = document.createElement("span")
  kind.className = "chip"
  kind.textContent = typeLabel(node.type)
  const code = document.createElement("div")
  code.className = "code"
  code.textContent = node.code
  const title = document.createElement("h2")
  title.textContent = node.label
  const meta = document.createElement("p")
  meta.className = "meta"
  meta.textContent = `${t("modified")} ${fmtDate(node.mtime)} · ${node.cluster} · ${t("importance")} ${Math.round(node.importance * 100)} %`
  panelBody.append(kind, code, title, meta)
  if (node.snippet) {
    const p = document.createElement("p")
    p.className = "snippet"
    p.textContent = node.snippet
    panelBody.append(p)
  }
  // Lecture complète — réservée aux fichiers (les dossiers n'ont pas de corps).
  if (node.kind === "file") {
    const hMemo = document.createElement("h3")
    hMemo.textContent = t("memoOf")
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "btn memo-btn"
    btn.textContent = t("seeMore")
    const memo = document.createElement("div")
    memo.className = "memo"
    memo.hidden = true
    btn.addEventListener("click", () => void loadMemo(node.id, btn, memo))
    panelBody.append(hMemo, btn, memo)
  }
  const links = linkedOf(node.id)
  const h = document.createElement("h3")
  h.textContent = `${t("linksOf")} (${links.length})`
  panelBody.append(h)
  if (!links.length) {
    const none = document.createElement("p")
    none.className = "meta"
    none.textContent = t("none")
    panelBody.append(none)
  }
  for (const l of links) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "linkbtn"
    const s1 = document.createElement("span")
    s1.textContent = l.label
    const s2 = document.createElement("span")
    s2.className = "code"
    s2.textContent = l.code
    btn.append(s1, s2)
    btn.addEventListener("click", () => select(l.id))
    panelBody.append(btn)
  }
  panel.hidden = false
  panel.focus({ preventScroll: true })
}

function select(id: string) {
  const n = nodeIndex.get(id)
  if (!n || !engine) return
  sel = id
  renderPanel(n)
  engine.focus(id)
}

const clearSel = () => {
  sel = null
  panel.hidden = true
}

function applySearch(value: string) {
  if (!engine) return
  const q = normalize(value.trim())
  if (q.length < 2) {
    matches = null
    countEl.textContent = ""
    return
  }
  matches = new Set()
  for (const n of engine.nodes) {
    if (normalize(`${n.label} ${n.code} ${n.snippet}`).includes(q)) matches.add(n.id)
  }
  countEl.textContent = `${matches.size} ${t("matches")}`
}

const frame = () => {
  if (!engine) return
  engine.tick()
  engine.draw({ hover, sel, matches, time: performance.now(), activity: activeNodes })
  raf = requestAnimationFrame(frame)
}

// Activité en direct : sondage du diff des écritures (4 s), flash ambre sur
// les nœuds touchés, ticker dans le pied de page. Pause quand l'onglet masque.
const activeNodes = new Map<string, number>()
let lastPoll = 0
let activityTimer = 0
async function pollActivity() {
  if (!engine || document.hidden) return
  try {
    const res = await fetch(`api/activity?since=${lastPoll}`)
    if (!res.ok) return
    const data = (await res.json()) as {
      ok: boolean
      events: { uri: string; label: string; at: number }[]
      now: number
    }
    if (!data.ok) return
    lastPoll = data.now
    if (!data.events.length) {
      for (const [id, at] of activeNodes) {
        if (performance.now() - at > 4000) activeNodes.delete(id)
      }
      if (!activeNodes.size) activityEl.hidden = true
      return
    }
    const latest = data.events[0]
    const n = nodeIndex.get(latest.uri)
    activityLabel.textContent = n ? n.label : latest.label
    activityCount.textContent = String(data.events.length)
    activityEl.hidden = false
    for (const ev of data.events) {
      if (nodeIndex.has(ev.uri)) activeNodes.set(ev.uri, performance.now())
    }
    for (const [id, at] of activeNodes) {
      if (performance.now() - at > 4000) activeNodes.delete(id)
    }
  } catch {
    // Sondage silencieux : pas de flash si la passerelle respire mal.
  }
}
document.addEventListener("visibilitychange", () => {
  cancelAnimationFrame(raf)
  if (!document.hidden && engine) raf = requestAnimationFrame(frame)
})

// Orbite au glisser, zoom molette, pincement à deux pointeurs (bidirectionnel).
const pointers = new Map<number, { x: number; y: number }>()
let moved = 0
let pinchDist = 0

const pinchSpan = (): number => {
  const pts = [...pointers.values()]
  return pts.length === 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0
}

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  moved = 0
  if (pointers.size === 2) pinchDist = pinchSpan()
})
canvas.addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId)
  if (prev) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.size === 2) {
      // Pincement : le ratio distance précédente / actuelle pilote le zoom
      // dans les deux sens (écarter les doigts = zoomer).
      const now = pinchSpan()
      if (pinchDist > 4 && now > 4) {
        engine?.zoomBy(Math.max(0.88, Math.min(1.14, pinchDist / now)))
      }
      pinchDist = now
      moved += 8
      return
    }
    const dx = e.clientX - prev.x
    const dy = e.clientY - prev.y
    moved += Math.abs(dx) + Math.abs(dy)
    engine?.orbit(dx, dy)
    return
  }
  if (engine) {
    const rect = canvas.getBoundingClientRect()
    const hit = engine.pick(e.clientX - rect.left, e.clientY - rect.top)
    hover = hit?.id ?? null
    canvas.style.cursor = hit ? "pointer" : "grab"
  }
})
canvas.addEventListener("pointerup", (e) => {
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinchDist = 0
  if (moved < 6 && engine) {
    const rect = canvas.getBoundingClientRect()
    const hit = engine.pick(e.clientX - rect.left, e.clientY - rect.top)
    if (hit) select(hit.id)
    else clearSel()
  }
})
canvas.addEventListener("pointercancel", (e) => {
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinchDist = 0
})
canvas.addEventListener("pointerleave", () => {
  hover = null
})
canvas.addEventListener(
  "wheel",
  (e) => {
    if (!engine) return
    e.preventDefault()
    // Molette vers le haut (deltaY négatif) = rapprocher.
    engine.zoomBy(Math.exp(e.deltaY * 0.0012))
  },
  { passive: false },
)
canvas.addEventListener("dblclick", () => engine?.resetCam())
canvas.addEventListener("keydown", (e) => {
  if (!engine) return
  const step = 30
  const orbits: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  }
  if (orbits[e.key]) {
    engine.orbit(orbits[e.key][0], orbits[e.key][1])
    e.preventDefault()
  } else if (e.key === "+" || e.key === "=") {
    engine.zoomBy(1.2)
    e.preventDefault()
  } else if (e.key === "-") {
    engine.zoomBy(1 / 1.2)
    e.preventDefault()
  } else if (e.key === "0" || e.key === "r" || e.key === "R") {
    engine.resetCam()
    e.preventDefault()
  }
})

search.addEventListener("input", () => applySearch(search.value))
search.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && matches && matches.size && engine) {
    const first = engine.nodes.find((n) => matches?.has(n.id))
    if (first) select(first.id)
  }
})
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    clearSel()
    search.value = ""
    applySearch("")
  }
})

refreshBtn.addEventListener("click", () => void load(true))
// Réessayer force la passerelle : un cache de 10 min ne doit pas masquer
// des mémoires ajoutées entre-temps.
retryBtn.addEventListener("click", () => void load(true))
panelClose.addEventListener("click", clearSel)
window.addEventListener("resize", () => engine?.resize())

function initGraph(graph: Graph) {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false
  engine = createEngine(canvas, graph, PAL, { motion: !reduce })
  engine.resize()
  engine.autoRotate(!reduce)
  nodeIndex = new Map(graph.nodes.map((n) => [n.id, n]))
  edgeList = graph.edges
  panel.hidden = true
  overlay.hidden = true
  const dirs = graph.nodes.filter((n) => n.kind === "dir").length
  const files = graph.nodes.length - dirs
  const pct = graph.nodes.length ? Math.round((files / graph.nodes.length) * 100) : 0
  statsEl.textContent =
    `${t("nodes")} ${graph.nodes.length} · ${t("links")} ${graph.edges.length} · ${pct}% ${t("file")} · ${100 - pct}% ${t("dir")}` +
    (graph.truncated ? ` · ${t("partial")}` : "")
  partialEl.hidden = !graph.truncated
  // Une recherche déjà saisie reste active après un rechargement.
  if (search.value.trim().length >= 2) applySearch(search.value)
  else countEl.textContent = ""
  lastPoll = Date.now()
  window.clearInterval(activityTimer)
  activityTimer = window.setInterval(() => void pollActivity(), 4000)
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(frame)
}

const showOverlay = (msg: string, spinning: boolean, retry: boolean) => {
  overlay.hidden = false
  overlaySpin.hidden = !spinning
  overlayMsg.textContent = msg
  retryBtn.hidden = !retry
}

async function load(refresh: boolean) {
  cancelAnimationFrame(raf)
  engine = null
  sel = null
  hover = null
  matches = null
  panel.hidden = true
  countEl.textContent = ""
  refreshBtn.disabled = true
  retryBtn.disabled = true
  showOverlay(t("load"), true, false)
  try {
    const res = await fetch(`api/graph${refresh ? "?refresh=1" : ""}`)
    if (!res.ok) throw new Error(String(res.status))
    const data = (await res.json()) as Payload
    staleEl.hidden = !data.stale
    if (!data.ok || !data.graph) {
      showOverlay(data.error === "openviking_unconfigured" ? t("unconf") : t("err"), false, true)
      return
    }
    if (!data.graph.nodes.length) {
      showOverlay(t("empty"), false, true)
      return
    }
    initGraph(data.graph)
  } catch {
    showOverlay(t("err"), false, true)
  } finally {
    refreshBtn.disabled = false
    retryBtn.disabled = false
  }
}

void load(false)
