# DIRECTIVE — viking-neural v0.5.1

## 1. Goal & User Story

Le propriétaire ouvre l'onglet « Mémoire neuronale » du tableau de bord et
voit sa mémoire OpenViking en carte 3D navigable (réseau neuronal lumineux),
avec l'activité d'écriture en direct. v0.3.0 lag : le présent mandat
(1) migrique le serveur de page vers le framework actuel d'open-bot
(`@open-bot/plugin-server`), (2) corrige les performances (client et serveur),
(3) ajoute la visite guidée bilingue exigée pour tout onglet `kind: "app"`,
(4) corrige la lecture des réglages (la nouvelle convention `settings` du
fichier de configuration n'était pas lue — l'ancien code cherchait `configs`).

## 2. Clarified Decisions & Scope

Demande du propriétaire (mémoire technique, style direct) :

- « Mettre à jour le plugin avec le nouveau framework open-bot » → migration
  `@open-bot/plugin-server`, `compatibility.minApiVersion: "1.1.0"`, `selfTest`.
- « Les performances sont réduites et ça lag depuis v0.3.0 » → causes
  identifiées et corrigées :
  - Serveur : le diff d'activité refaisait une marche complète de l'arbre
    (racine + toutes les zones, budget `max_noeuds×3` chacune) à chaque
    sondage, partagé seulement 3 s — donc une marche complète toutes les
    ~4 s par client ouvert, toute la journée. Remplacé par WebSocket : la
    passerelle n'est marchée qu'au plus toutes les 15 s et **seulement
    lorsqu'au moins un client est connecté** (le client ferme le socket
    quand l'onglet est masqué) ; le sondage HTTP `/api/activity` disparaît.
  - Client : lueurs `shadowBlur` par nœud par trame (l'opération canvas la
    plus coûteuse) → sprites de lueur pré-rendus ; dégradés (vignette,
    nébuleuses) recréés à chaque trame → mis en cache ; arêtes tracées une à
    une → lots par palier d'alpha ; projections recalculées dans des
    tableaux typés (plus de Map par chaîne ni d'allocation par trame) ;
    boucle de rendu gouvernée (60 i/s en interaction, ~30 i/s au repos) ;
    dérive auto-rotation dépendante du temps ; `recomputeBounds` suspendu
    quand la physique dort.
- Réglages : lecture via `ctx.config.read().settings` (clé `settings` du
  fichier `plugin-viking-neural.json`, écrit par le tableau de bord).
- v0.4.1 (demande du propriétaire) : plafond `max_noeuds` relevé de 1500 à
  3000 (les performances le permettent — physique déjà suspendue au-delà de
  800 nœuds) ; placement initial rescensé en sphère complète (rayon
  normalisé par la profondeur maximale, segments d'azimut couvrant 360°)
  — l'ancien placement laissait des secteurs vides et l'ensemble
  ressemblait à une demi-sphère.
- v0.4.2 (suite du même signalement) : la coquille de profondeur est ÉPAISIE
  (0,7r–1,3r) pour remplir le volume — les profondeurs concentrées d'un vrai
  arbre donnaient une coquille creuse dont la paroi proche sature et la
  paroi lointaine reste pâle (lecture « demi-lune ») ; contraste de
  profondeur atténué (plancher de taille 0,75, alpha 0,62+0,38s, liens
  plancher 0,55) et caméra reculée (fit ×2,4).
- v0.5.1 (signalement : « les réglages ne changent plus rien ») : le cache
  carte (10 min, mémoire + fichier) est étiqueté avec une EMPREINTE des
  réglages (`fp` = réglages canoniques) — tout changement de réglage invalide
  le cache au prochain chargement de la carte, même sans Rafraîchir (le
  bouton force toujours `refresh=1`) ; l'empreinte voyage dans la charge
  `/api/graph` ; un cache périmé (passerelle morte) ne porte pas
  d'empreinte → chaque requête retente la passerelle. Test de régression :
  réglages A → B sans refresh ⇒ empreinte différente et reconstruction.
- v0.5.0 (nouvelle demande du propriétaire) : **panneau « Affichage »** dans
  le HUD gauche — interrupteurs : étiquettes (aucune étiquette quand coupé,
  même pour le nœud actif — l'inspection donne le détail), décor (étoiles +
  nébuleuses), impulsions, arborescence, liens sémantiques, activité en
  direct (socket fermé + flashs effacés quand coupé) ; et 9 puces de types
  de nœuds (zones → fichiers) filtrant nœuds, liens, ramassage de clic,
  survol, recherche et liste de connexions du panneau d'inspection. La
  sélection d'un type devenu masqué se ferme. Visite guidée : étape
  supplémentaire `tour.display` (cible = bouton), cible ajoutée aux
  `tourTargets`. Panneau replié par défaut, Échap le referme, focus visible.
- v0.4.3 (le signalement persiste — vérification multi-angles exigée) : la
  répartition radiale passe en DENSITÉ VOLUMÉTRIQUE UNIFORME (rayon ∝
  ∛u borné par la coquille de profondeur) — même épaissie, une coquille
  garde une densité de bord (projection ∝ épaisseur traversée) qui se lit
  encore croissant ; une boule pleine se projette en cœur lumineux à
  contour régulier. La vérification visuelle multi-angles (4 quarts de
  rotation + métrique d'uniformité azimutale) fait partie du plan de
  vérification de cette révision.
- Hors scope : aucun nouveau réglage, aucune publication marketplace dans ce
  mandat (installation locale seulement), pas de refonte visuelle, le
  canevas reste volontairement sombre dans les deux schémas (support de
  l'œuvre — documenté dans styles.css), aucune permission nouvelle.

## 3. Chosen Shape & Surfaces

Forme inchangée : un onglet `kind: "app"` + serveur de page (le plus petit
forme capable d'une vue 3D interactive et d'activité en direct). Surfaces :

- `dashboard.pages` : entry `server.ts`, ui `server/index.html`.
- `dashboard.tabs` : `neural` (app, icône `hub`).
- `dashboard.tours` : `neural-tour` (source `tour.json`, trigger
  `first-open`) — exigé, pas de retrait d'opt-out.
- `dashboard.tourTargets` : `tour.map`, `tour.search`, `tour.legend`,
  `tour.refresh`, `tour.help`.
- `configs[]` : mêmes trois clés (profondeur, max_noeuds, sessions_contenu) ;
  le plafond de `max_noeuds` passe de 1500 à 3000 (v0.4.1, libellé à jour).
- Aucune permission, aucun coffre, aucun cron, aucun outil, aucun hook.

## 4. Architecture, Navigation Map & File Plan

- `server/server.ts` — entrée unique : réglages purs (`num`, `optionsOf`),
  copie contractuelle du constructeur de graphe (les installations figées
  renomment les fichiers, aucun import relatif depuis l'entrée — un test
  d'égalité buildGraph serveur ≡ UI garde la synchronisation), client MCP
  minimal (version partagée via `PLUGIN_VERSION`), ventilation racine+zones
  partagée (`fetchZones`) par la carte et le diff d'activité, cache graphe
  (mémoire + `graph.json` écrit en temporaire chmod 600 puis renommé
  atomiquement sous `ctx.dataDir(true)`, TTL 10 min, service périmé marqué
  `stale:true` en cas de passerelle morte, drapeau `degraded` quand le repli
  « list » a servi), et `definePluginServer` :
  - `ui: { routes: ["/"], html: () => import("./index.html") }`.
  - `GET /api/graph[?refresh=1]` (owner par défaut) ; `GET /api/memory?uri=`
    (owner) — URI validée avant tout (400), état « non configuré » 200.
  - `ws /api/ws` (owner, trames ≤ 4096 o) : sujet hub `activity` ; à
    l'ouverture, instantané `{type:"activity",events,now}` puis marche
    immédiate si le cache est périmé ; diffusion à chaque marche terminée ;
    horodatage `lastWalkAt` avancé même en échec (une passerelle morte n'est
    pas sondée toutes les 5 s par le timer).
  - `onStart` : timer 5 s — ne marche que si des clients sont abonnés et
    ≥ 15 s depuis la dernière marche ; nettoyage via `rt.signal`.
  - `selfTest(t)` hermétique : réglages (défauts/bornage), graphe (fixture),
    listing paginé + URI enfant, frontières d'auth (401/403), état « non
    configuré » 200, URI invalide 400. Zéro réseau, zéro disque hôte,
    zéro sous-processus.
  - `/api/ping` et `/api/activity` supprimés (plus de sondage HTTP côté
    client).
- `server/net.ts` — moteur de rendu (réécriture performance, API conservée) :
  projections en tableaux typés indexés, sprites de lueur pré-rendus par
  couleur de palette, vignette mise en cache (recréée au resize),
  nébuleuses recalculées au plus toutes les 20 trames (statiques au repos),
  arêtes tracées par lots (paliers d'alpha × type), `isPhysicsActive()`,
  auto-rotation et pulsations dépendantes du temps, pulsation de sélection
  éteinte après ~1,6 s, et effets continus (impulsions, scintillement,
  ondulations, onde d'activité) effacés en mouvement réduit — le nœud touché
  passe alors à l'ambre sans animation. Physique inchangée (repos O(n²) sous
  800 nœuds).
- `server/graph.ts` + copie dans `server.ts` — logique inchangée depuis
  v0.3.0 SAUF le clamp `maxNodes` porté à 3000 dans les DEUX copies (v0.4.1)
  (toute évolution future se répercute dans les deux copies, contrat de
  figeage, garde-fou d'égalité dans test/graph.test.ts).
- `server/app.ts` — client : WebSocket dérivé de `document.baseURI` (URL
  relative), reconnexion à backoff exponentiel borné (1→30 s) + gigue,
  fermé quand `document.hidden`, rouvert au retour ; horodatage d'activité
  calé sur l'horloge du serveur (`now` du premier message — un client
  d'avance ne supprime pas les flashs) ; gouverneur d'images (60 i/s si
  physique active, caméra en mouvement, flash d'activité, interaction ou
  sélection récente — sinon ~30 i/s) ; badge « structure seule » sur le
  drapeau `degraded` de `/api/graph` ; restitution du focus au canevas à la
  fermeture du panneau ; bouton « Visite guidée »
  (`window.openbot?.tours?.offer?.("neural-tour")`, feature-check, bouton
  masqué sans pont de visites) ; sondage HTTP supprimé.
- `server/index.html` — attributs `data-ob-tour` sur canevas, recherche,
  légende, rafraîchissement et bouton d'aide ; badges d'état avec
  `role="status"` (activité, structure seule, carte partielle, cache
  antérieur).
- `server/styles.css` — variables inchangées + mappage
  `:root[data-ob-theme]` (suivi du thème du tableau de bord) ; pied de page
  enveloppant à toute largeur (aucun débordement horizontal) ; spinner
  statique en mouvement réduit.
- `tour.json` — visite bilingue en/fr, 5 étapes sur cibles réelles.
- `tsconfig.json` (racine, HORS files[]) — strict, `noUncheckedIndexedAccess`,
  `paths` vers `/opt/open-bot/node_modules/@open-bot/plugin-server`,
  `typeRoots` vers `/opt/open-bot/ts/node_modules/@types`.
- Tests : `smoke.test.ts` (contrat framework + visite + manifeste),
  `test/graph.test.ts`, `test/settings.test.ts` (réécrit pour
  `optionsOf`), `test/server.test.ts` (instances jetables port hors
  4740-4759, passerelle factice, WebSocket, jetons jetables).
- Navigation map : page unique `/` — aucune navigation interne hors états
  (overlay de chargement/erreur, panneau d'inspection, recherche). Aucun
  href racine-absolu, fetch relatifs uniquement (`api/graph`, `api/memory`,
  `api/ws`).

## 5. UX, Responsiveness & States

- États : chargement (spin + « Interrogation de la mémoire… »), erreur
  (message + Réessayer), non configuré, carte vide, avis `stale` /
  `carte partielle` / `structure seule` (mode dégradé sans métadonnées,
  annoncé par badge `role="status"`) ; aucun rechargement automatique,
  aucune boucle de requêtes (reconnexion WS bornée, fermée hors vue) ;
  pied de HUD enveloppant à toute largeur (pas seulement mobile).
- Bureau / split-pane étroit / mobile 390×844 : HUD haut et bas enveloppent,
  recherche 55 % de largeur max, panneau plein-largeur bas sur mobile,
  `scrollWidth <= clientWidth` partout ; canevas tactile (orbite, pincement).
- Clavier : flèches orbite, +/− zoom, 0/R recadrer, Échap ferme panneau et
  recherche ; focus visible ; aria-labels (recherche via label sr-only,
  canevas, fermeture panneau, boutons).
- Thème : clair par défaut, sombre en `prefers-color-scheme`, puis
  `:root[data-ob-theme]` suit les jetons du tableau de bord ; habillage suit
  le thème, canevas sombre fixe (documenté). Langue : `?lang=` (fr défaut),
  aucun sélecteur maison.
- Copies FR/EN complètes dans `STR` (app.ts) ; visite et cibles bilingues.

## 6. Guided Tour Plan (exigé — onglet app)

- `tour.json` : id `neural-tour`, version 1, titre « Guided tour · Visite
  guidée », étapes bilingues {en, fr} (`title`, `description`), `page:
  "app:neural"`, cibles `tour.map`, `tour.search`, `tour.legend`,
  `tour.refresh`, `tour.help` (une action claire par étape, aucun secret,
  aucun PII, aucune étape d'écriture — pas de `.simulate()` ni
  `.register()` nécessaires).
- Déclencheurs : `first-open` (manifeste) + bouton « Visite guidée » dans
  le pied de HUD appelant `openbot.tours.offer("neural-tour")`
  (feature-check, dégradation propre sans pont).
- `dashboard.tourTargets[]` déclare les cinq cibles (métadonnées publiques,
  exemples fictifs).
- Vérifications : chaque cible `data-ob-tour` correspond à exactement un
  élément visible du DOM rendu ; bouton d'aide cliquable sans erreur ;
  test `*.test.ts` sur `id`, `version ≥ 1`, bilingue, slugs d'étapes
  uniques, pages valides.

## 7. Verification & Live Landing Plan

1. Conseil de révision source unanime (Security, Good practices, UI/UX,
   Directive) AVANT toute exécution.
2. `ob-sandbox` : `tsc --noEmit -p tsconfig.json` zéro erreur ; `bun test`
   (smoke + tours + purs) ; `ob-plugin compat-test` (selfTest zéro port).
3. `ob-plugin test`, `ob-plugin validate`, `ob-plugin doctor` — budgets et
   gardes locaux propres.
4. Simulator cadré (`ob-plugin dev` sous `ob-process`) — quatre portes :
   - A : atterrissage propre, settle 3–5 s, zéro erreur console, zéro
     401/403/404/5xx inattendus, `diagnosticsUrl` → `ok:true`, zéro
     requête échappée, zéro boucle.
   - B : bouton Rafraîchir, recherche, panneau (clic nœud, Voir plus,
     fermeture), aide (visite) ; auth négative (`authMode:"public"` → 403,
     `expired` → état calme) ; langue fr/en propagée ; permissions refusées
     sans exception non captée ; recharge du cadre propre.
   - C : débordement zéro à desktop, 400×800 et mobile 390×844 ; captures
     clair/sombre inspectées.
   - D : chaque `data-ob-tour` unique et visible ; bouton d'aide sans
     erreur console.
5. `ob-plugin install --path` puis santé installée : `/healthz` 200, page
   200 sans `/_bun/hmr`, 401 sans jeton / 200 avec jeton propriétaire,
   `compat-test` sur l'instantané installé, log sans crash.
6. Stress-test (3-5 cas) : chemin heureux, réglages par défaut/absents,
   entrées hostiles (URI longue/unicode sur /api/memory), passerelle morte
   (stale), second chargement sans corruption ; défauts au `ob-report`.

## 8. Privacy & Safety

- Aucun secret ni PII dans les sources (placeholders uniquement) ; le cache
  `graph.json` contient des extraits de mémoire → fichier chmod 600 sous
  `~/.open-bot/pages-data/viking-neural/`.
- Jetons uniquement via l'environnement du serveur de page (framework) ;
  jamais imprimés ni transmis ailleurs ; `selfTest` et tests sur instances
  jetables (ports hors 4740-4759, HOME temporaires, nettoyage après
  assertion du chemin temporaire).
- Permissions minimales inchangées : aucune.
