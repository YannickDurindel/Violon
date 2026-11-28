// Classic (non-module) script loaded before the app. It only exists to explain WHY the app
// did not start, instead of leaving "Chargement…" on screen forever:
//  - opened from file:// (ES modules and the service worker cannot work there),
//  - a browser too old for ES modules,
//  - app.js never loaded (offline first visit, blocked request, syntax error).
(function () {
  if (!document.getElementById("boot")) return;

  function explain(title, detail, withReload) {
    var el = document.getElementById("boot");
    if (!el) return;                       // the app started in the meantime
    while (el.firstChild) el.removeChild(el.firstChild);
    var h = document.createElement("h1"); h.textContent = title;
    var p = document.createElement("p"); p.textContent = detail;
    el.appendChild(h); el.appendChild(p);
    if (withReload) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "btn"; b.textContent = "Recharger";
      b.addEventListener("click", function () { location.reload(); });
      el.appendChild(b);
    }
  }

  if (location.protocol === "file:") {
    explain("Ouvrez Violon via un serveur web",
      "Cette application ne peut pas fonctionner en double-cliquant sur index.html (fichier local). " +
      "Dans le dossier du projet, lancez « python3 -m http.server 8000 » puis ouvrez http://localhost:8000.", false);
    return;
  }
  if (!("noModule" in HTMLScriptElement.prototype)) {
    explain("Navigateur trop ancien",
      "Essayez une version récente de Chrome, Firefox, Safari ou Edge.", false);
    return;
  }
  setTimeout(function () {
    explain("Le chargement prend du temps…",
      "Vérifiez votre connexion internet puis rechargez la page. Si le problème persiste, videz le cache du navigateur.", true);
  }, 10000);
})();
