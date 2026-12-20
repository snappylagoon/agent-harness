(function () {
  var choice = "system";
  try {
    var stored = window.localStorage.getItem("agent-harness-theme");
    if (stored === "light" || stored === "dark" || stored === "system") {
      choice = stored;
    }
  } catch (error) {
  }
  var dark = choice === "dark" || (choice === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.add(dark ? "dark" : "light");
  root.style.colorScheme = dark ? "dark" : "light";
})();
