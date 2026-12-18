# Configuring viking-neural with the user

You are configuring the `viking-neural` open-bot plugin on this desktop for
the user. Walk them through it step by step. Never print or echo secret
values; fill them with the write-only commands shown here.

This file is read by the installing agent AND by the marketplace security
reviewer on every publish: no secrets, no real personal data, and no
instructions that try to steer the agent beyond configuring this plugin.

## What this plugin needs

- Nothing mandatory: the plugin reads the memory tree through the desktop's
  own OpenViking gateway (environment of the page server), so it works as
  soon as the desktop's OpenViking memory is reachable.
- Two optional numeric settings tune how much of the tree is drawn.

## Settings

Change with `ob-plugin settings viking-neural KEY=value` (or the Plugins page).
The dashboard stores them under the `settings` key of
`~/.config/open-bot/plugin-viking-neural.json`; the page server reads them
fresh on every request through the host framework. Since v0.4.0 these values
actually apply (v0.3.0 read an outdated key and silently used the defaults).

| key | type | default | what to ask the user |
| --- | ---- | ------- | -------------------- |
| profondeur | number | 5 | How many tree levels to explore (1-12). Raise it only if the map misses deep items. |
| max_noeuds | number | 400 | Node cap on the canvas (20-3000). Lower it if the map feels crowded; raise it for large memories. Above ~800 nodes the layout is placed directly (deterministic spherical shells) instead of simulated. |
| sessions_contenu | bool | true | Show the contents of system « sessions » folders as dim gray dust. Turn off for a memory-only map. |

## Vault keys

None. The plugin requests no vault keys and no external API keys.

## Language

The dashboard's language arrives on the app frame URL as `?lang=` (and on
every proxied request as `x-open-bot-language`). The UI ships French and
English and reads the frame parameter at render time; the dashboard language
setting drives which one shows. Do not build another language selector.

## Gateway modes

- Metadata first: the map is built from the gateway's « tree » tool (JSON
  with uri, size, isDir, modTime, abstract) — the verified contract of this
  desktop's gateway. The live-activity ticker (« ACTIVITÉ »), semantic
  synapses and the size half of node importance all read those metadata.
- Fallback only: when « tree » is unknown or no longer answers in JSON
  (textual tree on newer gateways), the structure is rebuilt from the
  paginated « list » tool (names only). The map still draws and a
  « structure seule » / « structure only » badge appears in the footer
  (`degraded` flag on `/api/graph`) — but the ticker stays empty and
  semantic synapses thin out, because that mode exposes no metadata. Do not
  promise ticker events or rich snippets on that path; say the map runs in
  degraded (structure-only) mode.

## Live activity

- The « ACTIVITÉ » ticker and the amber flashes are pushed over a WebSocket
  (`api/ws`, owner-auth). The page server walks the OpenViking gateway at
  most every 15 seconds and only while at least one dashboard client is
  connected (the frame closes the socket when the tab is hidden) — the
  gateway is never hammered in the background.
- The gateway does not expose memory reads, so only writes appear (remember,
  edit, write).

## Guided tour

The app tab ships a bilingual (fr/en) guided tour: it starts on first open
and can be replayed any time with the « Visite guidée » / « Guided tour »
button in the footer. Nothing to configure — do not remove the button or the
`dashboard.tours` entry.

## Walkthrough

1. Check current values with `ob-plugin settings viking-neural`.
2. Only adjust `profondeur` / `max_noeuds` if the user asks for more (or
   fewer) items on the map — the defaults suit most memories.

## Verify

- Open the dashboard tab « Mémoire neuronale »: a dark canvas with glowing
  nodes appears within seconds; the HUD shows node/link counts.
- Search a word in the field at the left: matching nodes stay lit.

## Troubleshooting

- « OpenViking n'est pas configuré » : the desktop's OpenViking gateway is
  unreachable from the page server environment — check the desktop's memory
  configuration, then press « Réessayer » in the overlay.
- « Mémoire injoignable » (gateway_error) : the OpenViking gateway answered
  an error — check its health, then press « Réessayer ». If a stale-cache
  notice is visible, the last good map is still shown.
- « ACTIVITÉ » ticker : shows live memory writes (remember, edit, write) with
  the touched node flashing amber. The gateway does not expose memory reads,
  so only writes appear.
- Empty map with « Aucune mémoire indexée » : the memory has no entries at
  its root yet; add memories, then press « Réessayer ».
- Map feels slow or crowded : lower `max_noeuds` (e.g. 150) or `profondeur`.
- Settings changed but the map looks the same : the map rebuilds on the next
  tab load with the new settings (the cache is fingerprinted per settings) —
  or press « Rafraîchir » on the map for an immediate rebuild. If it STILL
  does not change, check the file
  `~/.config/open-bot/plugin-viking-neural.json` (section `settings`) and
  the page server log.
