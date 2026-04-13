// ─── Entry point ──────────────────────────────────────────────────────────────
// All logic lives in the files listed in manifest.json.
// This file only guards against duplicate injection and runs init.

if (window.__jobNavLoaded) {
  throw new Error('[JobNav] already loaded, skipping duplicate injection');
}
window.__jobNavLoaded = true;

// ─── Init ─────────────────────────────────────────────────────────────────────

injectPanel();
panelObserver.observe(document.body, { childList: true });
log('Content script loaded');

// Handle auth pages or auto-start autofill on form pages
tryWorkdaySignIn().then(wasAuthPage => {
  if (!wasAuthPage) {
    setTimeout(() => {
      if (state === 'idle') {
        log('Auto starting autofill flow on page load');
        startAutofillFlow();
      }
    }, 6500);
  }
});
