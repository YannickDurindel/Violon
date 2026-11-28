# Violon

Application web (en français) pour apprendre le violon : accordeur, gammes, exercices de justesse, mode **Jouer** avec notes défilantes, répertoire de partitions PDF et suivi des progrès. Aucun compte, aucun serveur : tout tourne dans le navigateur et le son du micro n'est jamais envoyé.

## Fonctionnalités

- **Accordeur** : détection de la note et de l'écart en cents, cordes à vide, son de référence.
- **Entraînement** : gammes et exercices de justesse, jugés avec le micro.
- **Jouer** : les notes défilent vers une ligne de lecture ; chaque note est jugée sur la justesse et le rythme. Modes *tempo* et *attente*, vitesse réglable, travail d'une section en boucle, import de fichiers MIDI, violoniste virtuel (`#jouer/<id>?demo`) pour essayer sans violon.
- **Répertoire** : plus de 150 partitions PDF (`data/pieces.json`, dossier `Partitions/`).
- **Progrès** : série de jours, minutes par semaine, meilleur score et étoiles par morceau.
- **Réglages** : diapason, exigence de justesse, sensibilité et décalage du micro, export/import/effacement des données.
- **PWA** : installable, fonctionne hors ligne (service worker `sw.js`).

## Démarrage rapide

Site statique, sans étape de build :

```
python3 -m http.server 8000
# puis ouvrir http://localhost:8000/
```

Le micro exige `localhost` ou HTTPS.

## Scripts

| Commande | Rôle |
| --- | --- |
| `npm test` | tests unitaires (`node --test`, `tests/*.test.js`) |
| `npm run test:e2e` | tests de bout en bout Playwright (Chromium, faux micro) |
| `npm run fixtures` | régénère les fichiers WAV du faux micro (`tests/e2e/fixtures/`) |
| `npm run test:all` | les deux |
| `npm run serve` | serveur statique sur le port 8000 |

Première fois : `npm ci` puis `npx playwright install chromium`.

## Plan des dossiers

```
index.html, sw.js, manifest.webmanifest
js/app.js            routeur par hash, menu, dialogue Réglages
js/config.js         interrupteurs de déploiement
js/core/             music, pitch (YIN), detect, store (localStorage), audio (Mic, Synth), ui (h())
js/play/             song, midi, judge, session, virtual, library, renderer (moteur « Jouer »)
js/features/         un fichier par écran (home, tuner, train, play, repertoire, progress, settings)
css/                 base.css, components.css, views/*.css
data/                songs.json (morceaux jouables), pieces.json (PDF)
Midi/  Partitions/   fichiers MIDI et PDF
tests/               tests unitaires ; tests/e2e/ = Playwright
tools/               make-violin-wav.mjs (fixtures audio)
docs/                ARCHITECTURE, TESTING, CONTRIBUTING
```

## Comment fonctionne « Jouer »

Le micro produit des images de hauteur (`Mic`, YIN + `PitchTracker`). `PlaySession` (sans DOM) transforme le temps réel en position dans la partition, compense la latence (`settings.latencyMs`, 120 ms par défaut) et, quand une note est terminée, `judgeNote` la note selon la justesse (cents) et l'attaque. Le résumé donne un pourcentage et 0 à 3 étoiles (≥ 50 % : 1, ≥ 75 % : 2, ≥ 90 % : 3). Détails dans [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Partitions PDF défilantes (bandes)

Les 150 morceaux du répertoire se jouent dans « Jouer » : `tools/strips/build.py` découpe chaque PDF en bandes (une portée de violon par système, `strips/<id>/<n>.webp`, manifestes `data/strips/<id>.json`) et `js/play/stripplayer.js` les met bout à bout en une longue ligne qui défile sous un trait de lecture, au tempo choisi (la durée d'une mesure = temps par mesure × 60 / bpm). Les bandes viennent de votre PDF, donc elles sont correctes par construction. Un morceau qui a des notes vérifiées (`data/songs.json`, ou `data/songs/index.json` quand il existe) s'ouvre en mode notes jugées avec un bouton « Partition originale (PDF) » ; les autres ouvrent les bandes. Voir `tools/strips/README.md`.

## Ajouter un morceau

Dans `data/songs.json`, ajouter une entrée :

- **Notation** : `{ "id", "title", "composer", "category", "level", "bpm", "beatsPerBar", "license", "source", "notation": "G4:1 A4:1 r:1 B4:2 | ..." }` (`NOM:temps`, `r:temps` pour un silence, `|` décoratif).
- **MIDI** : déposer le fichier dans `Midi/`, ajouter `"midi": "Midi/fichier.mid"` (et `"track"` si besoin) à la place de `notation`, puis ajouter le fichier à la liste `SHELL` de `sw.js`.

Les catégories sont celles de `CATEGORIES` dans `js/play/library.js`. Lancer `npm test`.

## Déploiement

GitHub Pages : publier la racine du dépôt (branche, dossier `/`). Les chemins sont relatifs, le site fonctionne en sous-dossier. À chaque release, augmenter la version dans `js/version.js` **et** `sw.js` (un test vérifie qu'elles concordent).

**Version commerciale** : dans `js/config.js`, mettre `showRestrictedScores: false` pour ne lister que les partitions libres de droits (les arrangements « Pop & films » sont à droits réservés). Vérifier aussi les licences de `data/songs.json`.

## Navigateurs

Navigateurs récents avec modules ES, Web Audio, `getUserMedia` et `<dialog>` : Chrome, Edge, Firefox, Safari (iOS 15+). Les tests automatiques ne couvrent que Chromium.

## Confidentialité

Le son est analysé localement, ni enregistré ni transmis. Les réglages et la progression sont stockés dans le `localStorage` de l'appareil (exportables). Aucun compte, aucun suivi.
