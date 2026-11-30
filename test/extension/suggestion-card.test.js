import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { runScriptsInDom } from "../../test-support/extension-scripts.js";
import { drainEventLoopUntil } from "../../test-support/async.js";

const render = async (t, blockerCheck, multiple = false, suggestionKind = "new") => {
  const dom = new JSDOM('<input id="typing">', { url: "https://example.org/", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  let root;
  const attachShadow = dom.window.Element.prototype.attachShadow;
  dom.window.Element.prototype.attachShadow = function (options) { root = attachShadow.call(this, options); return root; };
  let onStorageChange;
  dom.window.chrome = { storage: {
    local: { get: async () => ({}) },
    onChanged: { addListener: (listener) => { onStorageChange = listener; } },
  }, runtime: { sendMessage: async ({ type }) => type !== "POLL_JOB_SUGGESTION" ? { ok: true } : ({ ok: true, deliveryId: "offer-1", jobs: [{
    jobUrl: "https://uk.indeed.com/viewjob?jk=fixture111", title: '<img src=x onerror="alert(1)"> Support',
    company: "Example", location: "London", pay: "£30,000", blockerCheck, suggestionKind, analysisLabel: "Edit CV",
  }] }) } };
  if (multiple) {
    const send = dom.window.chrome.runtime.sendMessage;
    dom.window.chrome.runtime.sendMessage = async (message) => {
      const response = await send(message);
      response.jobs?.push({ ...response.jobs[0], title: "Second local job", jobUrl: "https://uk.indeed.com/viewjob?jk=fixture222" });
      return response;
    };
  }
  dom.window.document.getElementById("typing").focus();
  await runScriptsInDom(dom.window, ["suggestion-card.bundle.js"]);
  await drainEventLoopUntil(() => Boolean(root?.querySelector("article")), { message: "Card did not render" });
  return { root, document: dom.window.document, window: dom.window, onStorageChange };
};

test("the extension card preserves typing focus, escapes website text and offers all requested actions", async (t) => {
  const { root, document } = await render(t, { status: "completed", findings: [
    { requirementQuote: "Driving licence required", explanation: "No licence is recorded." },
  ] });
  assert.equal(document.activeElement.id, "typing");
  assert.equal(document.getElementById("jsc-suggestion-host").shadowRoot, null);
  assert.equal(root.querySelector("img"), null);
  assert.equal(root.querySelector("summary").textContent, "1 potential blocker");
  assert.equal(root.querySelector("summary").parentElement.className, "has-blockers");
  assert.match(root.textContent, /Driving licence required/);
  const labels = [...root.querySelectorAll("button")].map((b) => b.textContent);
  assert.deepEqual(labels, ["Open job", "Analyse with CV Fit Advisor", "Mark as unsuitable", "Dismiss", "1 hour", "2 hours", "3 hours", "4 hours", "5 hours"]);
});

test("failed and incomplete checks never display a zero-blocker count", async (t) => {
  for (const status of ["unavailable", "incomplete"]) {
    const { root } = await render(t, { status });
    assert.ok(!root.textContent.includes("0 potential blockers"));
    assert.match(root.querySelector(".check-error").textContent, status === "incomplete" ? /incomplete/ : /failed or unavailable/);
  }
});

test("To apply reminders show the existing verdict and offer to view the saved assessment", async (t) => {
  const { root, document } = await render(t, { status: "unavailable" }, false, "toApply");
  assert.match(root.querySelector("small").textContent, /To apply/);
  assert.match(root.textContent, /CV Fit Advisor: Edit CV/);
  assert.ok([...root.querySelectorAll("button")].some((button) => button.textContent === "Open analysis"));
  assert.ok(!root.textContent.includes("Analyse with CV Fit Advisor"));
  assert.match(root.querySelector(".check-error").textContent, /failed or unavailable/);
  assert.equal(document.activeElement.id, "typing");
});

test("multiple suggestions use one compact top-right card with browsing controls", async (t) => {
  const { root, document } = await render(t, { status: "completed", findings: [] }, true);
  assert.equal(document.querySelectorAll("#jsc-suggestion-host").length, 1);
  assert.equal(root.querySelector("nav span").textContent, "1 of 2");
  assert.equal(root.querySelector('[aria-label="Previous suggested job"]').disabled, true);
  assert.equal(root.querySelector('[aria-label="Next suggested job"]').disabled, false);
});

test("disabling suggestions removes an already displayed card", async (t) => {
  const { document, onStorageChange } = await render(t, { status: "unavailable" });
  onStorageChange({ "indeed-recommendations-enabled": { newValue: false } }, "local");
  assert.equal(document.getElementById("jsc-suggestion-host"), null);
});

test("restoring a cached page restarts one polling interval on each visit", async (t) => {
  const { window } = await render(t, { status: "unavailable" });
  const timers = new Set();
  let nextTimer = 0;
  window.setInterval = () => { const id = ++nextTimer; timers.add(id); return id; };
  const clear = window.clearInterval.bind(window);
  window.clearInterval = (id) => { timers.delete(id); clear(id); };
  for (let visit = 0; visit < 2; visit++) {
    window.dispatchEvent(new window.PageTransitionEvent("pagehide", { persisted: true }));
    assert.equal(timers.size, 0);
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
    assert.equal(timers.size, 1);
  }
});

test("disabling during a pending poll prevents its response rendering", async (t) => {
  const { window, document, onStorageChange } = await render(t, { status: "unavailable" });
  onStorageChange({ "indeed-recommendations-enabled": { newValue: false } }, "local");
  let finish;
  const confirmations = [];
  window.chrome.runtime.sendMessage = (message) => {
    if (message.type === "POLL_JOB_SUGGESTION") return new Promise((resolve) => { finish = resolve; });
    confirmations.push({ ...message });
    return Promise.resolve({ ok: true });
  };
  onStorageChange({ "indeed-recommendations-enabled": { newValue: true } }, "local");
  onStorageChange({ "indeed-recommendations-enabled": { newValue: false } }, "local");
  finish({ deliveryId: "discarded", jobs: [{ title: "Must not render" }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.getElementById("jsc-suggestion-host"), null);
  assert.deepEqual(confirmations, [{ type: "CONFIRM_JOB_SUGGESTION", deliveryId: "discarded", shown: false }]);
});


test("all overridden blockers are distinguished from a check that found none", async (t) => {
  const { root } = await render(t, { status: "completed", findings: [], overriddenCount: 1 });
  assert.match(root.textContent, /All blockers overridden by you for this check/);
  assert.doesNotMatch(root.textContent, /No blockers found by the check/);
});
