# Tests

## Pyramide

1. **Unitaires** (`npm test`, `tests/*.test.js`, node:test, ~2 s) : musique, détection de hauteur, session/jugement avec horloge simulée, store, MIDI, bibliothèque, et `integrity.test.js` (PDF listés dans `data/pieces.json` présents, précache du service worker complet, versions concordantes).
2. **Bout en bout** (`npm run test:e2e`, Playwright, Chromium) : `smoke.spec.js` (une route = un test, bureau et `@mobile`), `lesson.spec.js` (une leçon complète avec le vrai pipeline), et les specs de chaque fonctionnalité.

## Faux micro

Chromium remplace le micro par un fichier WAV (`--use-file-for-fake-audio-capture`). Le vrai chemin est donc exercé : Web Audio, YIN, tracker, session, jugement.

```js
import { fakeMic, trackErrors, goto, waitForRecap, seedStore } from "./helpers.js";
test.use(fakeMic("ode-96"));
test("...", async ({ page }) => {
  await seedStore(page, { progress: { seenWelcome: true } });   // avant goto
  await goto(page, "jouer/ode-a-la-joie");
  await page.getByRole("button", { name: "Démarrer" }).click();
  const r = await waitForRecap(page);   // { accuracy, stars, perfect, good, off, miss, avgCents }
});
```

Le fichier démarre quand la page ouvre le micro (clic sur Démarrer). Helpers : `fakeMic`, `trackErrors`, `goto`, `seedStore`, `readStore`, `setViewport`, `waitForRecap`, `readRecap`, `hasHorizontalOverflow`, `FIXTURES`.

## Fixtures (`tools/make-violin-wav.mjs`)

Générées de façon déterministe (bruit à graine fixe, ~4 s) par `global-setup.js`, régénérées si le générateur ou `data/songs.json` change ; ignorées par git.

| Nom | Contenu |
| --- | --- |
| `a4` | La4 continu |
| `open-strings` | Sol, Ré, La, Mi à vide |
| `scale-g` | gamme de Sol, une note toutes les 0,9 s |
| `ode-96` | Ode à la joie à 96 bpm, une mesure de décompte, juste |
| `ode-96-sharp` | idem, 40 cents trop haut |
| `ode-96-late` | idem, chaque note 180 ms en retard |
| `ode-96-wrong` | idem, une fausse note (demi-ton) par mesure |
| `silence` | 30 s de silence |

Les démos sans son : `#jouer/ode-a-la-joie?demo`.

## Déboguer un échec e2e

- `npx playwright test <fichier> --project=desktop --reporter=line` ; `--headed` pour voir ; `--debug` pour le pas à pas.
- Captures et traces : `test-results/` ; `npx playwright show-trace test-results/<test>/trace.zip` ; rapport : `npx playwright show-report`.
- `window.__violon` expose `{ ctx, route }` dans la page.
- Chaque worktree choisit son propre port (hash du dossier). Un serveur resté en arrière-plan peut bloquer le port : le tuer, puis relancer.
- En CI : les artefacts `playwright-report` et `playwright-traces` sont téléversés en cas d'échec.
