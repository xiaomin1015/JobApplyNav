/**
 * background.js  —  Service Worker
 * Handles extension lifecycle, tab tracking, and relaying messages
 * between the popup and content scripts.
 */

// Track which tabs have the navigator active
const activeTabs = new Set();

// ─── Element capture store ────────────────────────────────────────────────────
// Captured HTML elements are persisted in chrome.storage.local so they survive
// service worker restarts and page navigations.
// New captures are appended to the existing list.
// Call downloadCapturedElements() in the service worker console to export.

async function appendCapture(entry) {
  const { captures = [] } = await chrome.storage.local.get('captures');
  captures.push(entry);
  await chrome.storage.local.set({ captures });
}

async function getCapturedElements() {
  const { captures = [] } = await chrome.storage.local.get('captures');
  console.log(JSON.stringify(captures, null, 2));
  return captures;
}

async function downloadCapturedElements() {
  const { captures = [] } = await chrome.storage.local.get('captures');
  if (!captures.length) { console.warn('[Capture] Nothing captured yet.'); return; }
  const slug = (captures[0]?.url ?? 'unknown')
    .replace(/^https?:\/\//, '').replace(/\?.*$/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  const filename = `captures_${slug}.json`;
  const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(captures, null, 2));
  chrome.downloads.download({ url: dataUrl, filename, saveAs: false });
  console.log(`[Capture] Downloading ${captures.length} captures as "${filename}"`);
}

async function clearCapturedElements() {
  await chrome.storage.local.remove('captures');
  console.log('[Capture] Cleared.');
}

globalThis.getCapturedElements      = getCapturedElements;
globalThis.downloadCapturedElements = downloadCapturedElements;
globalThis.clearCapturedElements    = clearCapturedElements;

const CONTENT_FILES = [
	'src/content/config.js',
  'src/content/utils.js',
  'src/content/capture.js',
  'src/content/panel.js',
  'src/content/workday-auth.js',
  'src/content/simplify-bridge.js',
  'src/content/next-page.js',
  'src/content/personal-info.js',
  'src/content/autofill.js',
  'src/content/new-page-watcher.js',
  'src/content/content.js',
];

async function injectContentScripts(tabId) {
	console.log('[JobNav] re-injecting content scripts into tab', tabId);
  for (const file of CONTENT_FILES) {
    await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
  }
}

// ─── Claude API call ──────────────────────────────────────────────────────────
// Content scripts cannot fetch cross-origin URLs, so all Claude API calls are
// routed through this service worker which has no CORS restrictions.

async function askClaude({ question, options, apiKey, background }) {
  const optionsText = options?.length ? `\nOptions (pick exactly one): ${options.join(' | ')}` : '';
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'prompt-caching-2024-07-31',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 150,
      system: [
        {
          type: 'text',
          // Cache the background context — it's the same for every question in a session
          text: `You are filling out job applications on behalf of this candidate. Answer each question briefly and professionally, based on the background provided. For multiple-choice questions, respond with exactly one of the given options verbatim.
						Candidate background:\n${background}
						For "how did you hear about us" or "referral source" questions, follow this priority order:
							1. pick the option closest to "Website" or "Company Website"
							2. Otherwise pick any reasonable option — never leave it blank
						`,
          cache_control: { type: 'ephemeral' },
        },
      ],
      messages: [
        {
          role: 'user',
          content: `Question: ${question}${optionsText}\n\nRespond with the answer only — no explanation, no punctuation around it.`,
        },
      ],
    }),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`Claude API ${resp.status}: ${err.slice(0, 200)}`);
  }

  const data = await resp.json();
  return data.content[0].text.trim();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'capture_element') {
    appendCapture({
      label:     message.label,
      meta:      message.meta,
      html:      message.html,
      url:       message.url,
      pageTitle: message.pageTitle,
      timestamp: new Date().toISOString(),
    }).then(() => console.log(`[Capture] ${message.label}`, message.meta));
    return;
  }

  if (message.action === 'download_text') {
    const dataUrl = 'data:text/plain;charset=utf-8,' + encodeURIComponent(message.text);
    chrome.downloads.download({ url: dataUrl, filename: message.filename, saveAs: false });
    console.log(`[Log] Downloaded "${message.filename}"`);
    return;
  }

  if (message.action === 'ask_ai') {
    askClaude(message)
      .then(answer => sendResponse({ ok: true, answer }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true; // keep channel open for async response
  }

  if (message.action === 'inject') {
    injectContentScripts(message.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true; // keep message channel open for async sendResponse
  }

  /*
  //relay pattern: content send message -> listen in background -> forward to popup
  if (message.action === 'state_changed') {
    chrome.runtime.sendMessage(message).catch(() => {});
  }
  */
});

// When a tab navigates (new page in multi-step form), re-inject content script if needed
chrome.tabs.onUpdated.addListener((tabId, changeInfo, _tab) => {
  if (changeInfo.status === 'complete' && activeTabs.has(tabId)) {
    chrome.tabs.sendMessage(tabId, { action: 'get_state' })
      .then(response => {
				console.log('[JobNav]', response)
        if (!response) {
          injectContentScripts(tabId).catch(() => {});
        }
      })
      .catch(() => {
        injectContentScripts(tabId).catch(() => {});
      });
  }
});
