// Code navigateur : chargement des données, HUD, interactions 3D (orbite,
// zoom, pincement), panneau d'inspection avec lecture complète, activité en
// direct par WebSocket, gouverneur d'images et boucle de rendu. Chemins de
// fetch relatifs uniquement (« api/graph », jamais « /api/... ») — le
// tableau de bord proxifie la page sous /api/pages/<id>/.

import { createEngine, type Engine, type Palette } from "./net"
import { normalize, type Graph, type GraphNode, type NodeType } from "./graph"

type Payload = { ok: boolean; stale?: boolean; degraded?: boolean; error?: string; graph?: Graph }
type MemoPayload = { ok: boolean; content?: string; error?: string }
type ActivityMsg = {
  type?: string
  events?: { uri: string; label: string; at: number }[]
  now?: number
}

// Pont de visites guidées du tableau de bord (feature-check obligatoire).
type OpenBotTours = { offer?: (id: string) => unknown }
declare global {
  interface Window {
    openbot?: { tours?: OpenBotTours }
  }
}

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
const degradedEl = el("degraded")
const activityEl = el("activity")
const activityLabel = el("activity-label")
const activityCount = el("activity-count")
const refreshBtn = el<HTMLButtonElement>("refresh")
const helpBtn = el<HTMLButtonElement>("help")
const displayBtn = el<HTMLButtonElement>("display")
const displayPanel = el("display-panel")
const typeChips = el("type-chips")
const panel = el("panel")
const panelBody = el("panel-body")
const panelClose = el<HTMLButtonElement>("panel-close")
const hintEl = el("hint")
const titleMain = el("title-main")
const titleDim = el("title-dim")
const legendEl = el("legend")
const inspectEl = el("inspect")

const FR = {
  title: "Mémoire neuronale",
  subtitle: "réseau OpenViking",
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
  help: "Visite guidée",
  display: "Affichage",
  displayBtn: "Options d'affichage",
  displayPanel: "Options d'affichage",
  labels: "Étiquettes",
  decor: "Décor (étoiles, nébuleuses)",
  pulses: "Impulsions",
  tree: "Arborescence",
  syn: "Liens sémantiques",
  activity: "Activité en direct",
  typesTitle: "Types de nœuds",
  close: "Fermer le panneau",
  inspect: "Inspection",
  legendTree: "Arborescence",
  legendSyn: "Lien sémantique",
  stale: "cache antérieur — serveur injoignable",
  partial: "carte partielle",
  degraded: "structure seule",
  activityOn: "activité",
  ariaCanvas: "Carte interactive tridimensionnelle de la mémoire OpenViking",
  searchLabel: "Rechercher dans la mémoire",
  docTitle: "Mémoire neuronale — OpenViking",
  hint: "Glisser : pivoter · Molette ou pincement : zoom · 0 : recadrer",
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
}
type Key = keyof typeof FR

const EN: Record<Key, string> = {
  title: "Neural memory",
  subtitle: "OpenViking network",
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
  help: "Guided tour",
  display: "Display",
  displayBtn: "Display options",
  displayPanel: "Display options",
  labels: "Labels",
  decor: "Decor (stars, nebulas)",
  pulses: "Pulses",
  tree: "Hierarchy",
  syn: "Semantic links",
  activity: "Live activity",
  typesTitle: "Node types",
  close: "Close panel",
  inspect: "Inspect",
  legendTree: "Hierarchy",
  legendSyn: "Semantic link",
  stale: "stale cache — server unreachable",
  partial: "partial map",
  degraded: "structure only",
  activityOn: "activity",
  ariaCanvas: "Interactive 3D map of the OpenViking memory",
  searchLabel: "Search the memory",
  docTitle: "Neural memory — OpenViking",
  hint: "Drag: orbit · Wheel or pinch: zoom · 0: reset",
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
}

