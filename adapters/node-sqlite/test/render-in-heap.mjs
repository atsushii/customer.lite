// SPDX-License-Identifier: AGPL-3.0-only
// Renders and tracks one html part, for render-heap.test.ts, which starts it as a worker with
// a Workers isolate's heap. Core's sources are read as they are: Node strips their types, and the
// hook adds the `.ts` or `/index.ts` their imports leave out.
import { enableCompileCache, registerHooks } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

// Each case starts a new worker, which would otherwise strip the types of all of core's sources
// again: Node's compile cache keeps them, so a worker after the first starts in about half the time.
enableCompileCache();

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      try {
        return next(`${specifier}.ts`, context);
      } catch {
        return next(`${specifier}/index.ts`, context);
      }
    }
  },
});
const { linkTracking, renderEmail, rewriteTrackedLinks, trackingKeyRing } =
  await import("@customer-lite/core");

const ballast = Array.from({ length: workerData.ballastMb * 8 }, (_, i) =>
  new Array(16_384).fill(i + 0.5),
);
const tracking = linkTracking({
  keys: trackingKeyRing([{ kid: "k1", secret: "test-only-fake-signing-key-one-0000000000" }]),
  trackingOrigin: "https://t.example",
  appOrigin: "https://app.example",
  otherServedOrigins: [],
});
const rendered = renderEmail(
  { subject: "s", body: "b", html: workerData.html },
  { customer: { id: "c", email: null, attributes: { x: workerData.x } }, event: null },
);
if ("oversized" in rendered) {
  parentPort.postMessage("oversized");
} else {
  rewriteTrackedLinks({ text: rendered.text, html: rendered.html }, tracking, {
    projectId: "prj_1",
    messageId: "msg_1",
  });
  parentPort.postMessage("tracked");
}
// Read last, so it stays live throughout.
if (ballast.length < 0) throw new Error();
