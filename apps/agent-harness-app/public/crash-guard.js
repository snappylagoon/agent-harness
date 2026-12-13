// Runs before the app (a classic script in index.html, allowed by the CSP: script-src 'self'): if the page fails before React shows anything
// (a module that does not load, an error while the app starts), the window would stay blank white. This keeps the errors it sees and, when
// #root is still empty after a short wait, writes them into the page as plain text with a reload button. Nothing here runs once the app has
// drawn something. `window.__crashGuardDelayMs` is the wait in milliseconds (the tests shorten it).
(function () {
  // installed once per page; evaluating the file again (the tests do) only clears what was seen
  if (window.__crashGuard) {
    window.__crashGuard.seen.length = 0;
    return;
  }
  var seen = [];
  window.__crashGuard = { seen: seen };
  function remember(text) {
    if (seen.length < 5) {
      seen.push(String(text));
    }
  }
  window.addEventListener("error", function (event) {
    var target = event && event.target;
    if (target && target !== window && (target.src || target.href)) {
      remember("could not load " + (target.src || target.href));
    } else {
      remember((event && event.error && event.error.stack) || (event && event.message) || "error");
    }
  }, true);
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event && event.reason;
    remember((reason && reason.stack) || reason || "unhandled rejection");
  });
  function show() {
    var root = document.getElementById("root");
    if (!root || root.childNodes.length > 0) {
      return;
    }
    var box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.setAttribute("data-crash-guard", "");
    box.style.cssText = "font-family: system-ui, sans-serif; max-width: 42rem; margin: 3rem auto; padding: 0 1.5rem; line-height: 1.5";
    var title = document.createElement("h1");
    title.style.cssText = "font-size: 1.1rem; margin: 0 0 .5rem";
    title.textContent = "The app did not start";
    var note = document.createElement("p");
    note.textContent = seen.length === 0 ? "Nothing was drawn and no error was reported. Reloading usually fixes a stale development cache." : "The page stopped before it drew anything:";
    var details = document.createElement("pre");
    details.style.cssText = "white-space: pre-wrap; overflow: auto; max-height: 50vh; font-size: .8rem; background: rgba(127,127,127,.15); padding: .75rem; border-radius: .5rem";
    details.textContent = seen.join("\n\n");
    var reload = document.createElement("button");
    reload.type = "button";
    reload.textContent = "Reload";
    reload.addEventListener("click", function () {
      window.location.reload();
    });
    box.appendChild(title);
    box.appendChild(note);
    if (seen.length > 0) {
      box.appendChild(details);
    }
    box.appendChild(reload);
    root.appendChild(box);
  }
  window.addEventListener("load", function () {
    window.setTimeout(show, typeof window.__crashGuardDelayMs === "number" ? window.__crashGuardDelayMs : 4000);
  });
  window.__crashGuardShow = show;
})();
