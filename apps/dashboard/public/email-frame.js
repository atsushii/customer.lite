// SPDX-License-Identifier: AGPL-3.0-only
// The email frame of a send step's preview (ADR 0072). The dashboard embeds this page with
// sandbox="allow-scripts", so it runs in an opaque origin and cannot reach the dashboard. It takes
// the email's HTML from the dashboard by postMessage, only from its parent window, and shows it
// in an inner frame with every sandbox flag set: no script, form, popup or navigation. The inner
// document inherits this page's policy, which lets inline styles and https: images through and
// nothing else. A classic script: a module script would be fetched with CORS from the opaque origin.
"use strict";
(function () {
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", "Email");
  document.body.appendChild(frame);
  // The HTML shown, and whether the frame's next load is its own. A link followed in the email
  // is stopped by the policy, which leaves an error page in the frame: any other load shows the
  // email again, so the preview stays.
  var html = null;
  var showing = false;
  function show(next) {
    html = next;
    showing = true;
    frame.srcdoc = next;
  }
  frame.addEventListener("load", function () {
    if (showing) showing = false;
    else if (html !== null) show(html);
  });
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (data === null || typeof data !== "object" || typeof data.html !== "string") return;
    show(data.html);
  });
})();
