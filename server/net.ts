// Moteur de rendu « réseau neuronal » 3D : disposition par forces
// tridimensionnelle déterministe, caméra orbitale (lacet / tangence /
// distance) et projection perspective sur canvas 2D — tri par profondeur,
// lueurs, codes HUD. Aucune dépendance externe.
//
// v0.4.0 — performance : projections en tableaux typés indexés (plus de Map
// par chaîne ni d'allocation par trame), sprites de lueur pré-rendus (plus
// de shadowBlur par nœud, l'opération canvas la plus coûteuse), dégradés
// (vignette, nébuleuses) mis en cache, arêtes tracées par lots de paliers
// d'alpha, étoiles par lots, bornes recalculées seulement pendant la
// physique, auto-rotation dépendante du temps. Le gouverneur d'images vit
// dans app.ts et s'appuie sur isPhysicsActive().
import { hash32, type Graph, type GraphNode } from "./graph"

export type EngineNode = GraphNode & {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  hx: number
  hy: number
  hz: number
}

export type Palette = {
  canvas: [number, number, number]
  vignette: [number, number, number]
  edge: [number, number, number]
  synapse: [number, number, number]
  node: [number, number, number]
  cyan: [number, number, number]
  amber: [number, number, number]
  sky: [number, number, number]
  violet: [number, number, number]
  teal: [number, number, number]
  slate: [number, number, number]
  gold: [number, number, number]
}

/** Couleur de chaque type de nœud — même famille de teintes sur fond sombre. */
const TYPE_COLOR: Record<string, keyof Palette> = {
  zone: "cyan",
  dir: "sky",
  memory: "node",
  preference: "amber",
  entity: "violet",
  session: "slate",
  resource: "teal",
  skill: "gold",
  file: "node",
}

/** Filtres d'affichage pilotés par le panneau « Affichage » de app.ts.
 * Tout est optionnel : absent = tout affiché (comportement par défaut). */
export type ViewFilter = {
  /** Étiquettes des nœuds dans le visuel. */
  labels: boolean
  /** Décor : étoiles et nébuleuses. */
  decor: boolean
  /** Impulsions d'énergie sur les liens. */
  pulses: boolean
  /** Liens d'arborescence. */
  tree: boolean
  /** Liens sémantiques (synapses). */
  syn: boolean
  /** Types de nœuds visibles. */
  types: Set<string>
}

export type DrawState = {
  hover: string | null
  sel: string | null
  /** null = aucune recherche active ; sinon l'ensemble des nœuds correspondants. */
  matches: Set<string> | null
  time: number
  /** Nœuds touchés par l'activité en direct : id → instant d'activation (ms). */
  activity: Map<string, number>
  /** Filtres d'affichage (absent = tout afficher). */
  view?: ViewFilter
}

export type Engine = {
  nodes: EngineNode[]
  resize(): void
  /** dt optionnel (ms) pour une dérive auto-rotation dépendante du temps. */
  tick(now?: number): void
  draw(s: DrawState): void
  pick(px: number, py: number): EngineNode | null
  orbit(dx: number, dy: number): void
  zoomBy(factor: number): void
  resetCam(): void
  focus(id: string): void
  autoRotate(on: boolean): void
  /** Physique ou caméra en mouvement (le gouverneur d'images d'app.ts). */
  isPhysicsActive(): boolean
}

const DIST_MIN = 260
const DIST_MAX = 4500
const PITCH_MAX = 1.35
const FOCAL = 700

const CAM_DEFAULT = { yaw: 0.6, pitch: 0.35 }

const rgba = (c: [number, number, number], a: number): string =>
  `rgba(${c[0]},${c[1]},${c[2]},${a})`

