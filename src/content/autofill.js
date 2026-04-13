// ─── State machine & autofill orchestrator ────────────────────────────────────
// Coordinates the full flow: Simplify → personal info → Next.
// Depends on: utils.js, panel.js, simplify-bridge.js, page-navigator.js,
//             personal-info.js

let state = 'idle';
let stopRequested = false;
let userClickedPage = false;

// Only count real user clicks — isTrusted=false for our own programmatic clicks
document.addEventListener('click', e => {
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
    waitForPageTransition().then(() => {
      stopRequested = false;
      userClickedPage = false;
      setState('idle');
      startAutofillFlow();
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
  log(`State → ${state}`);
  updatePanel(state);
  chrome.runtime.sendMessage({ action: 'state_changed', state }).catch(() => {});
}

async function startAutofillFlow() {
  if (state !== 'idle' && state !== 'done' && state !== 'paused') return;
  stopRequested = false;
  userClickedPage = false;
  clearSimplifyCache();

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
      // Simplify didn't appear (e.g. revisiting an already-filled page)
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
    log('Clicked Simplify autofill button');

    // 3. Wait briefly before watching to avoid stale "again" text from a prior fill
    await sleep(1500);
    if (stopRequested) return setState('idle');

    // 4. Wait for Simplify to finish (45s max, then advance anyway)
    await watchUntilComplete({ timeoutMs: 45000 }).catch(err => {
      log(`${err.message} — auto-advancing anyway`, 'warn');
    });

    if (stopRequested) return setState('idle');

    // 5. Fill fields Simplify doesn't handle
    setState('filling_personal');
    await fillPersonalInfo();

    // 6. Click Next — skip if user interacted with the page
    if (userClickedPage) {
      log('Auto-continue skipped — user clicked the page. Use → Next Page to continue manually.');
      setState('paused');
      return;
    }
    setState('navigating');
    const navigated = await clickNextButton({ timeoutMs: 5000 });
    setState('idle');
    if (navigated) {
      log('Navigated to next page');
    } else {
      log('Next button not found or navigation unverified — retrying on current page', 'warn');
    }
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
