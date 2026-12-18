// Pre-paint theme bootstrap. Must stay a same-origin external script: the server's
// CSP (script-src 'self') blocks inline <script> blocks in index.html.
try {
  var __saved = localStorage.getItem("sm.arc.theme.v2");
  if (!["mist", "periwinkle", "sunset", "glacier", "midnight", "ember"].includes(__saved)) {
    var __legacy = localStorage.getItem("sm.arc.theme");
    if (__legacy === "midnight" || __legacy === "ember") __saved = __legacy;
    else if (__legacy) __saved = "mist";
    else __saved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "midnight" : "mist";
  }
  document.documentElement.dataset.theme = __saved;
  var __tc = document.querySelector('meta[name="theme-color"]');
  // Pre-paint only (stylesheet may not be ready yet); keep in sync with `--page-bg`
  // in styles.css. Runtime theme switches read the computed CSS variable instead.
  var __bgs = { mist: "#e9ecf1", periwinkle: "#dde3f6", sunset: "#f2d5c9", glacier: "#d8ecf3", midnight: "#14161f", ember: "#121217" };
  if (__tc && __bgs[__saved]) __tc.setAttribute("content", __bgs[__saved]);
} catch (e) {}
