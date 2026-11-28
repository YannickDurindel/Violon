# OMR : PDF de `Partitions/` → morceaux jouables (mode « Jouer »)

Les PDF sont la **source de vérité**. Ce dossier les transcrit avec [Audiveris](https://github.com/Audiveris/audiveris)
(reconnaissance optique de partitions), convertit le MusicXML en morceau Violon et contrôle automatiquement le résultat.

```
Partitions/*.pdf ──run-omr.mjs──▶ out/<id>/*.mxl ──build-songs.mjs──▶ data/songs/<id>.json + index.json
                    (Audiveris)    (gitignoré)       (musicxml-to-song + validate-songs)
```

## Scripts

| Script | Rôle |
|---|---|
| `setup.sh` | Télécharge Audiveris (`.deb` Ubuntu 24.04) et `eng.traineddata`, extrait dans `vendor/` (gitignoré, pas de sudo, JRE embarqué). Idempotent. |
| `run-omr.mjs` | Passe chaque PDF de `data/pieces.json` à Audiveris en batch (`-batch -transcribe -export`). Reprenable (`out/<id>/DONE` ou `FAILED`), timeout par pièce, `--jobs N` (2 par défaut), `--only id,id`, `--force`, `--max-pages 10` (PDF plus longs : seules les premières pages, pièce marquée *partielle* ; Kreutzer : 4). |
| `musicxml-to-song.mjs` | MusicXML/`.mxl` → chanson (Node pur, sans dépendance). `node tools/omr/musicxml-to-song.mjs a.mxl [b.mxl…] --pretty`. |
| `validate-songs.mjs` | Contrôles automatiques ; `--write` met à jour `checks`/`confidence` des fichiers et `index.json`. |
| `build-songs.mjs` | `out/` → `data/songs/*.json` + `index.json` (150 pièces). `--only id,id`. N'écrase pas `confidence: "manual"`. |
| `make-report.mjs` | Génère `REPORT.md` (+ `report-findings.md`). |
| `compare-existing.mjs` | Compare les chansons existantes (`data/songs.json`) au résultat OMR des PDF. |

Tout rejouer : `tools/omr/setup.sh && node tools/omr/run-omr.mjs && node tools/omr/build-songs.mjs && node tools/omr/validate-songs.mjs && node tools/omr/make-report.mjs`.

## Format `data/songs/<pieceId>.json`

`pieceId, title, composer, category, bpm, beatsPerBar (en noires : 6/8 → 3), totalBeats, source ("OMR de Partitions/<fichier>"),
confidence ("auto" | "failed" | "manual"), checks{nom:{pass,detail}}, warnings[], meta{…}, notes:[[midi,start,dur],…]`
avec `start`/`dur` en noires, ligne monophonique triée. Compatible avec `normalizeSong()` (`notes.map(([midi,start,dur])=>({midi,start,dur}))`).

`data/songs/index.json` : `{pieceId, file, confidence, notes, bars, bpm, warnings[]}` pour les 150 pièces (`file: null` + raison si
non transcrite / non prise en charge, avec `unsupported: true` pour piano seul).

## Ce que fait le convertisseur

- Partie violon : nom *violin/violon/vln*, sinon première partie qui n'est pas un accompagnement ; piano seul → non pris en charge ;
  seule la **première portée** de la partie est lue.
- `divisions`, tempo (`<sound tempo>` ou métronome, sinon **90 + avertissement**), mesures à anacrouse, liaisons de prolongation fusionnées,
  silences, notes d'agrément ignorées, accords/doubles cordes → note la plus haute (skyline), tuolets (`<duration>` ou `time-modification`),
  plusieurs voix fusionnées en une ligne (la note haute gagne, jamais de ré-attaque en cours de note), instruments transpositeurs,
  reprises et 1res/2es fins développées une fois (D.C./D.S./Coda/Fine ignorés mais signalés), notes hors tessiture repliées par octaves
  (même règle que `foldIntoRange`).
- `clef-octave-change` : les hauteurs MusicXML sont absolues, elles sont donc prises telles quelles (avertissement).
- Audiveris découpe parfois une page en plusieurs « mouvements » (`*.mvt1.mxl`, `mvt2`…) : ils sont concaténés dans l'ordre et héritent
  de la métrique/armure.
- Métrique mal lue (ex. 9/8 lu 6/8) : si ≥ 50 % des mesures non vides ont une même durée différente, elle est adoptée (avertissement).

## Contrôles (`confidence: "auto"` seulement si TOUS passent)

`notes` ≥ 8 · `wholeBars` (la pièce finit sur une mesure complète, anacrouse admise) · `barFill` ≥ 90 % des mesures dont la somme des durées = la mesure ·
`range` ≤ 3 % de notes hors tessiture G3–E7 · `tempo` 30–220 · `complete` (pas de PDF tronqué à `--max-pages`) ·
`finalNote` sur la tonique/dominante (majeur ou relatif mineur) de l'armure · `leaps` ≤ max(2, 1 %) sauts > 2 octaves ·
`length` 2–70 mesures par page.

**« auto » ne veut pas dire « vérifié »** : une mesure sur dix peut être fausse sans faire échouer `barFill`. Les chansons `failed` sont écrites
quand même (pour qu'un humain/agent les répare) ; une fois corrigée, passer `confidence` à `"manual"` pour qu'elle ne soit plus écrasée.

Voir `REPORT.md` pour les résultats pièce par pièce, le cas Canon de Pachelbel et les faiblesses systématiques de l'OMR.
