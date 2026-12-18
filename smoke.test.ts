// Plugin smoke test — `bun test` from the plugin root (ob-plugin doctor runs
// it automatically when *.test.ts files exist). Keep it fast and hermetic.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { createPluginTestHarness, verifyPluginServer } from "@open-bot/plugin-server"
import { app, PLUGIN_VERSION } from "./server/server.ts"

const manifest = JSON.parse(
  readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8"),
) as {
  id?: unknown
  version?: unknown
  files?: { name: string; source: string }[]
  dashboard?: {
    pages?: { entry?: string }
    tabs?: { id?: string }[]
    tours?: { id?: string; source?: string; trigger?: string }[]
  }
}

describe("plugin smoke", () => {
  test("manifest is well-formed", () => {
    expect(manifest.id).toBeString()
    expect(manifest.version).toBeString()
  })

  test("PLUGIN_VERSION stays in sync with the manifest", () => {
    expect(PLUGIN_VERSION).toBe(manifest.version as string)
  })

  test("every declared files[] source exists on disk", () => {
    for (const file of manifest.files ?? []) {
      expect(
        () => readFileSync(new URL(`./${file.source}`, import.meta.url)),
        `files[] source ${file.source} is missing from the checkout`,
      ).not.toThrow()
    }
  })

  test("page server entry is a declared files[] name", () => {
    const entry = manifest.dashboard?.pages?.entry
    if (!entry) return
    expect(
      (manifest.files ?? []).some((file) => file.name === entry),
    ).toBe(true)
  })

  test("every relative import of a declared file resolves to a declared files[] entry", () => {
    const declared = new Set(
      (manifest.files ?? []).map((file) =>
        new URL(`./${file.source}`, import.meta.url).pathname,
      ),
    )
    for (const file of manifest.files ?? []) {
      const text = readFileSync(new URL(`./${file.source}`, import.meta.url), "utf8")
      const specs = [...text.matchAll(/from\s+["'](\.[^"']+)["']/g)]
        .map((m) => m[1])
        .filter((s): s is string => typeof s === "string")
      for (const spec of specs) {
        const base = new URL(`./${file.source}`, import.meta.url)
        const candidates = [new URL(spec, base).pathname, new URL(`${spec}.ts`, base).pathname]
        expect(
          candidates.some((path) => declared.has(path)),
          `relative import "${spec}" of ${file.source} is not declared in files[]`,
        ).toBe(true)
      }
    }
  })
})

describe("server framework contract", () => {
  test("verifyPluginServer + selfTest pass zero-port", async () => {
    const result = await verifyPluginServer(app)
    expect(result.ok, JSON.stringify(result.checks)).toBe(true)
  })

  test("routes enforce owner auth; unconfigured gateway is a 200 app state", async () => {
    const t = await createPluginTestHarness(app)
    try {
      expect((await t.fetch("/api/graph")).status).toBe(401)
      expect((await t.fetch("/api/graph", { auth: "page" })).status).toBe(403)
      const ok = await t.fetch("/api/graph", { auth: "owner" })
      expect(ok.status).toBe(200)
      const body = (await ok.json()) as { ok?: boolean; error?: string }
      expect(body.ok).toBe(false)
      expect(body.error).toBe("openviking_unconfigured")
      // URI validée avant tout : 400 même sans passerelle.
      expect((await t.fetch("/api/memory?uri=mauvais", { auth: "owner" })).status).toBe(400)
    } finally {
      await t.close()
    }
  })
})

describe("guided tour", () => {
  const tourPath = new URL("./tour.json", import.meta.url)
  const tour = JSON.parse(readFileSync(tourPath, "utf8")) as {
    id?: unknown
    title?: unknown
    version?: unknown
    steps?: {
      id?: unknown
      page?: unknown
      target?: unknown
      title?: unknown
      description?: unknown
    }[]
  }
  const indexHtml = readFileSync(new URL("./server/index.html", import.meta.url), "utf8")

  test("identity, version and bilingual title", () => {
    expect(tour.id).toBe("neural-tour")
    expect(typeof tour.version).toBe("number")
    expect((tour.version as number) >= 1).toBe(true)
    expect(tour.title).toBe("Guided tour · Visite guidée")
  })

  const isBilingual = (v: unknown): boolean => {
    const o = v as { en?: unknown; fr?: unknown } | undefined
    return typeof o?.en === "string" && o.en.length > 0 && typeof o?.fr === "string" && o.fr.length > 0
  }

  test("every step is bilingual, page-scoped and uniquely slugged", () => {
    const steps = tour.steps ?? []
    expect(steps.length).toBeGreaterThanOrEqual(1)
    const ids = new Set<string>()
    for (const s of steps) {
      expect(typeof s.id).toBe("string")
      expect(ids.has(s.id as string)).toBe(false)
      ids.add(s.id as string)
      expect(isBilingual(s.title)).toBe(true)
      expect(isBilingual(s.description)).toBe(true)
      expect(s.page).toBe("app:neural")
      expect(typeof s.target).toBe("string")
    }
  })

  test("every tour target matches exactly one data-ob-tour in index.html", () => {
    for (const s of tour.steps ?? []) {
      const target = s.target as string
      const count = indexHtml.split(`data-ob-tour="${target}"`).length - 1
      expect(count, `target ${target} must appear exactly once`).toBe(1)
    }
  })

  test("manifest declares the tour with first-open trigger and app tab", () => {
    const tours = manifest.dashboard?.tours ?? []
    expect(tours.some((x) => x.id === "neural-tour" && x.source === "tour.json" && x.trigger === "first-open")).toBe(true)
    expect((manifest.dashboard?.tabs ?? []).some((x) => x.id === "neural")).toBe(true)
  })
})
