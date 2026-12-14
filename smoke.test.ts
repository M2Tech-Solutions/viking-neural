// Plugin smoke test — `bun test` from the plugin root (ob-plugin doctor runs
// it automatically when *.test.ts files exist). Keep it fast and hermetic.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(
  readFileSync(new URL("./open-bot.plugin.json", import.meta.url), "utf8"),
) as {
  id?: unknown
  version?: unknown
  files?: { name: string; source: string }[]
  dashboard?: { pages?: { entry?: string } }
}

describe("plugin smoke", () => {
  test("manifest is well-formed", () => {
    expect(manifest.id).toBeString()
    expect(manifest.version).toBeString()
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
      const specs = [...text.matchAll(/from\s+["'](\.[^"']+)["']/g)].map((m) => m[1])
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
