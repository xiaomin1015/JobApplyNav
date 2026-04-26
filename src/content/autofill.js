// ─── State machine & autofill orchestrator ────────────────────────────────────
// Coordinates the full flow: Simplify → personal info → Next.
// Depends on: utils.js, panel.js, simplify-bridge.js, next-page.js,
//             personal-info.js

//setTimeout(() => { debugger; }, 3000)
//getCapturedElements()

/*
const fosContainer = document.querySelector('[data-automation-id*="fieldOfStudy"] [data-automation-id="multiSelectContainer"]');
const searchInput = fosContainer?.querySelector('input');
if (!searchInput) { console.log('input not found'); throw 0; }

// Open dropdown
searchInput.click();
await new Promise(r => setTimeout(r, 500));

const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
const rKey = Object.keys(searchInput).find(k => k.startsWith('__reactProps'));
const rProps = rKey ? searchInput[rKey] : null;

searchInput.focus();
await new Promise(r => setTimeout(r, 1000));
nativeSetter.call(searchInput, 'information')

console.log('value after typing:', searchInput.value);
await new Promise(r => setTimeout(r, 300));

// Fire Enter
searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));
searchInput.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));

await new Promise(r => setTimeout(r, 1000));
const opts = [...document.querySelectorAll('[data-automation-id="activeListContainer"] [data-automation-id="menuItem"]')];
console.log('Options after:', opts.map(o => o.textContent.trim()));
console.log(rProps?.onKeyDown?.toString());




const fosContainer = document.querySelector('[data-automation-id*="fieldOfStudy"] [data-automation-id="multiSelectContainer"]');
const searchInput = fosContainer?.querySelector('input');
if (!searchInput) { console.log('input not found'); throw 0; }

// Open dropdown
searchInput.click();
await new Promise(r => setTimeout(r, 500));

const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
const rKey = Object.keys(searchInput).find(k => k.startsWith('__reactProps'));
const rProps = rKey ? searchInput[rKey] : null;

// Type character by character, calling React's onChange each time
searchInput.focus();
for (const char of 'information') {
  searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: char, bubbles: true, cancelable: true }));
  searchInput.dispatchEvent(new KeyboardEvent('keypress', { key: char, bubbles: true, cancelable: true }));
  const next = searchInput.value + char;
  nativeSetter?.call(searchInput, next);
  rProps?.onChange?.({ target: searchInput, currentTarget: searchInput, type: 'change', bubbles: true, preventDefault: () => {}, stopPropagation: () => {} });
  searchInput.dispatchEvent(new InputEvent('input', { data: char, inputType: 'insertText', bubbles: true }));
  searchInput.dispatchEvent(new KeyboardEvent('keyup', { key: char, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 50));
}

console.log('value after typing:', searchInput.value);
await new Promise(r => setTimeout(r, 300));

// Fire Enter
searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));
searchInput.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));

await new Promise(r => setTimeout(r, 1000));
const opts = [...document.querySelectorAll('[data-automation-id="activeListContainer"] [data-automation-id="menuItem"]')];
console.log('Options after:', opts.map(o => o.textContent.trim()));
console.log(rProps?.onKeyDown?.toString());
*/

let state = 'idle';
let stopRequested = false;
let userClickedPage = false;
let currentStep = null;     // { current, total } — set once per page, shared with panel.js
let currentStepName = null; // e.g. "Self Identify" — optional, null if label not found

