# Licences du répertoire — rapport d'audit

> **Ceci est une analyse de risque, pas un avis juridique.** Elle repose sur ce qui est lisible dans les PDF et leurs métadonnées (mentions de source, copyright, générateur) et sur les durées de protection usuelles (UE : vie de l'auteur + 70 ans). Faites valider la décision finale par un juriste en propriété intellectuelle avant de vendre.

Données : `data/pieces.json` (150 partitions). Chaque entrée porte désormais `composer`, `died` (année de décès quand elle est utile), `source`, `rights` (`pd`, `cc-by-sa`, `reserved`, `unknown`) et `licenseNote`. Le champ `license` historique (`public` / `cc` / `restricted`) en est dérivé : `pd` → public, `cc-by-sa` → cc, le reste → restricted. Par prudence, tout ce qui est douteux est classé `reserved` ou `unknown`, donc restreint.

Commande de contrôle : `node tools/audit-licenses.mjs` (tableau complet, code de sortie non nul si une entrée est incomplète). Les tests `tests/licensing.test.js` font respecter ces règles.

## 1. Synthèse

| Statut (`rights`) | Nombre | Dans la build commerciale (`showRestrictedScores = false`) |
|---|---|---|
| `pd` — domaine public | 52 | oui |
| `cc-by-sa` — Mutopia, CC BY-SA | 3 | oui, avec attribution |
| `unknown` — domaine public probable mais édition non vérifiée | 14 | non |
| `reserved` — droits réservés | 81 | non |
| **Total** | **150** | **55 visibles** |

Par catégorie : Pop & films 61 (tous `reserved`) ; Classique 76 (50 `pd`, 3 `cc-by-sa`, 14 `unknown`, 9 `reserved`) ; Noël 8 (`reserved`) ; Folk 5 (2 `pd`, 3 `reserved`).

Origine des 81 `reserved` : jouer-du-violon.com (arrangements « Marie Leloup ») 72, Maylis Messagier 2, fiddlerman.com 2, candelon.weebly.com 1, sans source identifiable 4 (dont Newzik).

## 2. À GARDER (aucune obligation particulière)

- 3 partitions Mutopia en domaine public par décision du transcripteur : Eccles (sonate en sol mineur), Red Apple Rag, Soldier's Joy (air traditionnels, Mutopia).
- 1 scan ancien : Bach, Partita n°2 (Chaconne), composition de 1720, mais **le scan n'indique aucune source** : à confirmer (probablement une édition ancienne d'IMSLP).
- 48 éditions violinsheetmusic.org d'œuvres dont le compositeur est mort avant 1956 (Bach, Beethoven, Brahms, Bruch, Mozart, Paganini, Sarasate, Tchaïkovski, Vivaldi, Wieniawski, etc.). La composition est libre ; en revanche les conditions d'usage de la **mise en page** violinsheetmusic.org n'ont pas pu être vérifiées ici (les PDF n'en disent rien) : lisez les conditions du site, et conservez une trace de la date de vérification.

Pour la sécurité maximale, les compositeurs morts après 1900 mais avant 1956 (Accolay 1900, Braga, Bruch, Drigo, Elgar, Massenet, Mascagni, Saint-Saëns, Sarasate, Rieding, Seitz…) sont libres dans l'UE aujourd'hui, mais certains pays ont des durées plus longues (ex. 80 ans). Si vous visez ces marchés, retirez-les.

## 3. À GARDER AVEC ATTRIBUTION (CC BY-SA)

| Morceau | Éditeur / licence |
|---|---|
| Bach – Concerto BWV 1041 | Mutopia, © 2015 Federico Bruni et Javier Ruiz-Alma, CC BY-SA 4.0 |
| Martini – Gavotte | Mutopia, © 2011 Fabien Mirloup, CC BY-SA 3.0 |
| Paganini – Caprice n°24 | Mutopia, © 2015 Samuel Rummel, CC BY-SA 4.0 |

MIDI : le Canon de Pachelbel (Jim Paterson / mfiles.co.uk) et la Gavotte de Martini sont aussi sous CC BY-SA ; Ave Maria (Gounod), Soldier's Joy et Red Apple Rag viennent de Mutopia (domaine public ; la licence de l'édition Gounod est à reconfirmer sur mutopiaproject.org).

