# Viking Neural — carte neuronale 3D de la mémoire OpenViking

Transforme l'arborescence de la mémoire OpenViking du bureau en carte
interactive tridimensionnelle, dans un style « réseau neuronal » : nœuds
lumineux sur fond noir, impulsions d'énergie, étoiles en parallaxe,
nébuleuses par zone, navigation orbitale et panneau d'inspection avec
lecture complète.

## Nouveautés 0.5.1

- **Réglages à effet immédiat** : changer `profondeur`, `max_noeuds` ou
  `sessions_contenu` invalide le cache au prochain chargement de la carte —
  plus besoin d'attendre les 10 minutes du cache (le bouton Rafraîchir force
  toujours une reconstruction immédiate).

## Nouveautés 0.5

- **Panneau « Affichage »** dans le HUD : afficher/masquer les étiquettes, le
  décor (étoiles, nébuleuses), les impulsions, l'arborescence, les liens
  sémantiques et l'activité en direct — et ne garder que certains **types de
  nœuds** (9 puces colorées). Les liens, la recherche, le clic et les
  connexions respectent les filtres.

## Nouveautés 0.4.2

- **Sphère pleine** : les coquilles de profondeur sont épaissies (0,7r–1,3r)
  pour remplir le volume — un arbre dont les profondeurs se concentrent ne
  produit plus une coquille creuse qui se lit comme une demi-sphère ; le
  contraste de profondeur des nœuds et des liens est atténué et la caméra
  recule d'un cran.

## Nouveautés 0.4.1

- **Sphère complète** : le placement initial est normalisé (rayon borné par la
  profondeur maximale, zones en segments d'azimut couvrant les 360°) — le
  nuage forme une vraie sphère au lieu d'une demi-sphère.
- **Plafond de nœuds relevé à 3000** : le gouverneur de performance le permet.

## Nouveautés 0.4

- **Serveur migré sur le framework `@open-bot/plugin-server`** (auth
  propriétaire par défaut, CORS cadre opaque, /healthz, WebSocket encadrés,
  auto-test hermétique — la plomberie est portée par l'hôte).
- **Performance** — le lag de la 0.3.0 est corrigé des deux côtés :
  - l'activité en direct passe du sondage HTTP (une marche complète de la
    mémoire toutes les ~4 s par onglet ouvert — la source du lag) à un
    **WebSocket** : la passerelle n'est marchée qu'au plus toutes les 15 s
    et seulement quand l'onglet est visible ;
  - côté rendu : lueurs pré-rendues (plus de `shadowBlur` par nœud),
    dégradés mis en cache, arêtes tracées par lots, projections en tableaux
    typés, et un gouverneur d'images (~30 i/s au repos, 60 i/s en interaction).
- **Visite guidée bilingue** (fr/en) : lancement à la première ouverture et
  bouton « Visite guidée » dans le pied de page.
- **Réglages à nouveau effectifs** : la 0.3.0 lisait l'ancienne clé
  `configs` ; le fichier écrit par le tableau de bord utilise `settings`
  (lues désormais via le framework). `profondeur`, `max_noeuds` et
  `sessions_contenu` s'appliquent vraiment.
- Mode dégradé annoncé : si la passerelle ne fournit plus les métadonnées
  d'arbre, la carte affiche un badge « structure seule » au lieu d'un
  ticker silencieux.
- Thème : l'habillage suit les jetons du tableau de bord (`data-ob-theme`),
  le canevas reste le support sombre de l'œuvre. Mouvement réduit respecté :
  impulsions, scintillement et ondulations s'effacent, les couleurs restent.

## Nouveautés 0.3

- **Activité en direct** : quand la mémoire est écrite (remember, edit,
  write), les nœuds touchés flashent en ambre avec une onde, leurs liens
  s'illuminent et un ticker « ACTIVITÉ » apparaît dans le pied de page.
- Sur une passerelle qui n'expose plus les métadonnées d'arbre (mode
  « list » seul), la carte reste disponible en mode structure ; l'activité
  en direct et les synapses sémantiques y sont réduites (voir CONFIG.md).

## Nouveautés 0.2

- Impulsions d'énergie voyageant le long des arêtes (cyan = lien sémantique).
- Champ d'étoiles en parallaxe et nébuleuses teintées par zone (composition additive).
- Ondulation à la sélection ; étiquettes sur fond sombre translucide.
- Cadrage automatique au percentile 90 : la caméra se rapproche du noyau dense.

![Carte neuronale de la mémoire OpenViking — nœuds lumineux, légende par type et HUD (recherche, activité, avis d'état)](screenshot.png)

*Capture réelle : la mémoire du bureau en carte neuronale, avec la légende
par type de nœud, la recherche et le HUD d'état (activité en direct, carte
partielle, structure seule, cache antérieur).*

## Ce que fait le plugin

- Un onglet « Mémoire neuronale » sur le tableau de bord.
- Lit l'arborescence via la passerelle OpenViking du bureau — aucune clé à fournir.
- Espace 3D navigable : glisser pour pivoter autour du réseau, molette ou
  pincement pour zoomer, double-clic pour recadrer ; dérive lente automatique
  (désactivée si « réduire les animations »).
- Deux familles de liens : la hiérarchie (blancs) et des liens sémantiques
  entre éléments de textes proches (cyan).
- Couleurs par type de nœud (mêmes teintes, dégradé cohérent) : zones, dossiers,
  mémoires, préférences, entités, ressources, habiletés, sessions.
- La taille des nœuds reflète l'importance : connexions et volume de contenu
  (le pourcentage s'affiche dans le panneau d'inspection).
- Clic sur un nœud : panneau de détails ; bouton « Voir plus » pour lire le
  contenu complet de la mémoire.
- Recherche, panneau de détails ; l'interface suit la langue du tableau de bord
  (français par défaut).

## Vie privée

- Le rendu se fait dans votre navigateur ; le contenu de la mémoire ne quitte
  pas le bureau.
- Cache local de 10 minutes sous `~/.open-bot/pages-data/viking-neural/`.
- Aucune donnée personnelle dans le code source.

## Réglages (optionnels)

Sur la page Plugins de ce bureau :

- `profondeur` — niveaux d'arborescence explorés (défaut 5).
- `max_noeuds` — plafond de nœuds affichés (défaut 400).
- `sessions_contenu` — afficher le contenu des dossiers sessions en poussière
  grise (défaut : activé ; désactiver pour une carte souvenirs uniquement).

## Tests

`bun test` couvre le contrat du framework (`verifyPluginServer` + auto-test
hermétique zéro port), la construction du graphe (déduplication, arêtes
parent→enfant, synapses, plafond, déterminisme des codes), les réglages
(défauts, chaînes du tableau de bord et bornage), la visite guidée
(bilinguisme, slugs uniques, cibles `data-ob-tour` présentes dans le DOM) et
des instances jetables du serveur de page face à une passerelle factice
(healthz, 401/403/404, chemin heureux avec cache écrit, WebSocket d'activité
avec instantané et refus d'upgrade sans jeton, modes dégradés de la
passerelle, instance sans jetons, cache périmé servi avec avis).