// user-click interceptor
document.addEventListener('click', e => {
	// Only count real user clicks: isTrusted=false for our own programmatic clicks
  if (!e.isTrusted || e.target.closest('#jobnav-panel') || e.target.closest('.simplify-jobs-shadow-root')) return;

  const btn = e.target.closest('button');
  const isNavButton = btn && (
    ['pageFooterNextButton', 'bottom-navigation-next-button',
     'pageFooterContinueButton', 'continueButton'].includes(btn.getAttribute('data-automation-id')) ||
    ['next', 'continue', 'save and continue', 'proceed'].some(
      kw => btn.textContent.trim().toLowerCase().includes(kw)
    )
  );
  if (isNavButton) {
    log(`User clicked "${btn.textContent.trim()}" — waiting for new page then auto-filling`);
    stopRequested = true;
    const stepBeforeNav = currentStep ? { ...currentStep } : null;
    waitForStepChange(stepBeforeNav).then(() => {
      stopRequested = false;
      userClickedPage = false;
      if (stepBeforeNav && currentStep && currentStep.current > stepBeforeNav.current + 1) {
        log(`Step jumped from ${stepBeforeNav.current} → ${currentStep.current} — Simplify likely auto-advanced intermediate step(s)`);
      }
      setState('idle');
      startAutofillFlow();
    });
    return;
  }

  // Back button — update step variables after Workday re-renders the previous step,
  // but do not restart autofill (user is manually reviewing).
  const isBackButton = btn?.getAttribute('data-automation-id') === 'pageFooterBackButton';
  if (isBackButton) {
    log('User clicked Back — waiting for previous step to render');
    stopRequested = true;
    const stepBeforeBack = currentStep ? { ...currentStep } : null;
    waitForStepChange(stepBeforeBack).then(() => {
      stopRequested = false;
      // updateWorkdayStep() already called inside waitForStepChange — currentStep is fresh
      if (currentStep) log(`Back to Step ${currentStep.current} of ${currentStep.total}${currentStepName ? `: ${currentStepName}` : ''}`);
      setState('idle');
    });
    return;
  }

  // Case 2: user clicks anywhere on the page while a flow is running —
  // skip auto-Next so we don't yank the page away while they're editing.
  if (!['idle', 'done', 'paused'].includes(state)) {
    userClickedPage = true;
    const el = e.target;
    log(`User clicked page during flow — tag=${el.tagName} id="${el.id}" class="${el.className.toString().slice(0,40)}" text="${el.textContent.trim().slice(0,30)}"`, 'warn');
  }
}, true);

// Polls updateWorkdayStep(originalStep) until it returns true (step number changed).
// More reliable than waitForPageTransition() 
// for Workday, the first 500 chars ofinnerHTML includes stable header/metadata that doesn't change between steps.
function waitForStepChange(originalStep, { timeoutMs = 15000 } = {}) {
  return new Promise(resolve => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      if (updateWorkdayStep(originalStep)) return resolve();
      if (Date.now() >= deadline) {
        log('waitForStepChange: timed out', 'warn');
        return resolve();
      }
      setTimeout(check, 300);
    };
    setTimeout(check, 300);
  });
}

/**
 * deprecated
 * Waits for Workday's form to finish re-rendering after a manual Next/Continue click.
 * Watches for the main form container's content to change, then gives it a moment to settle.
 */