Implications du **partage dans les mêmes conditions** (SA) :
- Redistribuer un PDF CC BY-SA tel quel avec attribution et mention de la licence est permis, même dans un produit payant. Vous ne pouvez pas empêcher les autres de le partager.
- Si vous **adaptez** ces œuvres (le MIDI converti en notation interne dans `data/songs.json`, une version simplifiée…), l'adaptation doit rester en CC BY-SA, avec indication des modifications. Cela ne contamine pas le code de l'application, tant que le contenu CC reste identifiable comme des fichiers de données séparés. Une analyse juridique est recommandée si vous voulez être sûr de la frontière.
- La page `legal/credits.html` génère automatiquement ces mentions pour les pièces affichées.

## 4. À RETIRER AVANT DE VENDRE (ou à régulariser)

### 4.1 Droits réservés — 81 partitions (comportement par défaut : masquées dès que `showRestrictedScores = false`)

- **72 arrangements « Marie Leloup » (jouer-du-violon.com)** : Titanic, Shallow, Zombie, La vie en rose, Skyfall, Titanium, Wake Me Up, Game of Thrones, Star Wars, Seigneur des anneaux, Jurassic World, James Bond, Perfect, etc. Deux couches de droits : la **composition** (protégée : Williams, Zimmer, Horner, Sia, Ed Sheeran… ; certains auteurs sont décédés récemment, protection jusqu'en 2060+) et l'**arrangement/gravure** (protégé, mention « Copyright © Marie Leloup »). Y compris les arrangements de pièces classiques (Aria de Bach, Ave Maria, Canon, Pavane, Lac des cygnes, Minuit chrétiens, Douce nuit, Jingle Bells, Christophe Colomb…) : l'œuvre est libre, mais l'arrangement de Marie Leloup ne l'est pas.
- **fiddlerman.com** (Hedwig's Theme, He's a Pirate) : transcriptions de thèmes de John Williams et Klaus Badelt.
- **Maylis Messagier** (Boléro, Boléro facile) : arrangement protégé ; Ravel est mort en 1937 (libre dans l'UE, protégé aux États-Unis jusqu'à environ 2032).
- **candelon.weebly.com** (L'oiseau, série « Sébastien ») ; Chostakovitch Valse n°2 (mort en 1975, protégé dans l'UE jusqu'en 2045) ; Carol of the Bells (version Newzik, harmonisation probablement protégée) ; Harry Potter solo complet (source inconnue).
- **Marques et titres** : les noms de films et de séries (Harry Potter, Star Wars, Game of Thrones, Seigneur des anneaux, Jurassic World, Titanic, Pirates des Caraïbes…) sont des marques. Même avec une licence musicale, évitez-les dans votre marketing et vos captures d'écran, et ajoutez la mention « sans affiliation ».

Aucune de ces partitions ne doit apparaître dans une version vendue, sauf licence écrite (voir §7).

### 4.2 Statut inconnu (`unknown`) — 14 partitions, masquées par prudence

| Partitions | Pourquoi |
|---|---|
| Kreisler : Caprice viennois, La Gitana, Liebesfreud, Prélude et Allegro | Kreisler est mort en 1962 : protégé dans l'UE jusqu'en 2032 (libre aux États-Unis pour les œuvres publiées avant 1930). **À retirer** pour une vente dans l'UE |
| Russian Dance (Tchaïkovski, arr. Quinn Mason) | Arrangeur vivant ; licence de l'édition IMSLP à vérifier sur la page IMSLP |
| Clair de lune (quatuor, Violon I) | Arrangeur non indiqué ; vérifier la licence IMSLP |
| Brahms Danse hongroise n°5, Carnaval des animaux (violon 1 et 2), Danse de la Fée Dragée (piano), Monti Csárdás, Sérénade de Schubert | Compositeurs libres, mais scans sans source ni licence |
| Le Cygne (Saint-Saëns), Ode to Joy (violon 2) | Transcriptions sans crédit (MuseScore, application Notes) : probablement faites par un tiers, ou par vous ? Si elles sont de vous, passez-les en `pd`. |

Ces 14 entrées peuvent revenir dans la build commerciale dès que la source est établie : modifiez `rights` (et `license`) dans `data/pieces.json`.

## 5. Ce qu'il faut encore pour une build commerciale

1. **Basculer** `CONFIG.showRestrictedScores = false` dans `js/config.js` (valeur actuelle : `true`, inchangée, la décision vous revient). Un seul endroit ; le Répertoire masque alors toutes les pièces restreintes (liste, recherche, filtres, compteur) et la page de crédits n'affiche que les attributions des pièces visibles. Les PDF eux-mêmes restent dans `Partitions/` et resteraient téléchargeables par URL directe : **pour une vraie distribution commerciale, ne pas livrer les fichiers `reserved`/`unknown` du tout** (retrait du dépôt, ou liste d'exclusion dans le script de déploiement). Ce rapport ne supprime aucun fichier.
2. **Page de crédits et d'attribution** : `legal/credits.html` (générée depuis `pieces.json`), à lier dans l'application (pied de page ou Réglages : fichier non modifié par cette unité).
3. **Mentions légales** : compléter les placeholders `[Nom de l'éditeur]`, adresse, contact, médiateur, date, droit applicable dans `legal/*.html` ; ajouter les mentions obligatoires de votre pays (en France : identité de l'éditeur, hébergeur, TVA, médiation de la consommation, CGV si vente).
4. **Confidentialité / RGPD** : l'application n'envoie aucune donnée (audio traité localement, `localStorage` uniquement, pas de cookie ni de traceur). `legal/confidentialite.html` le dit. Si vous ajoutez un paiement, un compte, des statistiques ou un hébergement qui journalise les adresses IP, mettez la politique à jour, ajoutez la base légale, la durée de conservation et le sous-traitant, et traitez la bannière de consentement si des traceurs apparaissent.
5. **Marques** : ne pas utiliser les noms de films, de séries ou d'artistes dans le marketing ; ne pas copier d'illustrations officielles.
6. **Composants tiers** : aucune dépendance npm à l'exécution. Vérifiez les polices et icônes si vous en ajoutez.
7. **Conserver les preuves** : date et capture des conditions de violinsheetmusic.org et des pages Mutopia/IMSLP au moment de la vérification.

## 6. Vérifier en priorité (impact élevé)

1. Conditions d'usage de violinsheetmusic.org pour une redistribution commerciale de ses mises en page (48 partitions dépendent de ce point).
2. Origine du scan de la Chaconne de Bach.
3. Kreisler : ou bien retirer, ou bien ne vendre que hors UE.

## 7. Étapes suivantes recommandées

- **Remplacer les arrangements pop/films** par du contenu dont vous avez les droits : (a) vos propres arrangements originaux de mélodies du domaine public (traditionnels, classiques d'avant 1900, Noël ancien) ; (b) des partitions sous licence commerciale (contacter les éditeurs, ou Marie Leloup pour une licence d'arrangements ; la composition sous-jacente exige en plus une autorisation de l'éditeur musical/SACEM ou équivalent) ; (c) des partitions Mutopia/IMSLP aux licences explicitement ouvertes (CC0 / CC BY / CC BY-SA), avec attribution.
- **Enrichir le noyau libre** : Mutopia propose des centaines de pièces pour violon en domaine public ou CC.
- **Écrire à violinsheetmusic.org** pour obtenir une autorisation écrite.
- **Faire relire** les conditions et la politique de confidentialité par un juriste.
- Garder la build « personnelle » (`showRestrictedScores = true`) pour votre usage privé uniquement, jamais en ligne publique payante.

## 8. Fichiers MIDI (`Midi/`)

| Fichier | Origine | Licence |
|---|---|---|
| `pachelbel-canon.mid` | Mutopia, Jim Paterson (mfiles.co.uk), LilyPond 2.12 | CC BY-SA |
| `martini-gavotte.mid` | Mutopia, Fabien Mirloup, LilyPond 2.14 | CC BY-SA 3.0 |
| `gounod-ave-maria.mid` | Mutopia, LilyPond 2.18 | domaine public (à reconfirmer) |
| `soldiers-joy.mid` | Mutopia, LilyPond 2.4 (2004) | domaine public |
| `red-apple-rag.mid` | Mutopia, LilyPond 2.16 | domaine public |

Les autres morceaux de `data/songs.json` sont des airs traditionnels saisis en notation, sans enjeu. Note : le lien « Jouer » du Canon de Pachelbel pointe depuis un PDF `reserved` vers un MIDI libre (CC BY-SA) : cela fonctionne, mais le MIDI reste jouable même si le PDF est masqué.

## 9. Méthode

Chaque PDF a été lu (`pdftotext`, `pdfinfo`) pour y chercher les mentions de source, de copyright, d'arrangeur et de licence. Les 52 PDF `vsm-` sont des scans sans texte : classés d'après le compositeur (identifié par le nom de fichier) ; c'est la limite principale de cet audit. Les années de décès sont données de mémoire et doivent être confirmées pour les cas limites.
