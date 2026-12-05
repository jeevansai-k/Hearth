// Applies Hearth's appearance before the first paint. Dark unless the person chose
// Light or Match system in Settings; shared by every window through localStorage.
(function () {
  var KEY = "hearth-theme";
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  // ?theme=light|dark previews a look without saving it (screenshots, the website's demo)
  var forced = /[?&]theme=(dark|light)\b/.exec(location.search);
  function pref() {
    if (forced) return forced[1];
    try { return localStorage.getItem(KEY) || "dark"; } catch (e) { return "dark"; }
  }
  function apply(fade) {
    var p = pref();
    var t = p === "system" ? (mq.matches ? "dark" : "light") : p;
    var root = document.documentElement;
    if (root.dataset.theme === t) return;
    if (fade && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.classList.add("theme-fade");
      setTimeout(function () { root.classList.remove("theme-fade"); }, 420);
    }
    root.dataset.theme = t;
    document.dispatchEvent(new CustomEvent("hearth-theme", { detail: t }));
  }
  apply(false);
  mq.addEventListener("change", function () { if (pref() === "system") apply(true); });
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(true); });
  window.hearthTheme = {
    get: pref,
    set: function (v) { try { localStorage.setItem(KEY, v); } catch (e) {} apply(true); },
  };
})();