function waitForPageTransition(timeoutMs = 15000) {
	const FORM_ROOT_SEL = '[data-automation-id="wd-popup-content"], main, form';
  return new Promise(resolve => {
    const getFormSnap = () => {
      const root = document.querySelector(FORM_ROOT_SEL) ?? document.body;
      return root.innerHTML.slice(0, 500);
    };
    const initialSnap = getFormSnap();

    let settled = false;
    const done = (timedOut = false) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(hardTimer);
      if (timedOut) {
        log('waitForPageTransition: timed out, starting anyway', 'warn');
        resolve();
      } else {
        setTimeout(resolve, 1500);
      }
    };

    const observer = new MutationObserver(() => {
      if (getFormSnap() !== initialSnap) done();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const hardTimer = setTimeout(() => done(true), timeoutMs);
  });
}

function setState(newState) {
  state = newState;
  log(`State: ${state}`);
  updatePanel(state);
  chrome.runtime.sendMessage({ action: 'state_changed', state }).catch(() => {});
}

async function startAutofillFlow() {
  if (state !== 'idle' && state !== 'done' && state !== 'paused') return;

  stopRequested = false;
  userClickedPage = false;

  updateWorkdayStep();
  if (currentStep) log(`New page — Step ${currentStep.current} of ${currentStep.total}${currentStepName ? `: ${currentStepName}` : ''}`);

  // Last step is a review page — skip filling entirely, just wait and click Continue
  if (currentStep && currentStep.current === currentStep.total) {
    log('Review page (last step) — skipping autofill, waiting 15s then clicking Continue');
    await sleep(15000);
    if (stopRequested) return setState('idle');
    await clickNextButton({ timeoutMs: 5000 });
    setState('idle');
    return;
  }

  // The "Application Questions" page — Simplify often make mistakes there.
  // Pause Simplify if it is running, then fill directly with our AI handler.
  if (currentStepName && /application questions/i.test(currentStepName)) {
    try { pauseSimplify(); } catch (_) { log('pauseSimplify threw — continuing', 'warn'); }
    await sleep(500);
    setState('autofilling');
    await fillPersonalInfo_checking(false);
    if (stopRequested) return setState('idle');
    if (userClickedPage) { setState('paused'); return; }
    const stepBeforeNav = currentStep ? { ...currentStep } : null;
    const navigated = await clickNextButton({ timeoutMs: 5000 });
    if (!navigated) { log('No Next button on step 4 — stopping', 'warn'); setState('idle'); return; }
    await waitForStepChange(stepBeforeNav, { timeoutMs: 8000 });
    const stepChanged = stepBeforeNav && currentStep
      ? currentStep.current !== stepBeforeNav.current : true;
    if (!stepChanged) {
      const blockers = diagnoseBlockers();
      if (blockers.length) {
        log(`Navigation blocked — ${blockers.length} issue(s) — retrying fill`, 'warn');
        blockers.forEach((b, i) => log(`  [${i + 1}] ${b}`, 'warn'));
        await fillPersonalInfo_checking(false);
        if (stopRequested) return setState('idle');
        const stepBeforeRetry = currentStep ? { ...currentStep } : null;
        await clickNextButton({ timeoutMs: 5000 });
        await waitForStepChange(stepBeforeRetry, { timeoutMs: 8000 });
        const retryChanged = stepBeforeRetry && currentStep ? currentStep.current !== stepBeforeRetry.current : true;
        if (!retryChanged) {
          diagnoseBlockers().forEach((b, i) => log(`  retry still blocked [${i + 1}] ${b}`, 'warn'));
          setState('paused');
          return;
        }
      } else {
        log('Step counter unchanged but no blockers detected — assuming navigation succeeded');
      }
    }
    setState('idle');
    setTimeout(() => { if (state === 'idle') startAutofillFlow(); }, 500);
    return;
  }

  clearSimplifyCache();
  setState('waiting_for_simplify');
  try {
    // 1. Find Simplify's autofill button and trigger Simplify
    const btn = await waitForAutofillButton({ timeoutMs: 9000 }).catch(() => null);
    if (!btn) {
      // Simplify didn't inject (new page type, already-filled page, etc.) — run our own fill
      log('Simplify autoFill button not found — running our own fill then clicking Next');
      setState('filling_check');
      await fillPersonalInfo_checking(false);
      if (stopRequested) return setState('idle');
      if (userClickedPage) {
        log('Auto-continue skipped — user clicked the page. Use → Next Page to continue manually.');
        setState('paused');
        return;
      }
      const stepBeforeNoSimplify = currentStep ? { ...currentStep } : null;
      const nextAvailable = await clickNextButton({ timeoutMs: 5000 }).catch(() => false);
      if (nextAvailable) {
        log('Clicked Next (no Simplify on this step)');
        await waitForStepChange(stepBeforeNoSimplify, { timeoutMs: 8000 });
        log(`waitForStepChange resolved: was step ${stepBeforeNoSimplify?.current}, now step ${currentStep?.current ?? 'unknown'}`);
        const stepChanged = stepBeforeNoSimplify && currentStep
          ? currentStep.current !== stepBeforeNoSimplify.current : true;
        if (!stepChanged) {
          const blockers = diagnoseBlockers();
          if (blockers.length) {
            log(`Navigation blocked — ${blockers.length} issue(s) — retrying fill`, 'warn');
            blockers.forEach((b, i) => log(`  [${i + 1}] ${b}`, 'warn'));
            await fillPersonalInfo_checking(false);
            if (stopRequested) return setState('idle');
            const stepBeforeRetry = currentStep ? { ...currentStep } : null;
            await clickNextButton({ timeoutMs: 5000 });
            await waitForStepChange(stepBeforeRetry, { timeoutMs: 8000 });
            const retryChanged = stepBeforeRetry && currentStep ? currentStep.current !== stepBeforeRetry.current : true;
            if (!retryChanged) {
              diagnoseBlockers().forEach((b, i) => log(`  retry still blocked [${i + 1}] ${b}`, 'warn'));
              log('Auto-continue paused — fix the highlighted fields then click Next manually.', 'warn');
              setState('paused');
              return;
            }
          } else {
            log('Step counter unchanged but no blockers detected — assuming navigation succeeded');
          }
        }
        setState('idle');
        setTimeout(() => { if (state === 'idle') startAutofillFlow(); }, 500);
      } else {
        log('No Simplify button and no Next button — stopping', 'warn');
        setState('idle');
      }
      return;
    }

    if (stopRequested) return setState('idle');

    setState('autofilling');
    nativeClick(btn);

		// 2. Wait for Simplify to finish (60s max, then advance anyway)
    // Wait briefly before watching to avoid stale "again" text from a prior fill
    await sleep(1500);
    if (stopRequested) return setState('idle');
    await watchUntilComplete({ timeoutMs: 60000 }).catch(err => {
      log(`${err.message} — pausing Simplify and advancing`, 'warn');
      pauseSimplify();
    });

    if (stopRequested) return setState('idle');

    // 3. Fill fields Simplify doesn't handle
    setState('filling_check');
    await fillPersonalInfo_checking();

    // 4. ready to switch to Next page
			// skip if user interacted with the page, state 'paused' means the extension won't auto-advance.
			// The user must manually click the Next/Continue button to proceed.
			// The extension will resume automatically on the new page after they do.
    if (userClickedPage) {
      log('Auto-continue skipped — user clicked the page. Use → Next Page to continue manually.');
      setState('paused');
      return;
    }
    // click Next
    const stepBeforeNav = currentStep ? { ...currentStep } : null;
    const navigated = await clickNextButton({ timeoutMs: 5000 });
    if (!navigated) {
      log('Next button not found — stopping', 'warn');
      setState('idle');
      return;
    }

    // Verify the step of nav actually changed. If not, the page has unfilled required fields
    // that Simplify missed. Pause so the user can handle them — don't loop.
    await waitForStepChange(stepBeforeNav, { timeoutMs: 8000 });
    log(`waitForStepChange resolved: was step ${stepBeforeNav?.current}, now step ${currentStep?.current ?? 'unknown'}`);
    const stepChanged = stepBeforeNav && currentStep
      ? currentStep.current !== stepBeforeNav.current
      : true; // no step info — assume it worked

    if (!stepChanged) {
      const blockers = diagnoseBlockers();
      if (blockers.length) {
        log(`Navigation blocked — ${blockers.length} issue(s) — retrying fill`, 'warn');
        blockers.forEach((b, i) => log(`  [${i + 1}] ${b}`, 'warn'));
        setState('filling_check');
        await fillPersonalInfo_checking(false);
        if (stopRequested) return setState('idle');
        const stepBeforeRetry = currentStep ? { ...currentStep } : null;
        await clickNextButton({ timeoutMs: 5000 });
        await waitForStepChange(stepBeforeRetry, { timeoutMs: 8000 });
        const retryChanged = stepBeforeRetry && currentStep ? currentStep.current !== stepBeforeRetry.current : true;
        if (!retryChanged) {
          diagnoseBlockers().forEach((b, i) => log(`  retry still blocked [${i + 1}] ${b}`, 'warn'));
          log('Auto-continue paused — fix the highlighted fields then click Next manually.', 'warn');
          setState('paused');
          return;
        }
      } else {
        log('Step counter unchanged but no blockers detected — assuming navigation succeeded');
      }
    }

    setState('idle');
    // Always schedule auto-start: Workday keeps the same URL between steps
    // so onUrlChange never fires. startAutofillFlow will stop itself if truly done
    // (no Simplify button + no Next button → setState idle and return).
    setTimeout(() => { if (state === 'idle') { log('Auto-starting next page'); startAutofillFlow(); } }, 500);
  } catch (err) {
    log(`Flow error: ${err.message}`, 'error');
    setState('idle');
  }
}

// ─── Chrome message listener ──────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'start_autofill') { startAutofillFlow(); sendResponse({ ok: true }); }
  if (message.action === 'get_state')      { sendResponse({ state }); }
  if (message.action === 'stop')           { stopRequested = true; pauseSimplify(); setState('idle'); sendResponse({ ok: true }); }
});
