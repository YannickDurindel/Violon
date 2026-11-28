# Architecture

Site statique, modules ES natifs, aucun build. Le HTML n'est jamais généré avec `innerHTML` : tout passe par `h()` (`js/core/ui.js`).

## Modules

```
index.html -> js/app.js  (store, mic, synth, routeur)
                 |-- js/features/*.js   (chargés à la demande : create(ctx) -> { mount, unmount })
                 |        |-- play.js --> play/session.js --> play/judge.js
                 |        |           --> play/renderer.js, play/library.js, play/virtual.js
                 |        |           --> play/stripplayer.js (bandes PDF défilantes, sans jugement)
                 |        |-- tuner.js, train.js --> core/detect.js
                 |-- core/audio.js (Mic, Synth) --> core/pitch.js, core/music.js
                 |-- core/store.js (localStorage)
```

Logique pure (testée sans navigateur) : `core/music|pitch|detect|store`, `play/song|midi|judge|session|virtual|library`. Code navigateur : `core/audio.js`, `core/ui.js`, `play/renderer.js`, `features/*`.

`ctx` (créé dans `app.js`) donne aux écrans : `store`, `mic`, `synth`, `toast`, `announce`, `navigate`, `openSettings`, `VERSION`. Routes : `accueil`, `accordeur`, `entrainement[/gammes|exercices]`, `jouer[/<id>][?demo]`, `repertoire`, `progres`. Les anciens `#gammes` et `#exercices` sont redirigés. Chaque écran est instancié une fois, masqué (`hidden`) quand on le quitte, et `unmount()` libère le micro.

## Flux de données du mode Jouer

```
micro -> AnalyserNode -> detectPitch (YIN) -> PitchTracker -> frame {t, freq, voiced}
      -> play.js handleFrame -> PlaySession.pushFrame
requestAnimationFrame -> PlaySession.tick(now) -> judgeNote -> événements (note, beat, finish)
                      -> RollRenderer.draw(snapshot)
fin -> summarize() -> recap -> store.recordSession -> écran Progrès
```

`Mic` est un compteur de références par propriétaire : plusieurs écrans peuvent le demander, il est coupé quand plus personne ne l'utilise.

## Modèle temporel

- Horloge : `performance.now()/1000` pour les images micro, pour `tick` et pour `start`.
- `PlaySession` garde une table de segments `{tStart, beatStart, rate}` (temps réel -> position en temps musical) ; la pause et le mode attente ajoutent un segment de vitesse 0.
- Compensation de latence : une image capturée à `t` est placée à `beatAt(t - latency)`. `latency` vaut `settings.latencyMs` (120 ms par défaut), 0 en démo. Le jugement d'une note attend `fin + latence + 0,13 s`.
- Décompte : une mesure par défaut (aucun en mode attente). L'image de hauteur stockée est `{ts, freq, voiced}` avec `ts` en secondes de partition ; seules 4 s sont gardées.
- `judgeNote` : fenêtre `[début - min(0,12 s, 25 %), fin + min(0,08 s, 20 %)]` ; une note est « touchée » si la hauteur reste dans la tolérance « near » assez longtemps (35 % de la durée, entre 60 ms et 400 ms). Résultat : perfect, good, off, miss (points 1 / 0,85 / 0,5 / 0). Tolérances (cents, pass/near) : débutant 30/60, standard 20/45, exigeant 12/35.

## État

`createStore()` (`core/store.js`) : `{ v, settings, progress }` dans `localStorage` (clé `violon.data`), tolérant aux erreurs (mode privé, quota, JSON corrompu : repli en mémoire), `subscribe`, export/import JSON, maximum 500 séances. Les statistiques sont des fonctions pures (`computeStats`). Pas d'autre état global ; les écrans gardent leur état local.

## PWA et hors ligne

`sw.js` précache la liste `SHELL` (HTML, CSS, JS, données, MIDI, icônes) à l'installation ; stratégie réseau d'abord avec repli sur le cache pour le shell ; les PDF de `Partitions/` sont mis en cache à la première ouverture. Un test d'intégrité vérifie que chaque module JS est dans `SHELL` et que la version de `sw.js` égale `js/version.js`. Quand une nouvelle version est installée, un toast invite à recharger.