export function createEngine(
  canvas: HTMLCanvasElement,
  graph: Graph,
  pal: Palette,
  opts: { motion: boolean } = { motion: true },
): Engine {
  // « Réduire les animations » : les effets continus (impulsions,
  // scintillement, ondulations, onde d'activité) s'effacent — les couleurs
  // restent, seule la motion disparaît.
  const motion = opts.motion !== false
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("canvas_2d_indisponible")

  const clusterNames = graph.clusters.map((c) => c.name)
  const ids = new Set(graph.nodes.map((n) => n.id))

  // Placement initial déterministe : coquilles SPHÉRIQUES dont le rayon est
  // NORMALISÉ par la profondeur maximale observée puis ÉPAISI (0,7r–1,3r) —
  // un arbre dont les profondeurs se concentrent sur une valeur produit sinon
  // une coquille CREUSE, qui se lit comme une demi-sphère (la paroi proche
  // sature, la paroi lointaine reste pâle). Chaque zone occupe un segment
  // d'azimut proportionnel (parts d'orange couvrant les 360°).
  let maxDepth = 1
  for (const n of graph.nodes) if (n.depth > maxDepth) maxDepth = n.depth
  const C = Math.max(1, clusterNames.length)
  const nodes: EngineNode[] = graph.nodes.map((n) => {
    const h = hash32(n.id)
    const ci = Math.max(0, clusterNames.indexOf(n.cluster))
    const base = (ci / C) * Math.PI * 2
    const slice = ((Math.PI * 2) / C) * 0.92
    const sector = base + (((h >>> 7) % 1000) / 1000 - 0.5) * slice
    const th = sector
    const cph = (((h >>> 11) % 2000) / 1000) - 1
    const sph = Math.sqrt(Math.max(0, 1 - cph * cph))
    // Rayon VOLUMÉTRIQUE : répartition en racine cubique (densité uniforme
    // dans la boule) bornée par la coquille de profondeur — une boule pleine
    // se projette avec un cœur lumineux et un contour régulier ; toute
    // concentration vers la paroi (coquille) se lit comme un croissant.
    const shell = 90 + (n.depth / maxDepth) * 380
    const ring = shell * (0.15 + 0.85 * Math.cbrt((((h >>> 17) % 1000) / 1000)))
    const hx = Math.cos(th) * sph * ring
    const hz = Math.sin(th) * sph * ring
    const hy = cph * ring * 0.95
    return {
      ...n,
      x: hx + (h % 40) - 20,
      y: hy + ((h >>> 13) % 40) - 20,
      z: hz + ((h >>> 23) % 40) - 20,
      vx: 0,
      vy: 0,
      vz: 0,
      hx,
      hy,
      hz,
    }
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))
  // Index id → position (les boucles chaudes travaillent par indice, jamais
  // par clé de chaîne).
  const indexOf = new Map<string, number>()
  nodes.forEach((n, i) => indexOf.set(n.id, i))

  const edges = graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b) && e.a !== e.b)
  // Arêtes pré-indéxées pour la physique et le rendu.
  const edgeIdx: { ia: number; ib: number; kind: "tree" | "synapse" }[] = []
  for (const e of edges) {
    const ia = indexOf.get(e.a)
    const ib = indexOf.get(e.b)
    if (ia === undefined || ib === undefined) continue
    edgeIdx.push({ ia, ib, kind: e.kind })
  }

  // Projections écran (CSS px) en tableaux typés — ramassage de clic, arêtes,
  // impulsions et étiquettes lisent ici, zéro Map par trame. Les valeurs sont
  // RELATIVES au centre de la vue (view.x/.y les ramènent en CSS absolu).
  const N = nodes.length
  const px = new Float32Array(N)
  const py = new Float32Array(N)
  const ps = new Float32Array(N)
  const pd = new Float32Array(N)
  const view = { x: 0, y: 0 }
  // Filtres d'affichage de la dernière trame dessinée (le ramassage de clic
  // et le survol les relisent entre les trames).
  let curView: ViewFilter | undefined

  // Champ d'étoiles en parallaxe : sphère lointaine, scintillement déterministe.
  const stars = Array.from({ length: 140 }, (_, i) => {
    const h = hash32(`star-${i}`)
    const th = ((h % 3600) / 3600) * Math.PI * 2
    const ph = (((h >>> 9) % 1800) / 1800) * Math.PI - Math.PI / 2
    const r = 2400 + ((h >>> 17) % 900)
    return {
      x: Math.cos(th) * Math.cos(ph) * r,
      y: Math.sin(ph) * r,
      z: Math.sin(th) * Math.cos(ph) * r,
      tw: (h >>> 23) % 628,
    }
  })

  // Impulsions d'énergie voyageant le long des arêtes : toutes les synapses +
  // un échantillon d'arêtes d'arborescence.
  const pulses: { ia: number; ib: number; kind: "tree" | "synapse"; phase: number; speed: number }[] = []
  {
    let treeSeen = 0
    for (const e of edgeIdx) {
      if (e.kind === "synapse") {
        pulses.push({
          ia: e.ia,
          ib: e.ib,
          kind: e.kind,
          phase: hash32(`${e.ia}:${e.ib}`) % 1000,
          speed: 0.6 + (hash32(`s${e.ib}`) % 5) * 0.12,
        })
      } else if (treeSeen++ % 6 === 0) {
        pulses.push({
          ia: e.ia,
          ib: e.ib,
          kind: e.kind,
          phase: hash32(`t${e.ib}:${e.ia}`) % 1000,
          speed: 0.5 + (hash32(`t${e.ia}`) % 5) * 0.1,
        })
      }
    }
  }

  // Teinte de nébuleuse par zone (les 4 plus grosses zones seulement).
  const CLUSTER_TINTS: (keyof Palette)[] = ["cyan", "violet", "teal", "synapse"]

  // Sprites de lueur pré-rendus (une image par couleur) — remplace
  // shadowBlur par nœud par un drawImage, ordre de grandeur moins coûteux.
  const sprites = new Map<keyof Palette, HTMLCanvasElement>()
  const spriteOf = (key: keyof Palette): HTMLCanvasElement => {
    const cached = sprites.get(key)
    if (cached) return cached
    const size = 64
    const c = document.createElement("canvas")
    c.width = size
    c.height = size
    const g2 = c.getContext("2d")
    const col = pal[key]
    if (g2 && col) {
      const grad = g2.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
      grad.addColorStop(0, rgba(col, 0.85))
      grad.addColorStop(0.3, rgba(col, 0.35))
      grad.addColorStop(1, rgba(col, 0))
      g2.fillStyle = grad
      g2.fillRect(0, 0, size, size)
    }
    sprites.set(key, c)
    return c
  }

  // Caméra orbitale centrée sur le CENTROÏDE du réseau (pas l'origine du
  // monde) : pivoter fait tourner le nuage sur place. Auto-cadrage : la
  // distance de repos dépend du rayon réel du nuage.
  const cam = { yaw: CAM_DEFAULT.yaw, pitch: CAM_DEFAULT.pitch, dist: 720 }
  const centroid = { x: 0, y: 0, z: 0 }
  let fitRadius = 700
  const recomputeBounds = () => {
    if (!nodes.length) return
    let sx = 0
    let sy = 0
    let sz = 0
    for (const n of nodes) {
      sx += n.x
      sy += n.y
      sz += n.z
    }
    centroid.x = sx / nodes.length
    centroid.y = sy / nodes.length
    centroid.z = sz / nodes.length
    // Rayon de cadrage robuste : percentile 90 (les nœuds orphelins lointains
    // ne repoussent pas la caméra au-delà du noyau dense).
    const dists = nodes
      .map((n) => Math.hypot(n.x - centroid.x, n.y - centroid.y, n.z - centroid.z))
      .sort((a, b) => a - b)
    const p90 = dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.9))] ?? 220
    fitRadius = Math.max(220, p90 * 1.15)
  }
  recomputeBounds()
  cam.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, fitRadius * 2.4))

  let camTarget: { yaw: number; pitch: number; dist: number } | null = null
  let auto = opts.motion
  let lastInput = 0
  let lastTickAt = 0
  let dpr = 1
  let frameCount = 0

  // Vignette mise en cache (recréée au resize seulement).
  let vignette: CanvasGradient | null = null

  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
    vignette = null
    nebulaCache = []
  }

  // Au-delà de 800 nœuds, la physique est figée (le placement initial reste lisible).
  const simulate = nodes.length <= 800
  // Déjà au repos si la physique ne tourne pas : les bornes n'y bougeront plus.
  let settled = !simulate
  let calm = 0

  const wrapDelta = (from: number, to: number): number => {
    let d = (to - from) % (Math.PI * 2)
    if (d > Math.PI) d -= Math.PI * 2
    if (d < -Math.PI) d += Math.PI * 2
    return d
  }

  const tick = (now?: number) => {
    const dt = lastTickAt && now ? Math.min(100, Math.max(0, now - lastTickAt)) : 16.7
    if (now) lastTickAt = now
    frameCount++
    if (camTarget) {
      cam.yaw += wrapDelta(cam.yaw, camTarget.yaw) * 0.09
      cam.pitch += (camTarget.pitch - cam.pitch) * 0.09
      cam.dist += (camTarget.dist - cam.dist) * 0.09
      if (
        Math.abs(wrapDelta(cam.yaw, camTarget.yaw)) < 0.005 &&
        Math.abs(camTarget.pitch - cam.pitch) < 0.005 &&
        Math.abs(camTarget.dist - cam.dist) < 2
      ) {
        cam.yaw = camTarget.yaw
        cam.pitch = camTarget.pitch
        cam.dist = camTarget.dist
        camTarget = null
      }
    } else if (auto && performance.now() - lastInput > 6000) {
      // Dérive lente quand personne ne navigue (désactivée si mouvement réduit).
      // Dépendante du temps : la vitesse ne change pas avec le gouverneur d'images.
      cam.yaw += 0.0016 * (dt / 16.7)
    }
    if (!simulate || settled) return

    const REP = 18000
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]
      if (!a) continue
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]
        if (!b) continue
        let dx = b.x - a.x
        let dy = b.y - a.y
        let dz = b.z - a.z
        let d2 = dx * dx + dy * dy + dz * dz
        if (d2 < 60) {
          // Nœuds confondus : écart déterministe (i < j, donc non nul).
          dx = (i - j) * 0.6 + 0.4
          dy = 0.3
          dz = 0.2
          d2 = 60
        }
        const f = Math.min(3, REP / d2) * 0.012
        const d = Math.sqrt(d2)
        const ux = dx / (d || 1)
        const uy = dy / (d || 1)
        const uz = dz / (d || 1)
        a.vx -= ux * f
        a.vy -= uy * f
        a.vz -= uz * f
        b.vx += ux * f
        b.vy += uy * f
        b.vz += uz * f
      }
    }
    for (const e of edgeIdx) {
      const a = nodes[e.ia]
      const b = nodes[e.ib]
      if (!a || !b) continue
      const rest = e.kind === "tree" ? 110 : 170
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dz = b.z - a.z
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
      const f = (d - rest) * (e.kind === "tree" ? 0.004 : 0.0025)
      const ux = dx / d
      const uy = dy / d
      const uz = dz / d
      a.vx += ux * f
      a.vy += uy * f
      a.vz += uz * f
      b.vx -= ux * f
      b.vy -= uy * f
      b.vz -= uz * f
    }
    for (const n of nodes) {
      n.vx += (n.hx - n.x) * 0.004
      n.vy += (n.hy - n.y) * 0.004
      n.vz += (n.hz - n.z) * 0.004
      n.vx *= 0.85
      n.vy *= 0.85
      n.vz *= 0.85
      n.x += n.vx
      n.y += n.vy
      n.z += n.vz
    }
    // Somme des vitesses sous un seuil pendant 30 frames consécutives → repos.
    let total = 0
    for (const n of nodes) total += Math.abs(n.vx) + Math.abs(n.vy) + Math.abs(n.vz)
    if (total < 0.05 * nodes.length) {
      calm++
      if (calm > 30) settled = true
    } else {
      calm = 0
    }
    // Bornes : recalculées seulement pendant la physique (toutes les 30 frames).
    if (frameCount % 30 === 0) recomputeBounds()
  }

  // Projection perspective centrée sur le centroïde : rotation lacet (Y) puis
  // tangence (X), échelle f/Z — résultat écrit dans les tableaux typés.
  const projectInto = (i: number, x: number, y: number, z: number) => {
    const lx = x - centroid.x
    const ly = y - centroid.y
    const lz = z - centroid.z
    const cy = Math.cos(cam.yaw)
    const sy = Math.sin(cam.yaw)
    const X = lx * cy - lz * sy
    const Z1 = lx * sy + lz * cy
    const cp = Math.cos(cam.pitch)
    const sp = Math.sin(cam.pitch)
    const Y = ly * cp - Z1 * sp
    const Z2 = ly * sp + Z1 * cp + cam.dist
    const s = FOCAL / Math.max(120, Z2)
    px[i] = X * s
    py[i] = Y * s
    ps[i] = s
    pd[i] = Z2
  }

  // Ondulation à la sélection : un anneau se propage du nœud choisi.
  let lastSel: string | null = null
  let selAt = 0

  // Tampon d'ordre du peintre, rempli et trié en place à chaque trame.
  const order: number[] = nodes.map((_, i) => i)

  // Nébuleuses : dégradés mis en cache, recalculés au plus toutes les 20
  // trames pendant la physique, puis figés au repos.
  type Nebula = { x: number; y: number; rad: number; grad: CanvasGradient }
  let nebulaCache: Nebula[] = []

  const buildNebulas = (cx: number, cy: number) => {
    const acc = new Map<string, { x: number; y: number; z: number; n: number }>()
    for (const n of nodes) {
      const a = acc.get(n.cluster) ?? { x: 0, y: 0, z: 0, n: 0 }
      a.x += n.x
      a.y += n.y
      a.z += n.z
      a.n++
      acc.set(n.cluster, a)
    }
    const out: Nebula[] = []
    graph.clusters
      .filter((c) => acc.has(c.name))
      .slice(0, 4)
      .forEach((c, i) => {
        const a = acc.get(c.name)
        if (!a) return
        const p = projectIntoCache(a.x / a.n, a.y / a.n, a.z / a.n)
        const tintKey = CLUSTER_TINTS[i % CLUSTER_TINTS.length] ?? "cyan"
        const tint = pal[tintKey] ?? pal.cyan
        const rad = Math.max(40, fitRadius * 1.15 * p.s)
        const g = ctx.createRadialGradient(cx + p.x, cy + p.y, 0, cx + p.x, cy + p.y, rad)
        g.addColorStop(0, rgba(tint, 0.055))
        g.addColorStop(1, rgba(tint, 0))
        out.push({ x: cx + p.x - rad, y: cy + p.y - rad, rad: rad * 2, grad: g })
      })
    nebulaCache = out
  }

  // Projection ponctuelle sans écrire les tableaux (nébuleuses, étoiles).
  const projectCache = { x: 0, y: 0, s: 0, depth: 0 }
  const projectIntoCache = (x: number, y: number, z: number) => {
    const lx = x - centroid.x
    const ly = y - centroid.y
    const lz = z - centroid.z
    const cy = Math.cos(cam.yaw)
    const sy = Math.sin(cam.yaw)
    const X = lx * cy - lz * sy
    const Z1 = lx * sy + lz * cy
    const cp = Math.cos(cam.pitch)
    const sp = Math.sin(cam.pitch)
    const Y = ly * cp - Z1 * sp
    const Z2 = ly * sp + Z1 * cp + cam.dist
    const s = FOCAL / Math.max(120, Z2)
    projectCache.x = X * s
    projectCache.y = Y * s
    projectCache.s = s
    projectCache.depth = Z2
    return projectCache
  }

  const draw = (st: DrawState) => {
    const v = st.view
    const okType = (n: GraphNode | undefined): boolean => !!n && (!v || v.types.has(n.type))
    curView = v
    const w = canvas.width
    const h = canvas.height
    const cx = w / (2 * dpr)
    const cy = h / (2 * dpr)
    view.x = cx
    view.y = cy
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = rgba(pal.canvas, 1)
    ctx.fillRect(0, 0, cx * 2, cy * 2)
    if (!vignette) {
      const grad = ctx.createRadialGradient(cx, cy, Math.min(cx, cy) * 0.2, cx, cy, Math.max(cx, cy) * 0.8)
      grad.addColorStop(0, rgba(pal.vignette, 0))
      grad.addColorStop(1, rgba(pal.vignette, 0.85))
      vignette = grad
    }
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, cx * 2, cy * 2)

    // Couche lumineuse : étoiles, nébuleuses, arêtes, impulsions et nœuds
    // s'additionnent (composite « lighter ») — les chevauchements brillent.
    ctx.globalCompositeOperation = "lighter"

    // Étoiles en parallaxe (décor désactivable) : un lot de rectangles par
    // palier de scintillement (4 remplissages au lieu de 140 changements).
    if (!v || v.decor) {
      const buckets: Path2D[] = [new Path2D(), new Path2D(), new Path2D(), new Path2D()]
      for (const star of stars) {
        const p = projectIntoCache(star.x, star.y, star.z)
        if (p.depth < 50) continue
        const tw = motion ? 0.35 + 0.3 * Math.sin(st.time / 900 + star.tw) : 0.5
        const a = tw * Math.min(1, p.s)
        const bi = Math.min(3, Math.max(0, Math.floor(a * 4)))
        buckets[bi]?.rect(cx + p.x, cy + p.y, 1, 1)
      }
      buckets.forEach((b, i) => {
        ctx.fillStyle = rgba(pal.edge, 0.15 + i * 0.15)
        ctx.fill(b)
      })
    }

    // Nébuleuses (décor désactivable) : halo très subtil autour des centres
    // des grosses zones (dégradés recréés au plus toutes les 20 trames).
    if (!v || v.decor) {
      if (!nebulaCache.length || (!settled && frameCount % 20 === 0)) {
        buildNebulas(cx, cy)
      }
      for (const neb of nebulaCache) {
        ctx.fillStyle = neb.grad
        ctx.fillRect(neb.x, neb.y, neb.rad, neb.rad)
      }
    }

    // Projection de tous les nœuds dans les tableaux typés.
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      if (n) projectInto(i, n.x, n.y, n.z)
    }

    const focusId = st.sel ?? st.hover
    const q = st.matches

    // Arêtes par lots : un Path2D par palier d'alpha (0.05) × couleur —
    // quelques strokes par trame au lieu d'un par arête. La couleur découle
    // du type d'arête et du flash d'activité (ambre).
    {
      const buckets = new Map<string, Path2D>()
      const ACT_MS = 3500
      for (const e of edgeIdx) {
        // Filtres d'affichage : types de liens et nœuds masqués.
        if (v) {
          if (e.kind === "tree" && !v.tree) continue
          if (e.kind === "synapse" && !v.syn) continue
        }
        const na = nodes[e.ia]
        const nb = nodes[e.ib]
        if (!okType(na) || !okType(nb)) continue
        const paS = ps[e.ia]
        const pbS = ps[e.ib]
        if (paS === undefined || pbS === undefined) continue
        const idA = nodes[e.ia]?.id ?? ""
        const idB = nodes[e.ib]?.id ?? ""
        const actA = st.activity.get(idA)
        const actB = st.activity.get(idB)
        const actHit =
          (actA !== undefined && st.time - actA < ACT_MS) ||
          (actB !== undefined && st.time - actB < ACT_MS)
        const active = focusId === idA || focusId === idB || actHit
        const searched = q ? q.has(idA) || q.has(idB) : true
        const avgS = (paS + pbS) / 2
        const depthA = Math.max(0.55, Math.min(1.15, avgS))
        let alpha: number
        if (e.kind === "tree") {
          alpha = (actHit ? 0.5 : active ? 0.5 : q ? (searched ? 0.26 : 0.03) : 0.1) * depthA
        } else {
          alpha = (actHit ? 0.65 : active ? 0.7 : q ? (searched ? 0.4 : 0.025) : 0.2) * depthA
        }
        const tier = Math.max(0, Math.min(11, Math.floor(alpha / 0.05)))
        const key = `${e.kind}:${actHit ? 1 : 0}:${tier}`
        let path = buckets.get(key)
        if (!path) {
          path = new Path2D()
          buckets.set(key, path)
        }
        path.moveTo(cx + (px[e.ia] ?? 0), cy + (py[e.ia] ?? 0))
        path.lineTo(cx + (px[e.ib] ?? 0), cy + (py[e.ib] ?? 0))
      }
      for (const [key, path] of buckets) {
        const [kindStr, actStr, tierStr] = key.split(":")
        const col = actStr === "1" ? pal.amber : kindStr === "synapse" ? pal.synapse : pal.edge
        ctx.strokeStyle = rgba(col, (Number(tierStr) + 0.5) * 0.05)
        ctx.lineWidth = 1
        ctx.stroke(path)
      }
    }

    // Impulsions d'énergie voyageant le long des arêtes (cyan = synapse) —
    // omises en mouvement réduit ou quand les impulsions sont désactivées.
    if (motion && (!v || v.pulses)) {
      for (const pu of pulses) {
        const xa = px[pu.ia]
        const ya = py[pu.ia]
        const xb = px[pu.ib]
        const yb = py[pu.ib]
        if (xa === undefined || ya === undefined || xb === undefined || yb === undefined) continue
        const sAvg = ((ps[pu.ia] ?? 1) + (ps[pu.ib] ?? 1)) / 2
        const tt = (st.time * 0.00025 * pu.speed + pu.phase / 1000) % 1
        const x = cx + xa + (xb - xa) * tt
        const y = cy + ya + (yb - ya) * tt
        const col = pu.kind === "synapse" ? pal.synapse : pal.node
        ctx.fillStyle = rgba(col, 0.5 * Math.min(1, sAvg))
        ctx.beginPath()
        ctx.arc(x, y, Math.max(0.8, 1.7 * sAvg), 0, Math.PI * 2)
        ctx.fill()
      }
    }

    // Nœuds du plus lointain au plus proche (algorithme du peintre) — ordre
    // trié dans un tampon d'indices réutilisé (zéro allocation par trame).
    for (let i = 0; i < nodes.length; i++) order[i] = i
    order.sort((a, b) => (pd[b] ?? 0) - (pd[a] ?? 0))
    for (const i of order) {
      const n = nodes[i]
      if (!n || !okType(n)) continue
      const sx = cx + (px[i] ?? 0)
      const sy = cy + (py[i] ?? 0)
      const s = ps[i] ?? 1
      const active = focusId === n.id
      const actAt = st.activity.get(n.id)
      const actAge = actAt !== undefined ? (st.time - actAt) / 3500 : 1
      const flashing = actAt !== undefined && actAge >= 0 && actAge < 1
      const inSearch = q ? q.has(n.id) : true
      // Les mémoires (fichiers de /memories) sont les héroïnes : plus grosses
      // et blanches ; dossiers discrets ; sessions en poussière grise.
      const dust = n.type === "session" ? 0.7 : 1
      const rr =
        ((n.type === "zone" ? 3.4 : n.type === "memory" ? 2.7 : n.kind === "dir" ? 2.4 : 2.1) *
          (0.6 + 1.15 * n.importance) *
          (flashing && motion ? 1 + (1 - actAge) * 0.5 : 1) *
          dust) *
        Math.max(0.75, Math.min(2.2, s))
      // Pulsation de sélection : vive 1,6 s après le clic, puis statique.
      const selAge = st.time - selAt
      const pulseEnv = motion && st.sel && st.sel === lastSel ? Math.max(0, 1 - selAge / 1600) : 0
      const pulse = active ? 1 + Math.sin(st.time / 300) * 0.18 * pulseEnv : 1
      const ck = TYPE_COLOR[n.type] ?? "node"
      // Mouvement réduit : le nœud touché passe à l'ambre sans onde ni gros.
      const base = active || (flashing && !motion) ? pal.amber : (pal[ck] ?? pal.node)
      const dim =
        (n.kind === "dir" && !active && !flashing ? 0.72 : 1) * (n.type === "session" ? 0.55 : 1)
      // Profondeur atténuée : la moitié lointaine reste lisible (une courbe
      // trop raide lit la sphère comme une demi-lune).
      const alpha = active
        ? 1
        : q
          ? inSearch
            ? 0.95
            : 0.06
          : Math.min(dim, 0.62 + 0.38 * Math.min(1.2, s))
      // Lueur : sprite pré-rendu (zéro shadowBlur).
      const glow = spriteOf(ck)
      const d = rr * pulse * 6
      ctx.globalAlpha = alpha
      ctx.drawImage(glow, sx - d / 2, sy - d / 2, d, d)
      ctx.globalAlpha = 1
      ctx.fillStyle = rgba(base, alpha)
      ctx.beginPath()
      ctx.arc(sx, sy, Math.max(1.1, rr * pulse), 0, Math.PI * 2)
      ctx.fill()
      if (n.type === "zone") {
        ctx.strokeStyle = rgba(pal.cyan, 0.4 * alpha)
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.arc(sx, sy, Math.max(1.2, rr + 4 * s), 0, Math.PI * 2)
        ctx.stroke()
      }
      if (flashing && motion) {
        // Activité en direct : onde ambre qui se propage du nœud touché.
        ctx.strokeStyle = rgba(pal.amber, (1 - actAge) * 0.85)
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(sx, sy, Math.max(2, rr + actAge * 22 * s), 0, Math.PI * 2)
        ctx.stroke()
        ctx.lineWidth = 1
      }
    }

    // Retour en composition normale : ondulation de sélection, puis
    // étiquettes sur fond sombre translucide (lisibilité sur les lueurs).
    ctx.globalCompositeOperation = "source-over"
    if (st.sel !== lastSel) {
      if (st.sel) selAt = st.time
      lastSel = st.sel
    }
    if (selAt && st.sel && motion) {
      const selIdx = indexOf.get(st.sel)
      if (selIdx !== undefined) {
        const tt = Math.min(1, (st.time - selAt) / 1200)
        ctx.strokeStyle = rgba(pal.cyan, (1 - tt) * 0.55)
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(cx + (px[selIdx] ?? 0), cy + (py[selIdx] ?? 0), Math.max(2, tt * 52 * (ps[selIdx] ?? 1)), 0, Math.PI * 2)
        ctx.stroke()
        ctx.lineWidth = 1
      }
    }
    ctx.font = "10px system-ui, sans-serif"
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      if (!n || !okType(n)) continue
      const s = ps[i] ?? 1
      const active = focusId === n.id
      const inSearch = q ? q.has(n.id) : true
      // Étiquettes désactivables : quand le filtre les coupe, aucune ne
      // s'affiche (même pour le nœud actif — l'inspection donne le détail).
      const showLabel =
        (!v || v.labels) &&
        (active || (q !== null && inSearch) || (!q && n.importance >= 0.55 && s > 0.45))
      if (!showLabel) continue
      const text = `${n.code}  ${n.label}`
      const wText = ctx.measureText(text).width
      const x0 = cx + (px[i] ?? 0) + 6
      const y0 = cy + (py[i] ?? 0) - 7
      ctx.fillStyle = rgba(pal.canvas, 0.55)
      ctx.fillRect(x0 - 3, y0 - 2, wText + 6, 14)
      ctx.fillStyle = active ? rgba(pal.amber, 0.95) : rgba(pal.cyan, 0.85)
      ctx.fillText(text, x0, y0 + 9)
    }
  }

  const pick = (pxc: number, pyc: number): EngineNode | null => {
    let best: EngineNode | null = null
    let bd = Infinity
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i]
      if (!n) continue
      // Nœuds masqués par le panneau d'affichage : jamais ramassés.
      if (curView && !curView.types.has(n.type)) continue
      // px/py sont relatifs au centre de la vue : repasser en CSS absolu.
      const d = Math.hypot(view.x + (px[i] ?? 0) - pxc, view.y + (py[i] ?? 0) - pyc)
      const reach = Math.max(10, 8 * (ps[i] ?? 1))
      if (d < reach && d < bd) {
        best = n
        bd = d
      }
    }
    return best
  }

  const orbit = (dx: number, dy: number) => {
    lastInput = performance.now()
    camTarget = null
    cam.yaw += dx * 0.0052
    cam.pitch = Math.min(PITCH_MAX, Math.max(-PITCH_MAX, cam.pitch + dy * 0.0052))
  }

  const zoomBy = (factor: number) => {
    lastInput = performance.now()
    camTarget = null
    cam.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, cam.dist * factor))
  }

  const resetCam = () => {
    lastInput = performance.now()
    // Recadrer = recentrer sur le centroïde et refiter la distance au nuage.
    recomputeBounds()
    camTarget = {
      yaw: CAM_DEFAULT.yaw,
      pitch: CAM_DEFAULT.pitch,
      dist: Math.min(DIST_MAX, Math.max(DIST_MIN, fitRadius * 2.4)),
    }
  }

  const focus = (id: string) => {
    const n = byId.get(id)
    if (!n) return
    lastInput = performance.now()
    // Oriente la caméra vers la direction du nœud autour du centroïde :
    // X projeté nul exige yaw = atan2(lx, lz) + π (l'argument x d'abord).
    const lx = n.x - centroid.x
    const lz = n.z - centroid.z
    const yawT = Math.atan2(lx, lz) + Math.PI
    const pitchT = Math.max(
      -PITCH_MAX,
      Math.min(PITCH_MAX, Math.atan2(-(n.y - centroid.y), Math.hypot(lx, lz))),
    )
    camTarget = {
      yaw: cam.yaw + wrapDelta(cam.yaw, yawT),
      pitch: pitchT,
      dist: Math.min(cam.dist, Math.max(DIST_MIN, fitRadius * 1.1)),
    }
  }

  const autoRotate = (on: boolean) => {
    auto = on && opts.motion
  }

  const isPhysicsActive = (): boolean => !settled || camTarget !== null

  return {
    nodes,
    resize,
    tick,
    draw,
    pick,
    orbit,
    zoomBy,
    resetCam,
    focus,
    autoRotate,
    isPhysicsActive,
  }
}
