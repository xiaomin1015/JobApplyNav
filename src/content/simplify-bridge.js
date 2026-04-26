// ─── Simplify extension bridge ────────────────────────────────────────────────
// Finds and interacts with Simplify's injected shadow DOM UI.
//
// DOM structure
//   <div class="simplify-jobs-shadow-root">   ← shadow host
//     #shadow-root (open)
//			 <link>/<style>
//       <div class="... bg-[#11b6da] ...">    ← panel (completion signal)
//         <button id="fill-button" …>         ← autofill trigger
//
// Depends on: utils.js (log)

const SHADOW_HOST_SEL = '.simplify-jobs-shadow-root';
const FILL_BTN_SEL    = '#fill-button';

// Cached references — set once when the button is first found.
// Cleared on each new autofill session via clearSimplifyCache().
let _cachedRoot  = null; // shadow root — survives button swap during fill
let _cachedBtn   = null;
let _cachedPanel = null;

function clearSimplifyCache() {
  _cachedRoot  = null;
  _cachedBtn   = null;
  _cachedPanel = null;
}

function getSimplifyRoot() {
  if (_cachedRoot) return _cachedRoot;
  // Scan all .simplify-jobs-shadow-root hosts — there may be many (one per job listing widget),
  // only one of them contains #fill-button (the active autofill panel)
  for (const host of document.querySelectorAll(SHADOW_HOST_SEL)) {
    const btn = host.shadowRoot?.querySelector(FILL_BTN_SEL);
    if (btn) {
      _cachedRoot = host.shadowRoot;
      _cachedBtn  = btn;
      return _cachedRoot;
    }
  }
  // Fallback: scan all shadow roots on the page
  for (const el of document.querySelectorAll('*')) {
    const btn = el.shadowRoot?.querySelector(FILL_BTN_SEL);
    if (btn) {
      _cachedRoot = el.shadowRoot;
      _cachedBtn  = btn;
      log(`getSimplifyRoot via fallback scan on ${el.tagName}#${el.id}.${el.className.slice(0,40)}`, 'warn');
      return _cachedRoot;
    }
  }
  return null;
}

function queryFillButton() {
  // Return cached reference if still attached to the DOM
  if (_cachedBtn?.isConnected) return _cachedBtn;

  _cachedBtn = getSimplifyRoot()?.querySelector(FILL_BTN_SEL) ?? null;
  return _cachedBtn;
}

// Simplify injects shadow hosts (.simplify-jobs-shadow-root) into multiple candidate
// DOM locations eagerly (observed 5 on a live page), but only populates one with actual
// panel HTML. All hosts get the same <link> stylesheet and an empty wrapper <div> as
// boilerplate; the active host is the one whose wrapper <div> has children (the panel UI
// with #fill-button inside).
// getSimplifyRoot() already resolved the active shadow root (the one containing
// #fill-button), so here we just skip past the <link>/<style> tags to reach that wrapper.
function getSimplifyPanel() {
  if (_cachedPanel?.isConnected) {
		return _cachedPanel;
  }
  const root = getSimplifyRoot();
  if (!root) return null;
  // Skip <link>/<style> injected stylesheets — find the first real UI element
  const el = [...root.children].find(c => c.tagName !== 'LINK' && c.tagName !== 'STYLE') ?? null;
  if (el) _cachedPanel = el;
	if(!el) log('Simplify panel not found in shadow root', 'warn');
  return el;
}

function isSimplifyComplete() {
  const panel = getSimplifyPanel();
  if (panel?.textContent.toLowerCase().includes('autofill complete')) return true;
  for (const span of btn.querySelectorAll('span')) {
    if (span.textContent.trim().toLowerCase().endsWith('again')) return true;
  }
	log('Simplify panel not detected', 'warn');
  return btn.disabled;
}

function waitForAutofillButton({ timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const deadline = start + timeoutMs;
    const check = () => {
      const root = getSimplifyRoot();
      const btn  = root?.querySelector(FILL_BTN_SEL) ?? null;
      if (btn) {
        log(`simplify autofillButton found in ${Date.now() - start}ms`);
        return resolve(btn);
      }
      if (Date.now() >= deadline) return reject(new Error(`Simplify ${FILL_BTN_SEL} not found within ${timeoutMs}ms`));
      setTimeout(check, 300);
    };
    check();
  });
}

function watchUntilComplete({ timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      clearInterval(pollInterval);
      observer.disconnect();
      resolve();
    };
    const hardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearInterval(pollInterval);
      observer.disconnect();
      reject(new Error(`Simplify did not complete within ${timeoutMs}ms`));
    }, timeoutMs);

    const pollInterval = setInterval(() => {
      if (isSimplifyComplete()) { log('Simplify complete comfirm by poll'); done(); }
    }, 1500);

    const root = getSimplifyRoot() ?? document.body;
    const observer = new MutationObserver(() => {
      if (isSimplifyComplete()) { log('Simplify complete'); done(); }
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    //log(`Watching Simplify on: ${root === document.body ? 'body (fallback)...' : 'shadow root...'}`);
  });
}

// ─── Backup: watch for Simplify's "Pause fill" button to disappear ────────────
// Simplify shows a pause button while autofill is running and removes it when done.
// Use this as a secondary signal alongside watchUntilComplete().
/*
function findPauseButton() {
  const SEL = '[aria-label="Pause fill"], [title="Pause fill"]';
  // Try cached root first (fast path)
  if (_cachedRoot) {
    const found = _cachedRoot.querySelector(SEL);
    if (found) return found;
  }
  // Fallback: scan ALL shadow roots — Simplify may use a different root than #fill-button
  for (const el of document.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const found = el.shadowRoot.querySelector(SEL);
      if (found) return found;
    }
  }
  return null;
}

function waitForPauseButtonGone({ timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let sawPauseButton = !!findPauseButton();

    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      clearInterval(pollInterval);
      observers.forEach(o => o.disconnect());
      resolve();
    };

    const hardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearInterval(pollInterval);
      observers.forEach(o => o.disconnect());
      reject(new Error(`Pause button did not appear+disappear within ${timeoutMs}ms`));
    }, timeoutMs);

    // isGone: confirmed absent — must have been seen before and now missing
    const isGone = () => sawPauseButton && !findPauseButton();

    const check = () => {
      if (!sawPauseButton) {
        if (findPauseButton()) { sawPauseButton = true; log('Pause button appeared'); }
        return;
      }
      if (isGone()) { log('Simplify complete — pause button gone'); done(); }
    };

    const pollInterval = setInterval(check, 400);

    // Must observe the shadow root directly — body observers cannot see shadow DOM mutations
    const observers = [];
    const addObserver = (target) => {
      const o = new MutationObserver(check);
      o.observe(target, { childList: true, subtree: true });
      observers.push(o);
    };
    if (_cachedRoot) addObserver(_cachedRoot);
    addObserver(document.body); // catches shadow host being added/removed from main DOM

    log(`Watching Simplify via pause-button-gone strategy (pause button ${sawPauseButton ? 'already visible' : 'not yet visible'})`);
  });
}
*/

// Clicks Simplify's "Pause fill" button if it is currently visible.
// Called when watchUntilComplete times out so Simplify stops mid-fill cleanly.
function pauseSimplify() {
  const root = getSimplifyRoot();
  if (!root) { log('pauseSimplify: Simplify shadow root not found', 'warn'); return false; }
  const btn = root.querySelector('[aria-label="Pause fill"], [title="Pause fill"]');
  if (btn) { log('pauseSimplify: clicking pause button'); nativeClick(btn); return true; }
  log('pauseSimplify: pause button not found', 'warn');
  return false;
}
