# État du projet Violon — fin de session du 28 novembre 2026

Document de reprise : lisez-le en entier avant de continuer. Il dit où en est le travail, ce qui est vérifié ou non, et dans quel ordre poursuivre.

## 1. En deux phrases
Le site en ligne (https://yannickdurindel.github.io/Violon/) sert encore l'**ancienne version** (branche `main`, un seul `index.html`). Toute la **refonte** est sur la branche **`rebuild`** (11 PR fusionnées dedans) ; elle n'a **pas** été envoyée sur `main`, et l'utilisateur doit l'approuver avant que cela arrive.

## 1 bis. Incident du 28 novembre, 15 h 24 (à lire)
Le propriétaire du dépôt a ouvert et fusionné lui-même la PR #12 (`omr-pipeline`) **dans `main`** (+ ouvert #13 `strips-scroll` et #14 `rebuild`, vers `main`). Or `omr-pipeline` était parti de la **première version de la refonte** (commit `4faca05`, avant la fusion des 11 unités) : le site en ligne est donc devenu « refonte ancienne + OMR », avec la vue **Barres** (blocs), sans `staff.js`, ni la vue Partition noir sur blanc (version 1.0.0). C'est la cause des « blocs » vus en ligne.
Correction : `main` a été fusionné dans `rebuild` (seul conflit : `.gitignore`), le test d'intégrité exclut `data/songs/` et `data/strips/` du préchargement hors-ligne, 210 tests passent. **La PR #14 (`rebuild` → `main`) est fusionnable** ; la fusionner remet la bonne version en ligne (portée noir sur blanc, Canon corrigé, 1.1.0). Attendre que la CI de #14 soit verte. **Ne pas fusionner #13** tant que les images ne sont pas compressées et l'intégration terminée.
Titres des 14 PR renommés (le `gh pr edit` échoue à cause de l'API Projects classic ; utiliser `gh api -X PATCH repos/…/pulls/N -f title=…`).

## 2. Préférences de l'utilisateur (à respecter)
- Parle **français** ; l'interface de l'application est en français.
- **Il ne vend pas l'application** : on peut utiliser les partitions protégées (arrangements pop/film). `showRestrictedScores` reste à `true` dans `js/config.js` ; l'audit de licences (`docs/LICENSES.md`) est de l'information, pas une obligation.
- **Ses PDF sont la référence.** Il a constaté que le « Canon de Pachelbel » jouable ne correspondait pas à son PDF (mon erreur : un MIDI externe pris sans comparaison). Règle : **ne jamais livrer un morceau jouable sans l'avoir comparé à son PDF**, et dire honnêtement ce qui n'est pas vérifié.
- Veut de **vraies partitions** qui défilent (clé, armure, notes sur portée), **pas des blocs**. Réglages demandés : notes noires sur fond blanc, portée plus petite et plus large (≈ 16 temps à l'écran, défilement plus lent). C'est fait (vue « Partition », défaut de Jouer ; « Barres » est l'ancienne vue).
- Veut **tous les morceaux** du répertoire dans Jouer. Il accepte le défilement des lignes de son PDF (« juste la ligne, les unes après les autres ») comme solution de secours ; il préfère les notes sur portée quand elles sont fiables. Pas besoin de LaTeX : la portée est dessinée par `js/play/staff.js` (police Bravura).

## 3. Ce qui est fait (branche `rebuild`, dernier commit : voir `git log`)
Application sans étape de build, modules ES, 5 écrans : Accordeur, Entraînement (gammes + exercices), **Jouer**, Répertoire (150 PDF), Progrès + Réglages ; hors-ligne (PWA), pages légales, CI (`.github/workflows/ci.yml`).
- **189 tests unitaires** (`npm test`) et une suite Playwright (~110 tests) avec un **faux micro** alimenté par des fichiers WAV générés (`tests/e2e/`, `tools/make-violin-wav.mjs`). Dernier passage complet : 105 réussis, 2 échecs (corrigés depuis), 3 ignorés ; certains tests lents sont instables quand la machine est chargée.
- PR GitHub #1 à #11 : toutes **fusionnées dans `rebuild`** (unités : moteur de jeu #1, licences #2, micro/pitch #3, bibliothèque de morceaux #4, design/accessibilité #5, écrans+store #6, accordeur/entraînement #7, PWA/shell #8, E2E/CI/docs #9, notation sur portée #10, écran Jouer #11).
- Corrections faites en fusionnant : conflits `sw.js`, double gestion des flèches clavier, détecteur de notes « écoute continue » basé sur le temps (marche sur appareil lent, tolère le vibrato), titres de page, version 1.1.0, crédit Bravura.
- Corrigé après la fusion : vue Partition (noir sur blanc, plus petite, plus large), **Canon de Pachelbel** refait d'après le PDF.

## 4. Vérification des morceaux jouables contre les PDF
Outils : `tools/verify/staff_heads.py` (une ligne de portée, ré majeur) et `tools/verify/check_song.py <pdf> <idMorceau>` (général ; ne compare que lettre + octave ; rate les notes à tête creuse ; ne lit ni armure ni rythme).

| Morceau | Résultat |
|---|---|
| Canon de Pachelbel | **conforme** à `Canon.pachelbel.pdf` : OMR + mesures 11 et 14 corrigées à la main, puis les 8 lignes de la page confirmées à 100 % par `staff_heads.py` (sauf le ré final en ronde, vérifié à l'œil). Rythmes : bornés par des mesures de 4 temps exactes (sauf 15 et 17 : silence de croche), pas comptés ligne par ligne. Tempo 70 choisi (absent du PDF). |
| Red Apple Rag | cohérent (107 notes sur 108 de la page retrouvées dans l'ordre ; la chanson a les reprises déroulées) |
| Soldier's Joy | cohérent (66 sur 67 ; la première note diffère : si au lieu de fa, à regarder) |
| Gavotte (Martini) | 8 premières mesures conformes à l'œil ; l'outil automatique échoue sur ce PDF violon + piano (10 pages) → **reste non vérifié** |
| Ode à la joie | aucun PDF ne correspond (celui du répertoire est la partie du violon 2 d'un arrangement ; le lien `song` a été retiré de `data/pieces.json`) |
| Ave Maria (Gounod) | aucun PDF ne correspond (le PDF du répertoire est celui de Schubert) |
| Mélodies écrites de mémoire (Au clair de la lune, Frère Jacques, Twinkle, Jingle Bells, Mary Lamb, Hot Cross Buns, Row Row Row, Joyeux anniversaire, cordes à vide…) | **jamais comparées à une partition** (airs traditionnels) |

## 5. Travail en cours — deux branches poussées, **aucun agent ne tourne** (tout a été arrêté)
Les dossiers de travail sont dans `/home/yannick/Documents/Violon/.claude/worktrees/` (ignoré par git). Les `tools/omr/vendor` (Audiveris, 305 Mo) et `tools/omr/out` (120 Mo) n'existent que là-bas ; les recréer avec `tools/omr/setup.sh` si le dossier disparaît.

### a) OMR : PDF → notes (branche `omr-pipeline`, dossier `agent-abb84bbc4bc186b76`)
- Audiveris (lecture optique de partitions) installé en local, convertisseur MusicXML → morceau (`tools/omr/musicxml-to-song.mjs`), validation (`validate-songs.mjs`), rapport.
- État : index de 150 pièces ; **49 « auto » (validées), 101 « failed »** ; 99 fichiers `data/songs/*.json` générés ; 143 dossiers de sortie. Traitement **interrompu, reprenable** (`node tools/omr/run-omr.mjs --jobs 3`, ne refait pas les pièces finies).
- **Découverte importante** : les étiquettes de marge « -1-, -2-… » (PDF de jouer-du-violon.com) sont lues comme des « parties » et font perdre des mesures ; il faut relancer ces pièces **sans reconnaissance de texte** (`TESSDATA_PREFIX=…/vendor/tessdata-none`). J'ai demandé à l'agent d'appliquer cela à tout le lot ; **vérifiez si c'est fait** (relire `tools/omr/README.md` et `REPORT.md`). Pour le Canon, le résultat sans OCR était complet ; seules deux mesures denses étaient fausses.
- À faire : relancer les « failed » (sans OCR d'abord), répartir les pièces encore en échec entre agents correcteurs (par type d'échec), vérifier chaque morceau avec `check_song.py`/à l'œil, puis fusionner.

### b) Défilement des lignes du PDF (branche `strips-scroll`, dossier `agent-a986bb73a08b55195`)
- Extraction des lignes de violon de chaque PDF (`tools/strips/`), manifestes dans `data/strips/` (**125 ok, 23 « à revoir », 2 non pris en charge** sur 150), lecteur `js/play/stripplayer.js`.
- **Images non commitées : 155 Mo** dans `strips/` (objectif de l'énoncé : < 25 Mo). Il faut compresser (WebP à qualité plus basse, niveaux de gris, réduction de taille) avant de les ajouter.
- Pas encore intégré à `js/features/play.js` ni à `sw.js` ; le test E2E `tests/e2e/strips.spec.js` n'est pas terminé. Consigne donnée : vue « notes » par défaut quand un morceau a des notes validées, sinon le défilement du PDF ; le lien jouable du Canon doit ouvrir la partition d'origine tant que ce n'est pas vérifié (désormais corrigé, donc les deux sont possibles).

## 6. Défauts connus et petites tâches
- Vue Partition sur téléphone : les noms de notes très serrés se chevauchent (« Mi Mi »). La légende de Jouer affiche encore les couleurs des cordes (utiles seulement en vue Barres).
- Le micro lit les images avec `requestAnimationFrame` (`Mic._loop`) : sous forte charge (23 images/s observées) les attaques sont détectées ~200 ms trop tard. Passer à un minuteur ou à un AudioWorklet.
- Suites des unités : `settings.js` devrait appeler `openDialog` de `js/core/ui.js` ; retirer les replis `isListable` dans home/répertoire ; Progrès/Accueil doivent utiliser `listImportedSongs/loadImportedSong` (bibliothèque d'import) ; Jouer doit appeler `saveImportedSong`.
- La page `404.html` ne fonctionne que si le site est servi à la racine d'un domaine ; le shell est en cache-first (changer `VERSION` dans `sw.js` **et** `js/version.js` à chaque publication — un test vérifie qu'ils sont égaux).
- Catalogue : 16 morceaux réellement jouables, pas 20-30 comme visé ; aucun nouveau MIDI Mutopia vérifié.
- Les dossiers `.claude/worktrees/agent-*` (11 unités déjà fusionnées + 2 en cours) peuvent être supprimés avec `git worktree remove` une fois inutiles (trois sont « locked »).

## 7. Étapes suivantes, dans l'ordre
1. Vérifier la limite d'usage ; ne lancer les gros traitements que si elle le permet (l'OMR est surtout du calcul local, peu coûteux en jetons).
2. **OMR** : relancer sans OCR les pièces à plusieurs « parties » ; relancer les `failed` ; assigner des agents correcteurs par type d'échec (somme des mesures fausse, tempo/métrique, partie violon mal choisie, scans) ; valider chaque morceau.
3. **Défilement PDF** : compresser les images (< 25 Mo au total), finir l'intégration dans Jouer (bibliothèque : les 150 pièces ; chaque pièce ouvre soit la vue notes soit le défilement), mettre en cache dans `sw.js`, terminer `strips.spec.js`.
4. **Fusionner** `omr-pipeline` et `strips-scroll` dans `rebuild` (conflits probables : `data/pieces.json`, `data/songs.json`, `sw.js`, `play.js`, `library.js`). Faire charger `data/songs/index.json` par `loadCatalog`.
5. Lancer `npm test` puis `npx playwright test --project=desktop` (long : ~7 min, instable si la machine est chargée).
6. Regarder les vrais écrans (capture Playwright : voir §8), notamment Jouer en vue Partition, à la largeur d'un téléphone.
7. **Demander l'accord de l'utilisateur** avant d'ouvrir `rebuild` → `main` : c'est cette fusion qui remplace le site en ligne.

## 8. Commandes utiles
```
cd /home/yannick/Documents/Violon         # branche rebuild
npm test                                  # 189 tests unitaires
npx playwright test --project=desktop     # tests navigateur (faux micro WAV, serveur auto sur un port propre au dossier)
python3 -m http.server 8765               # servir le site à la main : http://127.0.0.1:8765/index.html#jouer/canon-pachelbel?demo
python3 tools/verify/check_song.py Partitions/Red-Apple-Rag.pdf red-apple-rag --dpi 220
# Audiveris sur un seul PDF (depuis le dossier OMR) :
TESSDATA_PREFIX=<omr>/tools/omr/vendor/tessdata-none JAVA_TOOL_OPTIONS=-Xmx2g <omr>/tools/omr/vendor/root/opt/audiveris/bin/Audiveris -batch -transcribe -export -output /tmp/out -- Partitions/X.pdf
```
Mode démo (violoniste virtuel) : ajouter `?demo` à l'adresse d'un morceau.

## 9. Pièges
- `pkill -f <motif>` peut tuer votre propre commande shell si le motif apparaît dans la ligne de commande : arrêter les processus par numéro.
- Ne jamais commiter `app/` (build Flutter, `.env`), `cours/` (livres Suzuki), `.claude/`, `tools/omr/vendor`, `tools/omr/out`, les images `strips/` non compressées. Ils sont exclus par `.gitignore` / `.git/info/exclude`.
- Les agents lancés en parallèle ont rencontré la limite d'usage de 5 heures : prévoir de leur renvoyer un message (`SendMessage`) pour qu'ils reprennent, ou relancer à partir de leurs branches.
- Les captures d'écran de travail sont dans `/tmp/claude-1000/shots/` (peuvent disparaître).
