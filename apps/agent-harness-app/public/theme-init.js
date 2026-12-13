// Runs before the first paint (a classic script in index.html, allowed by the CSP: script-src 'self'): puts the theme class on the root so a
// dark window never flashes light. The key and the three steps are those of src/features/theme/Theme.ts (tests/app/Theme.test.ts keeps them equal).
(function () {
  var choice = "system";
  try {
    var stored = window.localStorage.getItem("agent-harness-theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      choice = stored;
    }
  } catch (error) {
    // A blocked storage keeps the default.
  }
  var dark = choice === "dark" || (choice === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.add(dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
})();
