// Tests hors ligne de la construction du graphe (aucun réseau, aucun DOM).
import { describe, expect, test } from "bun:test"
import { buildGraph, codeFor, normalize } from "../server/server"
import { buildGraph as buildUiGraph } from "../server/graph"

const E = (uri: string, opts: { dir?: boolean; abs?: string; size?: number } = {}) => ({
  uri,
  isDir: opts.dir ?? false,
  size: opts.size,
  rel_path: uri.replace("viking://", ""),
  abstract: opts.abs,
})

const parent = (id: string) => id.split("/").slice(0, -1).join("/")

describe("buildGraph", () => {
  const tree = [
    E("viking://user", { dir: true }),
    E("viking://user/memories", { dir: true }),
    E("viking://user/memories/enta", { dir: true }),
    E("viking://user/memories/enta/alpha.md", { abs: "Pommes et poires du verger" }),
    E("viking://user/memories/entb/beta.md", { abs: "Pommes et poires du verger partagé" }),
    E("viking://resources/projets/gamma.md", { abs: "Bateaux et voiles sur le fleuve" }),
    E("viking://user/memories/dup.md"),
    E("viking://user/memories/dup.md"), // doublon à éliminer
  ]

  test("copie contractuelle : buildGraph serveur ≡ buildGraph UI (garde-fou de dérive)", () => {
    // server.ts embarque une copie contractuelle de graph.ts (installations
    // figées) : une future modification d'une seule copie doit casser ce test.
    // Deux fixtures : nominal + branches sessions/dirDepthCap/troncature.
    const deep = [
      E("viking://user", { dir: true }),
      E("viking://user/memories", { dir: true }),
      E("viking://user/sessions", { dir: true }),
      E("viking://user/sessions/oc-1/messages.jsonl"),
      E("viking://user/memories/a/a/a.md", { abs: "profond", size: 5000 }),
      E("viking://user/memories/grosse.md", { abs: "mémoire volumineuse", size: 90000 }),
      E("viking://resources/gamma.md", { abs: "bateaux et voiles du fleuve" }),
    ]
    expect(buildGraph(tree, { maxNodes: 60, synapseMin: 0.25 })).toEqual(
      buildUiGraph(tree, { maxNodes: 60, synapseMin: 0.25 }),
    )
    expect(buildGraph(deep, { maxNodes: 30, dirDepthCap: 2, hideSessionsContent: true })).toEqual(
      buildUiGraph(deep, { maxNodes: 30, dirDepthCap: 2, hideSessionsContent: true }),
    )
  })

  test("nœuds dédupliqués et arêtes parent→enfant", () => {
    const g = buildGraph(tree, { maxNodes: 100 })
    expect(g.nodes).toHaveLength(7)
    const ids = new Set(g.nodes.map((n) => n.id))
    for (const e of g.edges.filter((e) => e.kind === "tree")) {
      expect(ids.has(e.a) && ids.has(e.b)).toBe(true)
    }
    expect(g.edges.some((e) => e.a === "viking://user/memories" && e.b === "viking://user/memories/enta")).toBe(true)
  })

  test("synapses entre branches différentes seulement, au-dessus du seuil", () => {
    const g = buildGraph(tree, { synapseMin: 0.3 })
    const syn = g.edges.filter((e) => e.kind === "synapse")
    expect(syn.length).toBeGreaterThanOrEqual(1)
    for (const e of syn) expect(parent(e.a)).not.toBe(parent(e.b))
  })

  test("paire sans mot commun : pas de synapse", () => {
    const g = buildGraph(
      [
        E("viking://a/aaa.md", { abs: "pommes cerises oranges" }),
        E("viking://b/zzz.md", { abs: "marteaux clous visseuses" }),
      ],
      { synapseMin: 0.3 },
    )
    expect(g.edges.filter((e) => e.kind === "synapse")).toHaveLength(0)
  })

  test("code décoratif déterministe", () => {
    expect(codeFor("viking://x")).toBe(codeFor("viking://x"))
    expect(codeFor("viking://x")).toMatch(/^[A-Z]{2}-\d{4}$/)
  })

  test("plafond de nœuds et indicateur de troncature", () => {
    const many = Array.from({ length: 500 }, (_, i) =>
      E(`viking://user/m/f${String(i).padStart(3, "0")}.md`, { abs: `contenu numero ${i}` }),
    )
    const g = buildGraph(many, { maxNodes: 50 })
    expect(g.nodes).toHaveLength(50)
    expect(g.truncated).toBe(true)
  })

  test("graphe vide accepté", () => {
    const g = buildGraph([])
    expect(g.nodes).toHaveLength(0)
    expect(g.edges).toHaveLength(0)
    expect(g.truncated).toBe(false)
  })

  test("normalisation sans accents ni casse", () => {
    expect(normalize("Électricité GÉNÉRALE")).toBe("electricite generale")
  })

  test("importance : volume et connexions pèsent, borné 0..1", () => {
    const g = buildGraph([
      E("viking://user/memories/big.md", { abs: "grande mémoire très détaillée", size: 500000 }),
      E("viking://user/memories/small.md", { abs: "petite note", size: 10 }),
    ])
    const big = g.nodes.find((n) => n.id === "viking://user/memories/big.md")
    const small = g.nodes.find((n) => n.id === "viking://user/memories/small.md")
    expect(big && small).toBeTruthy()
    expect(big!.importance).toBeGreaterThan(small!.importance)
    expect(big!.importance).toBeLessThanOrEqual(1)
    expect(small!.importance).toBeGreaterThanOrEqual(0)
  })

  test("priorité aux souvenirs : sessions masquées, dossiers plafonnés, fichiers lourds gardés", () => {
    const g = buildGraph(
      [
        E("viking://user", { dir: true }),
        E("viking://user/memories", { dir: true }),
        E("viking://user/sessions", { dir: true }),
        E("viking://user/sessions/store/messages.jsonl"),
        E("viking://user/memories/a/a/a.md", { dir: false, abs: "profond", size: 5000 }),
        E("viking://user/memories/grosse.md", { abs: "mémoire volumineuse", size: 90000 }),
        E("viking://user/memories/petite.md", { abs: "petite note", size: 10 }),
      ],
      { maxNodes: 5, dirDepthCap: 2, hideSessionsContent: true },
    )
    const ids = g.nodes.map((n) => n.id)
    // Contenu des sessions masqué.
    expect(ids).not.toContain("viking://user/sessions/store/messages.jsonl")
    expect(ids).toContain("viking://user/sessions")
    // Dossiers plus profonds que 2 retirés, leur fichier profond conservé.
    expect(ids).not.toContain("viking://user/memories/a")
    expect(ids).toContain("viking://user/memories/a/a/a.md")
    // Priorité : la mémoire volumineuse passe avant la petite note.
    expect(ids).toContain("viking://user/memories/grosse.md")
    expect(ids).not.toContain("viking://user/memories/petite.md")
    expect(g.truncated).toBe(true)
  })

  test("budget garanti : les dossiers ne mangent pas toutes les places", () => {
    const many = []
    for (let d = 1; d <= 10; d++) {
      many.push(E(`viking://user/niv${d}`, { dir: true }))
    }
    for (let f = 0; f < 30; f++) {
      many.push(E(`viking://user/memories/souvenir-${String(f).padStart(2, "0")}.md`, { abs: `souvenir ${f}`, size: 1000 + f }))
    }
    const g = buildGraph(many, { maxNodes: 20 })
    const nbDirs = g.nodes.filter((n) => n.kind === "dir").length
    const nbFiles = g.nodes.filter((n) => n.kind === "file").length
    expect(nbDirs).toBeLessThanOrEqual(9) // 45 % de 20
    expect(nbFiles).toBeGreaterThanOrEqual(11)
    expect(g.nodes).toHaveLength(20)
    expect(g.truncated).toBe(true)
  })

  test("types de nœuds dérivés du chemin", () => {
    const g = buildGraph(
      [
        E("viking://user", { dir: true }),
        E("viking://user/memories", { dir: true }),
        E("viking://user/memories/preferences/alex/style.md", { abs: "style de communication directe" }),
        E("viking://user/memories/entities/entreprise/alpha.md", { abs: "entreprise de construction" }),
        E("viking://user/sessions/oc-x/messages.jsonl"),
        E("viking://user/memories/acme/base.md", { abs: "contexte global et directives" }),
        E("viking://resources/projets/gamma.md", { abs: "site web en développement" }),
        E("viking://agent/skills/web/SKILL.md", { abs: "chercher sur le web" }),
        E("viking://user/divers/note.txt"),
      ],
      { hideSessionsContent: false },
    )
    const typeOf = (id: string) => g.nodes.find((n) => n.id === id)?.type
    expect(typeOf("viking://user")).toBe("zone")
    expect(typeOf("viking://user/memories")).toBe("dir")
    expect(typeOf("viking://user/memories/preferences/alex/style.md")).toBe("preference")
    expect(typeOf("viking://user/memories/entities/entreprise/alpha.md")).toBe("entity")
    expect(typeOf("viking://user/sessions/oc-x/messages.jsonl")).toBe("session")
    expect(typeOf("viking://user/memories/acme/base.md")).toBe("memory")
    expect(typeOf("viking://resources/projets/gamma.md")).toBe("resource")
    expect(typeOf("viking://agent/skills/web/SKILL.md")).toBe("skill")
    expect(typeOf("viking://user/divers/note.txt")).toBe("file")
  })
})
