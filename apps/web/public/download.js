// Download page. No data leaves the browser. downloads/config.json (optional) may hold {"testflightUrl": "https://testflight.apple.com/join/..."}.
(function () {
  var apk = document.getElementById("apk");
  fetch("/downloads/northgate-hris.apk", { method: "HEAD" })
    .then(function (r) {
      var type = r.headers.get("content-type") || "";
      if (!r.ok || type.indexOf("text/html") === 0) throw new Error("missing");
    })
    .catch(function () {
      apk.setAttribute("aria-disabled", "true");
      apk.removeAttribute("href");
      apk.className = "btn";
      apk.style.opacity = "0.5";
      document.getElementById("apk-note").hidden = false;
    });
  fetch("/downloads/config.json")
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) {
      if (c && typeof c.testflightUrl === "string" && c.testflightUrl.indexOf("https://") === 0) {
        var t = document.getElementById("testflight");
        t.href = c.testflightUrl;
        t.hidden = false;
      }
    })
    .catch(function () {});
  var deferred = null;
  var btn = document.getElementById("install");
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    btn.hidden = false;
    document.getElementById("install-note").hidden = true;
  });
  btn.addEventListener("click", function () {
    if (!deferred) return;
    deferred.prompt();
    deferred.userChoice.finally(function () { deferred = null; btn.hidden = true; });
  });
})();
