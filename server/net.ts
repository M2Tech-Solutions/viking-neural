// Moteur de rendu « réseau neuronal » 3D : disposition par forces
// tridimensionnelle déterministe, caméra orbitale (lacet / tangence /
// distance) et projection perspective sur canvas 2D — tri par profondeur,
// lueurs, codes HUD. Aucune dépendance externe.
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

export type DrawState = {
  hover: string | null
  sel: string | null
  /** null = aucune recherche active ; sinon l'ensemble des nœuds correspondants. */
  matches: Set<string> | null
  time: number
  /** Nœuds touchés par l'activité en direct : id → instant d'activation (ms). */
  activity: Map<string, number>
}

export type Engine = {
  nodes: EngineNode[]
  resize(): void
  tick(): void
  draw(s: DrawState): void
  pick(px: number, py: number): EngineNode | null
  orbit(dx: number, dy: number): void
  zoomBy(factor: number): void
  resetCam(): void
  focus(id: string): void
  autoRotate(on: boolean): void
}

const DIST_MIN = 260
const DIST_MAX = 4500
const PITCH_MAX = 1.35
const FOCAL = 700

const CAM_DEFAULT = { yaw: 0.6, pitch: 0.35 }

export function createEngine(
  canvas: HTMLCanvasElement,
  graph: Graph,
  pal: Palette,
  opts: { motion: boolean } = { motion: true },
): Engine {
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("canvas_2d_indisponible")

  const clusterNames = graph.clusters.map((c) => c.name)
  const ids = new Set(graph.nodes.map((n) => n.id))

  // Placement initial déterministe : coquilles SPHÉRIQUES par profondeur
  // (direction uniforme sur la sphère, via cos φ uniforme), chaque zone
  // occupant un secteur angulaire — nuage rond, zones distinctes.
  const nodes: EngineNode[] = graph.nodes.map((n) => {
    const h = hash32(n.id)
    const ci = Math.max(0, clusterNames.indexOf(n.cluster))
    const base = (ci / Math.max(1, clusterNames.length)) * Math.PI * 2
    const sector = base + (((h >>> 7) % 720) - 360) / 360 * 0.9
    const th = sector
    const cph = (((h >>> 11) % 2000) / 1000) - 1
    const sph = Math.sqrt(Math.max(0, 1 - cph * cph))
    const ring = 70 + n.depth * 80 + ((h >>> 13) % 60)
    const hx = Math.cos(th) * sph * ring
    const hz = Math.sin(th) * sph * ring
    const hy = cph * ring * 0.9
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
  const edges = graph.edges.filter((e) => ids.has(e.a) && ids.has(e.b) && e.a !== e.b)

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
  const pulses: { a: string; b: string; kind: "tree" | "synapse"; phase: number; speed: number }[] = []
  {
    const syn = edges.filter((e) => e.kind === "synapse")
    const tree = edges.filter((e) => e.kind === "tree")
    for (const e of syn) {
      pulses.push({
        a: e.a,
        b: e.b,
        kind: e.kind,
        phase: hash32(e.a + e.b) % 1000,
        speed: 0.6 + (hash32(e.b) % 5) * 0.12,
      })
    }
    for (let i = 0; i < tree.length; i += 6) {
      const e = tree[i]
      pulses.push({
        a: e.a,
        b: e.b,
        kind: e.kind,
        phase: hash32(e.b + e.a) % 1000,
        speed: 0.5 + (hash32(e.a) % 5) * 0.1,
      })
    }
  }

  // Teinte de nébuleuse par zone (les 4 plus grosses zones seulement).
  const CLUSTER_TINTS: (keyof Palette)[] = ["cyan", "violet", "teal", "synapse"]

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
    const p90 = dists[Math.min(dists.length - 1, Math.floor(dists.length * 0.9))]
    fitRadius = Math.max(220, p90 * 1.15)
  }
  recomputeBounds()
  cam.dist = Math.min(DIST_MAX, Math.max(DIST_MIN, fitRadius * 2.1))

  let camTarget: { yaw: number; pitch: number; dist: number } | null = null
  let auto = opts.motion
  let lastInput = 0
  let dpr = 1
  let frameCount = 0

  const resize = () => {
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
  }

  // Au-delà de 800 nœuds, la physique est figée (le placement initial reste lisible).
  const simulate = nodes.length <= 800
  let settled = false
  let calm = 0

  const wrapDelta = (from: number, to: number): number => {
    let d = (to - from) % (Math.PI * 2)
    if (d > Math.PI) d -= Math.PI * 2
    if (d < -Math.PI) d += Math.PI * 2
    return d
  }

  const tick = () => {
    frameCount++
    if (frameCount % 15 === 0) recomputeBounds()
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
      cam.yaw += 0.0016
    }
    if (!simulate) return
    // Détection de stabilisation : quand tout est immobile, la physique
    // s'endort (le rendu et la caméra continuent sans coût O(n²)).
    if (settled) return

    const REP = 18000
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i]
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]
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
    for (const e of edges) {
      const a = byId.get(e.a)
      const b = byId.get(e.b)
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
  }

  // Projection perspective centrée sur le centroïde : rotation lacet (Y) puis
  // tangence (X), échelle f/Z.
  const project = (x: number, y: number, z: number) => {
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
    return { sx: X * s, sy: Y * s, s, depth: Z2 }
  }

  // Dernières projections écran (CSS px) — le ramassage de clic s'appuie dessus.
  const proj = new Map<string, { sx: number; sy: number; s: number }>()

  // Ondulation à la sélection : un anneau se propage du nœud choisi.
  let lastSel: string | null = null
  let selAt = 0

  const draw = (st: DrawState) => {
    const w = canvas.width
    const h = canvas.height
    const cx = w / (2 * dpr)
    const cy = h / (2 * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const [br, bg, bb] = pal.canvas
    ctx.fillStyle = `rgb(${br},${bg},${bb})`
    ctx.fillRect(0, 0, cx * 2, cy * 2)
    const [vr, vg, vb] = pal.vignette
    const grad = ctx.createRadialGradient(cx, cy, Math.min(cx, cy) * 0.2, cx, cy, Math.max(cx, cy) * 0.8)
    grad.addColorStop(0, `rgba(${vr},${vg},${vb},0)`)
    grad.addColorStop(1, `rgba(${vr},${vg},${vb},0.85)`)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, cx * 2, cy * 2)

    // Couche lumineuse : étoiles, nébuleuses, arêtes, impulsions et nœuds
    // s'additionnent (composite « lighter ») — les chevauchements brillent.
    ctx.globalCompositeOperation = "lighter"

    // Étoiles en parallaxe (sphère lointaine, scintillement lent).
    for (const st2 of stars) {
      const p = project(st2.x, st2.y, st2.z)
      if (p.depth < 50) continue
      const tw = 0.35 + 0.3 * Math.sin(st.time / 900 + st2.tw)
      ctx.fillStyle = `rgba(${pal.edge[0]},${pal.edge[1]},${pal.edge[2]},${tw * Math.min(1, p.s)})`
      ctx.fillRect(cx + p.sx, cy + p.sy, 1, 1)
    }

    // Nébuleuses : halo très subtil autour des centres des grosses zones.
    {
      const acc = new Map<string, { x: number; y: number; z: number; n: number }>()
      for (const n of nodes) {
        const a = acc.get(n.cluster) ?? { x: 0, y: 0, z: 0, n: 0 }
        a.x += n.x
        a.y += n.y
        a.z += n.z
        a.n++
        acc.set(n.cluster, a)
      }
      const ordered = graph.clusters
        .filter((c) => acc.has(c.name))
        .slice(0, 4)
      ordered.forEach((c, i) => {
        const a = acc.get(c.name)!
        const p = project(a.x / a.n, a.y / a.n, a.z / a.n)
        const tint = pal[CLUSTER_TINTS[i % CLUSTER_TINTS.length]]
        const rad = Math.max(40, fitRadius * 1.15 * p.s)
        const g = ctx.createRadialGradient(cx + p.sx, cy + p.sy, 0, cx + p.sx, cy + p.sy, rad)
        g.addColorStop(0, `rgba(${tint[0]},${tint[1]},${tint[2]},0.055)`)
        g.addColorStop(1, `rgba(${tint[0]},${tint[1]},${tint[2]},0)`)
        ctx.fillStyle = g
        ctx.fillRect(cx + p.sx - rad, cy + p.sy - rad, rad * 2, rad * 2)
      })
    }

    const focusId = st.sel ?? st.hover
    const q = st.matches
    const pre = nodes.map((n) => {
      const p = project(n.x, n.y, n.z)
      return { n, sx: cx + p.sx, sy: cy + p.sy, s: p.s, depth: p.depth }
    })

    // Arêtes : alpha selon la profondeur moyenne (les proches brillent plus).
    ctx.lineWidth = 1
    for (const e of edges) {
      const pa = proj.get(e.a)
      const pb = proj.get(e.b)
      if (!pa || !pb) continue
      const actHit =
        (st.activity.has(e.a) && st.time - (st.activity.get(e.a) ?? 0) < 3500) ||
        (st.activity.has(e.b) && st.time - (st.activity.get(e.b) ?? 0) < 3500)
      const active = focusId === e.a || focusId === e.b || actHit
      const searched = q ? q.has(e.a) || q.has(e.b) : true
      const avgS = (pa.s + pb.s) / 2
      const depthA = Math.max(0.3, Math.min(1.15, avgS))
      let alpha: number
      let col: number[]
      if (e.kind === "tree") {
        col = actHit ? [pal.amber[0], pal.amber[1], pal.amber[2]] : [pal.edge[0], pal.edge[1], pal.edge[2]]
        alpha = (actHit ? 0.5 : active ? 0.5 : q ? (searched ? 0.26 : 0.03) : 0.1) * depthA
      } else {
        col = actHit ? [pal.amber[0], pal.amber[1], pal.amber[2]] : [pal.synapse[0], pal.synapse[1], pal.synapse[2]]
        alpha = (actHit ? 0.65 : active ? 0.7 : q ? (searched ? 0.4 : 0.025) : 0.2) * depthA
      }
      ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${alpha})`
      ctx.beginPath()
      ctx.moveTo(pa.sx, pa.sy)
      ctx.lineTo(pb.sx, pb.sy)
      ctx.stroke()
    }

    // Impulsions d'énergie voyageant le long des arêtes (cyan = synapse).
    for (const pu of pulses) {
      const pa = proj.get(pu.a)
      const pb = proj.get(pu.b)
      if (!pa || !pb) continue
      const tt = (st.time * 0.00025 * pu.speed + pu.phase / 1000) % 1
      const x = pa.sx + (pb.sx - pa.sx) * tt
      const y = pa.sy + (pb.sy - pa.sy) * tt
      const sAvg = (pa.s + pb.s) / 2
      const col = pu.kind === "synapse" ? pal.synapse : pal.node
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${0.5 * Math.min(1, sAvg)})`
      ctx.beginPath()
      ctx.arc(x, y, Math.max(0.8, 1.7 * sAvg), 0, Math.PI * 2)
      ctx.fill()
    }

    // Nœuds du plus lointain au plus proche (algorithme du peintre).
    pre.sort((p, q2) => q2.depth - p.depth)
    proj.clear()
    for (const p of pre) {
      const n = p.n
      proj.set(n.id, { sx: p.sx, sy: p.sy, s: p.s })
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
          (flashing ? 1 + (1 - actAge) * 0.5 : 1) *
          dust) *
        Math.max(0.55, Math.min(2.2, p.s))
      const pulse = active ? 1 + Math.sin(st.time / 300) * 0.18 : 1
      const ck = TYPE_COLOR[n.type] ?? "node"
      const base = active ? [pal.amber[0], pal.amber[1], pal.amber[2]] : pal[ck]
      const dim =
        (n.kind === "dir" && !active && !flashing ? 0.72 : 1) * (n.type === "session" ? 0.55 : 1)
      const alpha = active
        ? 1
        : q
          ? inSearch
            ? 0.95
            : 0.06
          : Math.min(dim, 0.5 + 0.55 * p.s)
      ctx.shadowColor = `rgba(${base[0]},${base[1]},${base[2]},${alpha})`
      ctx.shadowBlur = active ? 18 : flashing ? 16 : n.type === "memory" ? 9 : 5 + 9 * n.importance
      ctx.fillStyle = `rgba(${base[0]},${base[1]},${base[2]},${alpha})`
      ctx.beginPath()
      ctx.arc(p.sx, p.sy, Math.max(1.1, rr * pulse), 0, Math.PI * 2)
      ctx.fill()
      if (n.type === "zone") {
        ctx.shadowBlur = 0
        ctx.strokeStyle = `rgba(${pal.cyan[0]},${pal.cyan[1]},${pal.cyan[2]},${0.4 * alpha})`
        ctx.beginPath()
        ctx.arc(p.sx, p.sy, Math.max(1.2, rr + 4 * p.s), 0, Math.PI * 2)
        ctx.stroke()
      }
      if (flashing) {
        // Activité en direct : onde ambre qui se propage du nœud touché.
        ctx.shadowBlur = 0
        ctx.strokeStyle = `rgba(${pal.amber[0]},${pal.amber[1]},${pal.amber[2]},${(1 - actAge) * 0.85})`
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(p.sx, p.sy, Math.max(2, rr + actAge * 22 * p.s), 0, Math.PI * 2)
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
    if (selAt && st.sel) {
      const p = proj.get(st.sel)
      if (p) {
        const tt = Math.min(1, (st.time - selAt) / 1200)
        ctx.strokeStyle = `rgba(${pal.cyan[0]},${pal.cyan[1]},${pal.cyan[2]},${(1 - tt) * 0.55})`
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.arc(p.sx, p.sy, Math.max(2, tt * 52 * p.s), 0, Math.PI * 2)
        ctx.stroke()
        ctx.lineWidth = 1
      }
    }
    ctx.font = "10px system-ui, sans-serif"
    for (const n of nodes) {
      const p = proj.get(n.id)
      if (!p) continue
      const active = focusId === n.id
      const inSearch = q ? q.has(n.id) : true
      const showLabel = active || (q !== null && inSearch) || (!q && n.importance >= 0.55 && p.s > 0.45)
      if (!showLabel) continue
      const text = `${n.code}  ${n.label}`
      const wText = ctx.measureText(text).width
      const x0 = p.sx + 6
      const y0 = p.sy - 7
      ctx.fillStyle = `rgba(${pal.canvas[0]},${pal.canvas[1]},${pal.canvas[2]},0.55)`
      ctx.fillRect(x0 - 3, y0 - 2, wText + 6, 14)
      ctx.fillStyle = active
        ? `rgba(${pal.amber[0]},${pal.amber[1]},${pal.amber[2]},0.95)`
        : `rgba(${pal.cyan[0]},${pal.cyan[1]},${pal.cyan[2]},0.85)`
      ctx.fillText(text, x0, y0 + 9)
    }
    ctx.shadowBlur = 0
  }

  const pick = (px: number, py: number): EngineNode | null => {
    let best: EngineNode | null = null
    let bd = Infinity
    for (const n of nodes) {
      const p = proj.get(n.id)
      if (!p) continue
      const d = Math.hypot(p.sx - px, p.sy - py)
      const reach = Math.max(10, 8 * p.s)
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
      dist: Math.min(DIST_MAX, Math.max(DIST_MIN, fitRadius * 2.1)),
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
  }
}
