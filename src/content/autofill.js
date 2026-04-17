// ─── State machine & autofill orchestrator ────────────────────────────────────
// Coordinates the full flow: Simplify → personal info → Next.
// Depends on: utils.js, panel.js, simplify-bridge.js, next-page.js,
//             personal-info.js

//setTimeout(() => { debugger; }, 3000)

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
// More reliable than waitForPageTransition() for Workday — the first 500 chars of
// innerHTML includes stable header/metadata that doesn't change between steps.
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
 * Waits for Workday's form to finish re-rendering after a manual Next/Continue click.
 * Watches for the main form container's content to change, then gives it a moment to settle.
 */
const FORM_ROOT_SEL = '[data-automation-id="wd-popup-content"], main, form';
function waitForPageTransition(timeoutMs = 15000) {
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
  clearSimplifyCache();

  updateWorkdayStep();
  if (currentStep) log(`New page — Step ${currentStep.current} of ${currentStep.total}${currentStepName ? `: ${currentStepName}` : ''}`);

  // Last step is a review page — skip filling entirely, just wait and click Continue
  if (currentStep && currentStep.current === currentStep.total) {
    log('Review page (last step) — skipping autofill, waiting 6s then clicking Continue');
    setState('navigating');
    await sleep(15000);
    if (stopRequested) return setState('idle');
    await clickNextButton({ timeoutMs: 5000 });
    setState('idle');
    return;
  }

  // Auth pages are handled by workday-auth.js — don't run autofill there
  const AUTH_GUARD = [
    'button[data-automation-id="createAccountSubmitButton"]',
    'button[data-automation-id="signInSubmitButton"]',
  ].join(', ');
  if (document.querySelector(AUTH_GUARD)) {
    log('Auth page — skipping autofill flow');
    return;
  }

  setState('waiting_for_simplify');

  try {
    // 1. Find Simplify's autofill button
    const btn = await waitForAutofillButton({ timeoutMs: 9000 }).catch(() => null);
    if (!btn) {
      // Simplify auto fill button didn't appear (e.g. return back to an already-filled page)
      log('Simplify autoFill button not found — checking if Next is already available');
      const nextAvailable = await clickNextButton({ timeoutMs: 3000 }).catch(() => false);
      if (nextAvailable) {
        log('Already-filled page — clicked Next automatically');
        setState('idle');
        setTimeout(() => { if (state === 'idle') startAutofillFlow(); }, 1500);
      } else {
        log('No Simplify button and no Next button — stopping', 'warn');
        setState('idle');
      }
      return;
    }

    if (stopRequested) return setState('idle');

    // 2. Trigger Simplify
    setState('autofilling');
    nativeClick(btn);
    //log('Clicked Simplify autofill button');

    // 3. Wait briefly before watching to avoid stale "again" text from a prior fill
    await sleep(1500);
    if (stopRequested) return setState('idle');

    // 4. Wait for Simplify to finish (60s max, then advance anyway)
    await watchUntilComplete({ timeoutMs: 60000 }).catch(err => {
      log(`${err.message} — auto-advancing anyway`, 'warn');
    });

    if (stopRequested) return setState('idle');

    // 5. Fill fields Simplify doesn't handle
    setState('filling_personal');
    await fillPersonalInfo();

    // 6. ready to switch to Next page
			// skip if user interacted with the page, state 'paused' means the extension won't auto-advance.
			// The user must manually click the Next/Continue button to proceed.
			// The extension will resume automatically on the new page after they do.
    if (userClickedPage) {
      log('Auto-continue skipped — user clicked the page. Use → Next Page to continue manually.');
      setState('paused');
      return;
    }
		// Click Next
    setState('navigating');
    const navigated = await clickNextButton({ timeoutMs: 5000 });
    if (!navigated) {
      log('Next button not found or navigation unverified — retrying on current page', 'warn');
    }
		setState('idle');
    // Always schedule auto-start: Workday keeps the same URL between steps
    // so onUrlChange never fires. startAutofillFlow will stop itself if truly done
    // (no Simplify button + no Next button → setState idle and return).
    setTimeout(() => { if (state === 'idle') { log('Auto-starting next page'); startAutofillFlow(); } }, 2000);
  } catch (err) {
    log(`Flow error: ${err.message}`, 'error');
    setState('idle');
  }
}

// ─── Chrome message listener ──────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'start_autofill') { startAutofillFlow(); sendResponse({ ok: true }); }
  if (message.action === 'get_state')      { sendResponse({ state }); }
  if (message.action === 'stop')           { stopRequested = true; setState('idle'); sendResponse({ ok: true }); }
});
