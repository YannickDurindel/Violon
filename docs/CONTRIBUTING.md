# Contribuer

## Conventions

- **Pas de `innerHTML`**, nulle part : construire le DOM avec `h()` (`js/core/ui.js`).
- **Interface en français** (textes, `aria-label`, messages d'erreur). Code et commentaires en anglais.
- Modules ES natifs, pas de dépendance d'exécution, pas d'étape de build. Toute nouvelle dépendance de développement doit être justifiée.
- Garder la logique pure (sans DOM ni Web Audio) dans `js/core` et `js/play`, avec un test unitaire.
- Un nouveau fichier JS doit être ajouté à `SHELL` dans `sw.js` (le test d'intégrité le vérifie) ; une release incrémente `js/version.js` et `sw.js`.
- **CSS** : `css/base.css` (variables, mise en page, en-tête), `css/components.css` (composants partagés), `css/views/<écran>.css` (propre à un écran). Ne pas styler un écran depuis le fichier d'un autre.
- Accessibilité : éléments natifs, noms accessibles, focus visible, annonces via `announce()`.

## Tests

`npm test` doit rester vert ; ajouter un test e2e pour tout parcours utilisateur (voir [TESTING.md](TESTING.md)). La CI (`.github/workflows/ci.yml`) lance les deux.

## Commits et PR

Messages à l'impératif, en anglais, une ligne de titre courte puis un corps expliquant le pourquoi. Une branche par sujet, une PR vers `rebuild` (ou la branche d'intégration), jamais de push direct sur `main`. Décrire dans la PR ce qui a été testé.
