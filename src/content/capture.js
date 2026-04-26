// ─── Element capture for test fixture collection ─────────────────────────────
// Snapshots real DOM elements encountered during a run so you can turn them
// into unit test fixtures for corner cases.
//
// Usage in other content scripts:
//   captureElement('checkbox-candidate', checkbox, { skipped: true, reason: 'group' });
//   captureElement('radio-group', group, { question, options });
//
// To export after a run, open the background service worker console and run:
//   getCapturedElements()

function captureElement(label, el, meta = {}) {
  if (!CONFIG.captureElements) return;

  // Walk up to the nearest meaningful container so we get context, not just
  // the bare input element.
  const container = el.closest(
    'fieldset, [role="radiogroup"], [role="group"], [aria-required="true"], form'
  ) ?? el.parentElement ?? el;

  chrome.runtime.sendMessage({
    action:  'capture_element',
    label,
    meta,
    html:    container.outerHTML,
    url:     location.href,
    pageTitle: document.title,
  }).catch(() => {}); // silently ignore if background isn't ready
}
