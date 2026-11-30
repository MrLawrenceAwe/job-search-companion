(() => {
  globalThis.jobSearchWorkerModules ??= {};
  globalThis.jobSearchWorkerModules.createSuggestionDeliveryService = ({ bridgeConfig, requestBridgeJson, startCvFitSubmission, openAnalysis }) => {
    const contract = globalThis.jobSearchContracts.recommendations;
    const messages = globalThis.jobSearchContracts.messages;
    const stateKey = "indeed-suggestion-state";
    const { enabledKey } = globalThis.jobSearchContracts.suggestionDeliveryPreferences;
    const { indeedJobUrl, identityFromUrl } = globalThis.jobSearchContracts.jobUrls;
    const storageKeys = globalThis.jobSearchContracts.jobStorageKeys;
    const analyses = globalThis.jobSearchContracts.jobAnalyses;
    const eligibility = globalThis.jobSearchContracts.indeedToApply;
    const offerTimeoutMs = 15_000;
    const deliveryLifetimeMs = 24 * 60 * 60_000;
    let offer = null;
    const trusted = (sender) => sender.id === chrome.runtime.id && sender.frameId === 0
      && Number.isInteger(sender.tab?.id) && /^https?:\/\//.test(sender.url || "");
    const matchesSender = (delivery, sender) => delivery?.tabId === sender.tab.id
      && delivery.documentId === sender.documentId;
    const recentEntries = (history) => Object.fromEntries(
      Object.entries(history).sort((a, b) => b[1] - a[1]).slice(0, 1000),
    );
    const readCheck = async (job) => {
      try {
        const key = new URL(job.jobUrl).searchParams.get("jk");
        const { response, body } = await requestBridgeJson(`${bridgeConfig.bridgeOrigin}/suggestions/${key}/check`, { method: "GET" });
        const check = body?.blockerCheck;
        if (response.ok && body?.ok && contract.isCheckResponse(check, key)) {
          if (check.status !== "completed") return check;
          const blockers = globalThis.jobSearchContracts.blockers;
          const storageKey = blockers.storagePrefix + key;
          const local = (await chrome.storage.local.get(storageKey))[storageKey];
          if (!blockers.isRetainableResult(local) || local.checkedAt !== check.checkedAt ||
              !blockers.sameCheckInputs(local, check)) return check;
          const findings = blockers.getRemainingFindings({ ...check,
            overriddenRequirementQuotes: local.overriddenRequirementQuotes,
          });
          return { ...check, findings, overriddenCount: check.findings.length - findings.length };
        }
      } catch { /* Surface an unavailable check on the card, not a background error. */ }
      return { status: "unavailable" };
    };
    const poll = async (sender) => {
      if (!bridgeConfig.bridgeToken) return { ok: true };
      if (offer && Date.now() - offer.createdAt < offerTimeoutMs) return { ok: true };
      offer = null;
      const saved = await chrome.storage.local.get([stateKey, enabledKey]);
      if (saved[enabledKey] === false) return { ok: true };
      const now = Date.now();
      const state = saved[stateKey] || {};
      if (Number.isFinite(state.snoozedUntil) && now < state.snoozedUntil) return { ok: true };
      if (now - (state.lastSuggestedAt || 0) < contract.intervalMs) return { ok: true };
      const stored = await chrome.storage.local.get(null);
      const excluded = (identity) => eligibility.isExcludedFromDisplay(
        (kind) => stored[storageKeys.forJob(kind, identity)],
      );
      const toApply = Object.entries(stored).flatMap(([key, record]) => {
        const identity = storageKeys.parse(key);
        if (identity?.kind !== "analysis" || identity.platform !== "indeed" || !eligibility.isEligible({
          platform: identity.platform, analysis: record, excluded: excluded(identity),
        })) return [];
        const title = stored[storageKeys.forJob("title", identity)];
        return [{ jobUrl: indeedJobUrl("https://uk.indeed.com", identity.id),
          title: typeof title === "string" && title.trim() ? title.trim().slice(0, 300) : "Saved job — open listing",
          company: "", location: "", pay: "",
          analysisLabel: analyses.labelFor(record.verdict), analyzedAt: record.analyzedAt }];
      }).sort((a, b) => (state.reminderHistory?.[a.jobUrl] || 0) - (state.reminderHistory?.[b.jobUrl] || 0)
        || Date.parse(b.analyzedAt) - Date.parse(a.analyzedAt) || a.jobUrl.localeCompare(b.jobUrl));
      let feed = [];
      try {
        const { response, body } = await requestBridgeJson(`${bridgeConfig.bridgeOrigin}/suggestions`, { method: "GET" });
        if (response.ok && body?.ok === true && contract.isFresh(body, now)) feed = body.jobs;
      } catch { /* Saved reminders still work when collection is unavailable. */ }
      const history = Object.fromEntries(Object.entries(state.history || {})
        .filter(([, at]) => Number.isFinite(at) && now - at < 30 * 86400_000));
      const eligible = [];
      const selectedIds = new Set(toApply.map((job) => identityFromUrl(new URL(job.jobUrl)).id));
      const ordered = [...feed].sort((left, right) => Number(contract.isPriority(right)) - Number(contract.isPriority(left)));
      for (const job of ordered) {
        const identity = identityFromUrl(new URL(job.jobUrl));
        if (history[identity.id] || excluded(identity) || selectedIds.has(identity.id)) continue;
        selectedIds.add(identity.id);
        eligible.push(job);
        if (eligible.length >= contract.maximumSuggestions) break;
      }
      const readCandidates = (source) => Promise.all((source === "toApply"
        ? toApply.slice(0, contract.maximumSuggestions) : eligible).map(async (job) => ({
          ...job, suggestionKind: source, blockerCheck: await readCheck(job),
        })));
      let source = state.nextSource === "toApply" ? "toApply" : "new";
      let candidates = await readCandidates(source);
      // A pending check must not let the other source take the delivery slot.
      if (!candidates.length) {
        source = source === "new" ? "toApply" : "new";
        candidates = await readCandidates(source);
      }
      const jobs = candidates.filter((job) => job.blockerCheck.status !== "checking");
      if (!jobs.length) return { ok: true };
      if ((await chrome.storage.local.get(enabledKey))[enabledKey] === false) return { ok: true };
      const deliveryId = crypto.randomUUID();
      offer = { deliveryId, jobs, source, history, tabId: sender.tab.id, documentId: sender.documentId, createdAt: Date.now() };
      return { ok: true, jobs, deliveryId };
    };
    const confirm = async (message, sender) => {
      if (!matchesSender(offer, sender) || offer.deliveryId !== message.deliveryId
        || Date.now() - offer.createdAt >= offerTimeoutMs) return { ok: false };
      const { jobs, source, history, tabId, documentId } = offer;
      offer = null;
      if (message.shown !== true) return { ok: true };

      const now = Date.now();
      const state = (await chrome.storage.local.get(stateKey))[stateKey] || {};
      const reminderHistory = { ...state.reminderHistory };
      for (const job of jobs) {
        const identity = identityFromUrl(new URL(job.jobUrl));
        if (source === "toApply") reminderHistory[job.jobUrl] = now;
        else history[identity.id] = now;
      }
      const deliveries = Object.fromEntries(Object.entries(state.deliveries || {})
        .filter(([, delivery]) => now - delivery.shownAt < deliveryLifetimeMs));
      deliveries[message.deliveryId] = {
        tabId, documentId, shownAt: now,
        jobs: jobs.map(({ jobUrl, suggestionKind }) => ({ jobUrl, suggestionKind })),
      };
      await chrome.storage.local.set({ [stateKey]: {
        snoozedUntil: state.snoozedUntil || 0,
        lastSuggestedAt: now, history: recentEntries(history),
        nextSource: source === "new" ? "toApply" : "new",
        reminderHistory: recentEntries(reminderHistory),
        deliveries,
      } });
      return { ok: true };
    };
    const act = async (message, sender) => {
      if (!["open", "analyse", "review", "unsuitable", "dismiss", "snooze"].includes(message.action)) return { ok: false };
      if (message.action === "snooze" && (!Number.isInteger(message.hours) || message.hours < 1 || message.hours > 5))
        return { ok: false };
      const saved = await chrome.storage.local.get(stateKey);
      const state = saved[stateKey];
      const deliveryId = message.deliveryId;
      const delivery = Object.hasOwn(state?.deliveries || {}, deliveryId) && state.deliveries[deliveryId];
      const job = delivery?.jobs?.find((item) => item.jobUrl === message.jobUrl);
      if (!matchesSender(delivery, sender) || !job
        || Date.now() - delivery.shownAt >= deliveryLifetimeMs) return { ok: message.action === "dismiss" };
      if (message.action === "review" && job.suggestionKind !== "toApply") return { ok: false };
      // Consume before effects so double-clicks cannot duplicate analysis submissions.
      const remaining = delivery.jobs.filter((item) => item.jobUrl !== job.jobUrl);
      const deliveries = { ...state.deliveries };
      if (message.action === "snooze" || !remaining.length) delete deliveries[deliveryId];
      else deliveries[deliveryId] = { ...delivery, jobs: remaining };
      await chrome.storage.local.set({ [stateKey]: { ...state,
        deliveries,
        ...(message.action === "snooze" ? { snoozedUntil: Date.now() + message.hours * 60 * 60_000 } : {}),
      } });
      if (message.action === "snooze") offer = null;
      try {
        if (message.action === "open") await chrome.tabs.create({ url: job.jobUrl });
        if (message.action === "unsuitable") {
          const key = globalThis.jobSearchContracts.jobStorageKeys.forUrl("unsuitable", job.jobUrl);
          await chrome.storage.local.set({ [key]: { jobUrl: job.jobUrl, unsuitableAt: new Date().toISOString() } });
        }
        if (message.action === "analyse") {
          const result = await startCvFitSubmission(job.jobUrl);
          if (!result.ok && !result.uncertain) throw new Error(result.error);
          return result;
        }
        if (message.action === "review") await openAnalysis(job.jobUrl);
        return { ok: true };
      } catch (error) {
        await chrome.storage.local.set({ [stateKey]: state });
        return { ok: false, error: "Couldn’t complete that action. Please try again." };
      }
    };
    // Serialize delivery confirmations with polling and actions, including action rollback.
    let inFlight = null;
    const handleMessage = (message, sender, sendResponse) => {
      if (![messages.pollSuggestion, messages.confirmSuggestion, messages.actOnSuggestion].includes(message?.type)) return false;
      if (!trusted(sender)) { sendResponse({ ok: false }); return false; }
      const isPoll = message.type === messages.pollSuggestion;
      const isConfirmation = message.type === messages.confirmSuggestion;
      if (inFlight && !isConfirmation) {
        sendResponse({ ok: isPoll });
        return false;
      }
      const request = (isConfirmation ? Promise.resolve(inFlight).catch(() => {}).then(() => confirm(message, sender))
        : isPoll ? poll(sender) : act(message, sender))
        .finally(() => { if (inFlight === request) inFlight = null; });
      inFlight = request;
      request.then(sendResponse, () => sendResponse(isPoll
        ? { ok: true } : { ok: false, error: "Couldn’t complete that action. Please try again." }));
      return true;
    };
    return { handleMessage };
  };
})();
