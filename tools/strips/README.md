# Strips : une bande par système de la partition PDF

`build.py` découpe chaque PDF de `Partitions/` (liste : `data/pieces.json`) en **bandes** : un recadrage de la
portée de violon de chaque système, avec ses nuances, doigtés, liaisons et lignes supplémentaires. Le lecteur de
l'application (`js/play/stripplayer.js`) les met bout à bout et les fait défiler comme un prompteur.

## Utilisation

```sh
python3 tools/strips/build.py                       # toutes les pièces (reprend là où il s'est arrêté)
python3 tools/strips/build.py --only a-thousand-years --force
python3 tools/strips/build.py --shard 0/2 &         # deux travailleurs en parallèle
python3 tools/strips/build.py --shard 1/2
python3 tools/strips/build.py --sheet 0 1 2         # planches-contact (6 pièces par lot) dans --debug
python3 tools/strips/build.py --index-only          # régénère data/strips/index.json et REPORT.md
```

Dépendances : `pdftoppm` / `pdftotext` (poppler), Pillow, numpy. Rien n'est écrit dans `Partitions/`.

## Méthode

1. Rendu en niveaux de gris à 170 dpi (relancé à un dpi plus élevé si les portées sont trop petites).
2. Lignes de portée : projection des pixels sombres par ligne, bandes fines, puis groupes de 5 lignes
   régulièrement espacées (`staves.py`). L'étendue horizontale est la plus longue plage continue (une case
   de repère ou un numéro de page à gauche n'en fait pas partie).
3. Systèmes : deux portées reliées par un trait vertical à gauche (barre de système / accolade) forment un système.
   On garde la **première portée** (violon seul, ou violon + piano). Plus d'une portée par système → avertissement.
   Les PDF « piano seul » ou « guitare » sont `unsupported`.
4. Recadrage vertical : coupe au milieu du plus grand blanc entre la portée et sa voisine (nuances, tempo en haut,
   paroles en bas restent avec la bonne portée).
5. Échelle : chaque bande est ramenée à une portée de 64 px de haut (même taille de notes d'une pièce à l'autre).
6. Barres de mesure : segments verticaux fins traversant les 4 interlignes (les hampes ne les traversent pas tous).

## Sorties

- `strips/<id>/<n>.webp` : bandes en niveaux de gris (WebP qualité 88).
- `data/strips/<id>.json` : `{ pieceId, file, pages, dpi, staffHeightPx, systems:[{img,width,height,staffTop,staffHeight,staffStart,bars,page,y}], warnings, status }`
  (`status` : `ok`, `needs-review`, `unsupported`).
- `data/strips/index.json` : résumé des 150 pièces. `tools/strips/REPORT.md` : tableau et pièces à vérifier.
