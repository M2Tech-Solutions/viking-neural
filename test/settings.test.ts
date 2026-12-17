// Tests purs du module de réglages : défauts et bornage (chemin sans config).
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { num, options } from "../server/server"

describe("num / options", () => {
  test("num : défaut sur absent, non numérique, NaN ; bornage et arrondi", () => {
    expect(num(undefined, 5, 1, 12)).toBe(5)
    expect(num("abc", 5, 1, 12)).toBe(5)
    expect(num(0, 5, 1, 12)).toBe(1)
    expect(num(99, 5, 1, 12)).toBe(12)
    expect(num(7.6, 5, 1, 12)).toBe(8)
    expect(num(4, 5, 1, 12)).toBe(4)
  })

  test("options : fichier absent → défauts (profondeur 5, max_noeuds 400, sessions visibles)", async () => {
    expect(await options("/n/existe/pas/plugin-viking-neural.json")).toEqual({
      depth: 5,
      maxNodes: 400,
      showSessions: true,
    })
  })

  test("options : lit configs et borne les valeurs hors limites", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vn-settings-"))
    const file = join(dir, "plugin-viking-neural.json")
    await writeFile(
      file,
      JSON.stringify({ configs: { profondeur: 99, max_noeuds: "trop", sessions_contenu: true } }),
    )
    try {
      expect(await options(file)).toEqual({ depth: 12, maxNodes: 400, showSessions: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
