# Viking Neural — carte neuronale 3D de la mémoire OpenViking

Transforme l'arborescence de la mémoire OpenViking du bureau en carte
interactive tridimensionnelle, dans un style « réseau neuronal » : nœuds
lumineux sur fond noir, impulsions d'énergie, étoiles en parallaxe,
nébuleuses par zone, navigation orbitale et panneau d'inspection avec
lecture complète.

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

![Carte neuronale de la mémoire OpenViking — 300 nœuds, 441 liens, légende par type et HUD « carte partielle »](screenshot.png)

*Capture réelle : la mémoire du bureau en 300 nœuds et 441 liens, avec la
légende par type de nœud et le HUD (recherche, comptes, avis « carte
partielle »).*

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

`bun test` couvre la construction du graphe (déduplication, arêtes
parent→enfant, synapses, plafond, déterminisme des codes), les réglages
(défauts et bornage, chemin sans configuration) et une instance jetonne du
serveur de page face à une passerelle factice (healthz, 401 sans jeton ou
`dev-preview`, chemin heureux avec cache écrit, route hostile, instance sans
jeton configuré, cache périmé servi avec avis quand la passerelle est morte).