const STR: Record<string, Record<Key, string>> = { fr: FR, en: EN }
const lang = (new URLSearchParams(location.search).get("lang") ?? "").toLowerCase().startsWith("en") ? "en" : "fr"
document.documentElement.lang = lang
const t = (k: Key): string => STR[lang]?.[k] ?? FR[k]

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
  edge: vec("--net-edge", "235  242  252"),
  synapse: vec("--net-synapse", "56 189 248"),
  node: vec("--net-node", "236  244  255"),
  cyan: vec("--net-cyan", "34 211 238"),
  amber: vec("--net-amber", "251 191 36"),
  sky: vec("--net-sky", "125  211  252"),
  violet: vec("--net-violet", "167  139  250"),
  teal: vec("--net-teal", "45 212 191"),
  slate: vec("--net-slate", "100  116  139"),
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
helpBtn.textContent = t("help")
displayBtn.textContent = t("display")
displayBtn.setAttribute("aria-label", t("displayBtn"))
displayPanel.setAttribute("aria-label", t("displayPanel"))
el("dp-types").textContent = t("typesTitle")
for (const id of ["sw-labels", "sw-decor", "sw-pulses", "sw-tree", "sw-syn", "sw-activity"]) {
  const cb = el<HTMLInputElement>(id)
  const span = cb.nextElementSibling as HTMLElement | null
  const key = (id.replace("sw-", "") as Key)
  if (span) span.textContent = t(key)
}
hintEl.textContent = t("hint")
panelClose.setAttribute("aria-label", t("close"))
staleEl.textContent = t("stale")
partialEl.textContent = t("partial")
degradedEl.textContent = t("degraded")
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
    // Les connexions vers des types masqués ne sont pas listées : cliquer
    // une connexion invisible serait perturbant.
    if (!typeOn.has(n.type)) continue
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
    if (!res.ok) throw new Error(String(res.status))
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
  // Un nœud masqué par le panneau d'affichage n'est pas sélectionnable.
  if (!typeOn.has(n.type)) return
  sel = id
  selChangedAt = performance.now()
  renderPanel(n)
  engine.focus(id)
}

const clearSel = () => {
  if (sel) selChangedAt = performance.now()
  sel = null
  if (!panel.hidden) {
    panel.hidden = true
    // Restituer le focus au canevas (le panneau l'avait pris à l'ouverture).
    canvas.focus({ preventScroll: true })
  }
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
    // Les nœuds masqués par le panneau d'affichage sont exclus de la
    // recherche : le compteur et les allumages ne portent que le visible.
    if (!typeOn.has(n.type)) continue
    if (normalize(`${n.label} ${n.code} ${n.snippet}`).includes(q)) matches.add(n.id)
  }
  countEl.textContent = `${matches.size} ${t("matches")}`
}

// Gouverneur d'images : 60 i/s quand quelque chose bouge (physique, caméra,
// flash d'activité, interaction, sélection récente), ~30 i/s au repos — le
// nuage settled ne change plus, inutile de payer deux fois le coût.
const IDLE_INTERVAL_MS = 33
// Activité vide partagée quand le filtre « Activité en direct » est coupé
// (aucune allocation par trame).
const EMPTY_ACTIVITY: Map<string, number> = new Map()
// « Réduire les animations » : les flashs deviennent un changement de couleur
// statique — pas besoin du rythme soutenu.
const REDUCED = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false
let lastFrame = 0
let selChangedAt = 0
let lastInteraction = 0

const frame = (now?: number) => {
  raf = requestAnimationFrame(frame)
  if (!engine) return
  const time = now ?? performance.now()
  engine.tick(time)
  let flashActive = false
  if (!REDUCED && view.activity) {
    for (const at of activeNodes.values()) {
      if (time - at < 3500) {
        flashActive = true
        break
      }
    }
  }
  const busy =
    engine.isPhysicsActive() ||
    flashActive ||
    time - selChangedAt < 1800 ||
    time - lastInteraction < 400
  if (!busy && time - lastFrame < IDLE_INTERVAL_MS) return
  lastFrame = time
  engine.draw({
    hover,
    sel,
    matches,
    time,
    activity: view.activity ? activeNodes : EMPTY_ACTIVITY,
    view: { labels: view.labels, decor: view.decor, pulses: view.pulses, tree: view.tree, syn: view.syn, types: typeOn },
  })
}

// Activité en direct : WebSocket poussé par le serveur (plus de sondage HTTP
// — v0.3.0 martelait la passerelle d'une marche complète toutes les ~4 s).
// Reconnexion à backoff exponentiel borné + gigue ; socket fermé quand
// l'onglet est masqué, rouvert au retour.
const activeNodes = new Map<string, number>()
const seenEvents = new Set<string>()
let lastSeenEventAt = 0
let firstActivityMsg = true
let ws: WebSocket | null = null
let wsAttempts = 0
let wsTimer = 0

