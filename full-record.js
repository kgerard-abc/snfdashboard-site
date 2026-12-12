// Shows the site's full record on a home's or residence's own page, at that page's own address.
// The same file is used by snfdashboard (/home/CCN/) and alinspections (/residence/LICENSE_NO/).
//
// Those pages are plain HTML so Google can read them. This script, loaded at the end of the page as
//   <script src="/full-record.js" data-hash="#f-415031" data-check="#app h1"></script>
// loads the site itself (index.html and its scripts) and shows the same view as the main site at
// data-hash (/#f-CCN on the dashboard; on the assisted living site, that one residence, open). Nothing in
// index.html is copied, so the page always shows the current site.
//
// - The page keeps its own title (the main site changes the title; index.html reads START_TITLE).
// - If the visitor has already started reading the plain page (tapped, scrolled, or typed), the page is
//   not swapped under them. The plain page has its own button for the full record.
// - If anything fails (an old browser, a network error, an error in the site's script, or the record
//   doesn't appear), the plain page is put back as it was.
// - Links on the site lead to the main site, because the page gets <base href="/">. A different home or
//   view in the address (/home/415031/#harms, or opened later) goes to the main site too.
// - Coming Back to the page returns to where the visitor was, as on the main site.
(function () {
  "use strict";
  var me = document.currentScript;
  var hash = me && me.getAttribute("data-hash");
  if (!hash || !window.fetch || !window.DOMParser || !window.Promise || !document.body.replaceChildren) return;
  var root = location.origin + "/";
  if (location.hash && location.hash !== hash) { location.replace(root + location.hash); return; }
  var check = me.getAttribute("data-check");
  window.START_HASH = hash;
  window.START_TITLE = document.title;

  // Has the visitor started reading? Count taps, clicks, keys, and scrolling by hand (not the browser's
  // own scroll restoration).
  var engaged = false;
  var mark = function () { engaged = true; };
  ["pointerdown", "keydown", "wheel", "touchmove"].forEach(function (t) { window.addEventListener(t, mark, { passive: true, capture: true, once: true }); });

  var plainBody = null, plainStyles = [], added = [];

  function run(old) {
    // Re-create a script from index.html so the browser runs it, and wait for it before the next one.
    return new Promise(function (resolve) {
      var s = document.createElement("script");
      for (var i = 0; i < old.attributes.length; i++) {
        var a = old.attributes[i];
        s.setAttribute(a.name, a.name === "src" ? new URL(a.value, root).href : a.value);
      }
      if (!old.hasAttribute("src")) { s.text = old.textContent; document.body.appendChild(s); resolve(); return; }
      if (old.hasAttribute("async") || old.type === "module") { document.body.appendChild(s); resolve(); return; }
      s.async = false;
      s.onload = s.onerror = function () { resolve(); };
      document.body.appendChild(s);
    });
  }

  function restore(why) {
    // Put the plain page back exactly as it was.
    if (plainBody) {
      added.forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
      plainStyles.forEach(function (n) { document.head.appendChild(n); });
      document.body.replaceChildren.apply(document.body, plainBody);
      document.title = window.START_TITLE;
      window.scrollTo(0, 0);
    }
    if (window.console) console.log("Full record not shown; showing the plain page.", why);
  }

  function chain(list) {
    var p = Promise.resolve();
    list.forEach(function (s) { p = p.then(function () { return run(s); }); });
    return p;
  }

  function swap(doc, after) {
    var head = document.head;
    plainBody = [].slice.call(document.body.childNodes);
    plainStyles = [].slice.call(head.querySelectorAll("style"));
    var base = document.createElement("base"); base.href = "/"; head.insertBefore(base, head.firstChild); added.push(base);
    plainStyles.forEach(function (s) { s.parentNode.removeChild(s); });
    [].slice.call(doc.head.querySelectorAll('style, link[rel="stylesheet"], link[rel="preconnect"]')).forEach(function (n) {
      var c = document.importNode(n, true); head.appendChild(c); added.push(c);
    });
    var gc = document.querySelector("script[data-goatcounter]");
    document.body.replaceChildren();
    [].slice.call(doc.body.childNodes).forEach(function (n) { document.body.appendChild(document.importNode(n, true)); });
    if (gc) document.body.appendChild(gc);
    var y = history.state && typeof history.state.y === "number" ? history.state.y : null;
    var failed = null;
    var onErr = function (e) { if (!failed) failed = e.message || "script error"; };
    window.addEventListener("error", onErr);
    return chain(after.slice(0, after.mainAt)).then(function () {
      // The site's own script has run (it draws the record straight away). Is the record there?
      window.removeEventListener("error", onErr);
      if (failed || (check && !document.querySelector(check))) { restore(failed || "the record did not appear"); return; }
      window.addEventListener("hashchange", function () {
        if (location.hash && location.hash !== hash) location.replace(root + location.hash);
      });
      if (y !== null) { window.scrollTo(0, y); requestAnimationFrame(function () { window.scrollTo(0, y); }); }
      // Remember the place on the page, so coming Back returns to it (the dashboard also does this itself).
      var t = 0, save = function () { try { history.replaceState(Object.assign({}, history.state || {}, { y: Math.round(window.scrollY) }), ""); } catch (e) {} };
      window.addEventListener("scroll", function () { clearTimeout(t); t = setTimeout(save, 150); }, { passive: true });
      window.addEventListener("pagehide", save);
      return chain(after.slice(after.mainAt));
    });
  }

  fetch(root + "index.html").then(function (r) {
    if (!r.ok) throw new Error("index.html: " + r.status);
    return r.text();
  }).then(function (html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    var scripts = [].slice.call(doc.querySelectorAll("script")).filter(function (s) {
      var t = (s.type || "").toLowerCase();
      if (t && t !== "text/javascript" && t !== "module") return false;      // data blocks stay in the page
      if (s.hasAttribute("data-goatcounter")) return false;                     // the plain page already counts the visit
      if (/cloudflareinsights/.test(s.getAttribute("src") || "")) return false; // keep these pages light
      return true;
    });
    // The site's own script is marked <script data-app> in index.html (the site check makes sure it is there).
    var main = doc.querySelector("script[data-app]");
    if (!main || scripts.indexOf(main) < 0) throw new Error("no <script data-app> in index.html");
    var at = scripts.indexOf(main);
    // Files that come before the site's script (data.js on the dashboard) load while the plain page shows.
    // Small inline scripts before it act on the site's own markup, so they run after the swap, in order.
    var before = scripts.slice(0, at).filter(function (s) { return s.hasAttribute("src"); });
    var first = scripts.slice(0, at).filter(function (s) { return !s.hasAttribute("src"); }).concat([main]);
    var after = first.concat(scripts.slice(at + 1));
    after.mainAt = first.length;
    scripts.forEach(function (s) { s.parentNode.removeChild(s); });
    return chain(before).then(function () {
      // Someone already reading the plain page keeps it (its own button opens the full record), unless they
      // are coming Back to a full record they had scrolled.
      var cameBack = history.state && typeof history.state.y === "number";
      if (!cameBack && (engaged || (document.activeElement && document.activeElement !== document.body))) return;
      return swap(doc, after);
    });
  }).catch(restore);
})();
