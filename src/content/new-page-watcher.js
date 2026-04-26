// ─── SPA navigation detection ─────────────────────────────────────────────────
// Workday navigates via pushState/replaceState without full page reloads.
// Depends on: utils.js (log), workday-auth.js (tryWorkdaySignIn),
//             autofill.js (state, setState, startAutofillFlow)

let lastUrl = location.href;

// Shared lock — prevents onUrlChange and the form-change watcher from running
// tryWorkdaySignIn concurrently (which produces duplicate timeout logs and double
// startAutofillFlow calls).
let _launchLock = false;

function launchAutofill(source) {
  if (_launchLock) return;
  if (!['idle', 'done', 'paused'].includes(state)) return;
  _launchLock = true;
  tryWorkdaySignIn().then(wasAuthPage => {
    _launchLock = false;
    if (wasAuthPage) return;
    if (!['idle', 'done', 'paused'].includes(state)) return;
    log(`Auto-starting autofill (${source})`);
    userClickedPage = false;
    startAutofillFlow();
  });
}

function onUrlChange() {
  if (location.href === lastUrl) return;
  lastUrl = location.href;
  log(`URL changed → ${location.href}`);

  if (state !== 'idle') {
    log('Resetting state to idle after navigation');
    setState('idle');
  }

  // Re-inject panel if Workday's SPA replaced the body
  setTimeout(() => {
    if (!document.getElementById('jobnav-panel')) injectPanel();
  }, 500);

  setTimeout(() => launchAutofill('url-change'), 1500);
}

// Patch history API to catch SPA navigation
const _push    = history.pushState.bind(history);
const _replace = history.replaceState.bind(history);
history.pushState    = (...a) => { _push(...a);    onUrlChange(); };
history.replaceState = (...a) => { _replace(...a); onUrlChange(); };
window.addEventListener('popstate', onUrlChange);

// Polling fallback for routers that bypass pushState
setInterval(() => { if (location.href !== lastUrl) onUrlChange(); }, 800);

// ─── Same-URL form transition watcher ────────────────────────────────────────
// Workday navigates between form steps without changing the URL,
// so pushState/popstate never fire. Watch for significant form content changes
// and auto-start autofill when state is idle (e.g. after a manual Continue click).

const FORM_ROOT_SEL = '[data-automation-id="wd-popup-content"], main, form';
const getFormSnap = () => (document.querySelector(FORM_ROOT_SEL) ?? document.body).innerHTML.slice(0, 500);

let _lastFormSnap = getFormSnap();
let _formChangeTimer = null;

new MutationObserver(() => {
  // Only act when no flow is actively running — avoids interrupting Simplify mid-fill
  if (!['idle', 'done', 'paused'].includes(state)) return;
  const snap = getFormSnap();
  if (snap === _lastFormSnap) return;
  _lastFormSnap = snap;

  clearTimeout(_formChangeTimer);
  _formChangeTimer = setTimeout(() => {
    if (!['idle', 'done', 'paused'].includes(state)) return;
    log('Form content changed (same-URL transition)');
    launchAutofill('form-change');
  }, 1500);
}).observe(document.body, { childList: true, subtree: true });