const pruneActivity = (now: number) => {
  for (const [id, at] of activeNodes) {
    if (now - at > 4000) activeNodes.delete(id)
  }
}

const handleActivity = (raw: unknown) => {
  if (typeof raw !== "string") return
  let msg: ActivityMsg
  try {
    msg = JSON.parse(raw) as ActivityMsg
  } catch {
    return
  }
  if (msg.type !== "activity" || !Array.isArray(msg.events)) return
  // Horodatage de référence = horloge du SERVEUR (premier message) : un
  // client d'avance sur l'hôte ne supprime pas les flashs d'activité.
  if (firstActivityMsg) {
    firstActivityMsg = false
    lastSeenEventAt = typeof msg.now === "number" ? msg.now : 0
  }
  const latest = msg.events[0]
  if (latest) {
    const n = nodeIndex.get(latest.uri)
    activityLabel.textContent = n ? n.label : latest.label
    activityCount.textContent = String(msg.events.length)
    activityEl.hidden = false
  }
  const now = performance.now()
  for (const ev of msg.events) {
    const key = `${ev.uri}@${ev.at}`
    if (ev.at <= lastSeenEventAt || seenEvents.has(key)) continue
    seenEvents.add(key)
    if (nodeIndex.has(ev.uri)) activeNodes.set(ev.uri, now)
  }
  if (seenEvents.size > 2000) {
    seenEvents.clear()
    for (const ev of msg.events) seenEvents.add(`${ev.uri}@${ev.at}`)
  }
  pruneActivity(now)
}

const scheduleReconnect = () => {
  if (wsTimer || document.hidden) return
  wsAttempts++
  const base = Math.min(30_000, 1000 * 2 ** Math.min(wsAttempts - 1, 5))
  const delay = base * (0.8 + 0.4 * Math.random()) // gigue bornée
  wsTimer = window.setTimeout(() => {
    wsTimer = 0
    wsConnect()
  }, delay)
}

function wsConnect() {
  if (ws || document.hidden) return
  const url = new URL("api/ws", document.baseURI)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  let sock: WebSocket
  try {
    sock = new WebSocket(url)
  } catch {
    scheduleReconnect()
    return
  }
  ws = sock
  sock.onopen = () => {
    wsAttempts = 0
  }
  sock.onmessage = (ev) => handleActivity(ev.data)
  sock.onerror = () => {
    // onclose suit ; aucune action ici (pas de boucle serrée).
  }
  sock.onclose = () => {
    if (ws === sock) ws = null
    scheduleReconnect()
  }
}

const wsDisconnect = () => {
  if (wsTimer) {
    window.clearTimeout(wsTimer)
    wsTimer = 0
  }
  const sock = ws
  ws = null
  if (sock) {
    sock.onclose = null
    try {
      sock.close()
    } catch {
      // déjà fermé
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    wsDisconnect()
    cancelAnimationFrame(raf)
  } else {
    if (view.activity) wsConnect()
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(frame)
  }
})

// Orbite au glisser, zoom molette, pincement à deux pointeurs (bidirectionnel).
const pointers = new Map<number, { x: number; y: number }>()
let moved = 0
let pinchDist = 0

const pinchSpan = (): number => {
  const [p1, p2] = [...pointers.values()]
  return p1 && p2 ? Math.hypot(p1.x - p2.x, p1.y - p2.y) : 0
}

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  moved = 0
  lastInteraction = performance.now()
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
        lastInteraction = performance.now()
      }
      pinchDist = now
      moved += 8
      return
    }
    const dx = e.clientX - prev.x
    const dy = e.clientY - prev.y
    moved += Math.abs(dx) + Math.abs(dy)
    engine?.orbit(dx, dy)
    lastInteraction = performance.now()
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
    lastInteraction = performance.now()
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
  const o = orbits[e.key]
  if (o) {
    engine.orbit(o[0], o[1])
    lastInteraction = performance.now()
    e.preventDefault()
  } else if (e.key === "+" || e.key === "=") {
    engine.zoomBy(1.2)
    lastInteraction = performance.now()
    e.preventDefault()
  } else if (e.key === "-") {
    engine.zoomBy(1 / 1.2)
    lastInteraction = performance.now()
    e.preventDefault()
  } else if (e.key === "0" || e.key === "r" || e.key === "R") {
    engine.resetCam()
    lastInteraction = performance.now()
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
    // Le panneau d'affichage se ferme avec le reste (Échap = tout replier).
    if (!displayPanel.hidden) {
      displayPanel.hidden = true
      displayBtn.setAttribute("aria-expanded", "false")
    }
  }
})

