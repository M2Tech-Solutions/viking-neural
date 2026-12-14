// Réglages du plugin : lecture à frais du fichier de configuration du
// tableau de bord et bornage numérique. Module pur, testable hors ligne.

const HOME = process.env.HOME ?? "/home/agent"

export type Settings = { configs?: Record<string, unknown> }

export const CONFIG_FILE = `${HOME}/.config/open-bot/plugin-viking-neural.json`

export const readSettings = async (file: string = CONFIG_FILE): Promise<Settings> => {
  try {
    return JSON.parse(await Bun.file(file).text()) as Settings
  } catch {
    // Fichier absent ou illisible : les défauts s'appliquent, jamais une erreur.
    return {}
  }
}

export const num = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def
}

export const options = async (
  file: string = CONFIG_FILE,
): Promise<{ depth: number; maxNodes: number }> => {
  const s = await readSettings(file)
  const c = s.configs ?? {}
  return {
    depth: num(c.profondeur, 5, 1, 12),
    maxNodes: num(c.max_noeuds, 300, 20, 1500),
  }
}
