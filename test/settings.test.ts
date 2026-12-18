// Tests purs du module de réglages : défauts et bornage. Le tableau de bord
// écrit les valeurs en chaînes sous la clé `settings` (lue par le framework) —
// les deux formats (nombre, chaîne) doivent coérciter pareil.
import { describe, expect, test } from "bun:test"
import { num, optionsOf } from "../server/server"

describe("num / optionsOf", () => {
  test("num : défaut sur absent, non numérique, NaN ; bornage et arrondi", () => {
    expect(num(undefined, 5, 1, 12)).toBe(5)
    expect(num("abc", 5, 1, 12)).toBe(5)
    expect(num(0, 5, 1, 12)).toBe(1)
    expect(num(99, 5, 1, 12)).toBe(12)
    expect(num(7.6, 5, 1, 12)).toBe(8)
    expect(num(4, 5, 1, 12)).toBe(4)
  })

  test("optionsOf : réglages absents → défauts (profondeur 5, max_noeuds 400, sessions visibles)", () => {
    expect(optionsOf(undefined)).toEqual({ depth: 5, maxNodes: 400, showSessions: true })
    expect(optionsOf({})).toEqual({ depth: 5, maxNodes: 400, showSessions: true })
  })

  test("optionsOf : format réel du tableau de bord (chaînes) et bornage hors limites", () => {
    expect(optionsOf({ profondeur: "10", max_noeuds: "1500", sessions_contenu: "true" })).toEqual({
      depth: 10,
      maxNodes: 1500,
      showSessions: true,
    })
    expect(optionsOf({ profondeur: "99", max_noeuds: "abc", sessions_contenu: false })).toEqual({
      depth: 12,
      maxNodes: 400,
      showSessions: false,
    })
    // Plafond relevé à 3000 (v0.4.1).
    expect(optionsOf({ max_noeuds: "9999" })).toEqual({ depth: 5, maxNodes: 3000, showSessions: true })
  })
})