refreshBtn.addEventListener("click", () => void load(true))
// Réessayer force la passerelle : un cache de 10 min ne doit pas masquer
// des mémoires ajoutées entre-temps.
retryBtn.addEventListener("click", () => void load(true))
panelClose.addEventListener("click", clearSel)
window.addEventListener("resize", () => engine?.resize())

// Visite guidée : bouton de relecture, feature-check (masqué sans pont).
if (typeof window.openbot?.tours?.offer === "function") {
  helpBtn.hidden = false
  helpBtn.addEventListener("click", () => {
    try {
      void window.openbot?.tours?.offer?.("neural-tour")
    } catch {
      // pont indisponible : bouton sans effet, aucune erreur
    }
  })
} else {
  helpBtn.hidden = true
}

// Panneau « Affichage » : filtres du rendu partagés par référence avec le
// moteur (le Set de types est lu à chaque trame).
const view: { labels: boolean; decor: boolean; pulses: boolean; tree: boolean; syn: boolean; activity: boolean } = {
  labels: true,
  decor: true,
  pulses: true,
  tree: true,
  syn: true,
  activity: true,
}
const typeOn = new Set<NodeType>(TYPE_KEYS.map((t) => t.type))

const buildTypeChips = () => {
  typeChips.replaceChildren()
  for (const { type, key } of TYPE_KEYS) {
    const lab = document.createElement("label")
    lab.className = "chip-sw"
    const cb = document.createElement("input")
    cb.type = "checkbox"
    cb.checked = true
    const dot = document.createElement("i")
    dot.className = `dot dot-${type}`
    const sp = document.createElement("span")
    sp.textContent = t(key)
    lab.append(cb, dot, sp)
    cb.addEventListener("change", () => {
      if (cb.checked) typeOn.add(type)
      else {
        typeOn.delete(type)
        // La sélection d'un type devenu masqué se ferme.
        if (sel && nodeIndex.get(sel)?.type === type) clearSel()
      }
    })
    typeChips.append(lab)
  }
}
buildTypeChips()

const bindSwitch = (id: string, key: "labels" | "decor" | "pulses" | "tree" | "syn" | "activity") => {
  const cb = el<HTMLInputElement>(id)
  cb.addEventListener("change", () => {
    view[key] = cb.checked
    if (key === "activity") {
      if (!view.activity) {
        // Couper l'activité : socket fermé (plus de marches passerelle) et
        // flashs effacés.
        wsDisconnect()
        for (const id of [...activeNodes.keys()]) activeNodes.delete(id)
        activityEl.hidden = true
      } else {
        wsConnect()
      }
    }
  })
}
bindSwitch("sw-labels", "labels")
bindSwitch("sw-decor", "decor")
bindSwitch("sw-pulses", "pulses")
bindSwitch("sw-tree", "tree")
bindSwitch("sw-syn", "syn")
bindSwitch("sw-activity", "activity")

displayBtn.addEventListener("click", () => {
  const open = displayPanel.hidden
  displayPanel.hidden = !open
  displayBtn.setAttribute("aria-expanded", String(open))
})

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
  // Les écritures antérieures au chargement ne déclenchent pas de flash :
  // l'horodatage de référence vient du premier message du serveur.
  lastSeenEventAt = 0
  firstActivityMsg = true
  // Le filtre « Activité en direct » décide : un rafraîchissement ne doit
  // pas reconnecter le socket quand l'utilisateur l'a coupé.
  if (view.activity) wsConnect()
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
    // Mode dégradé (passerelle sans métadonnées d'arbre) : badge dédié.
    degradedEl.hidden = !data.degraded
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
