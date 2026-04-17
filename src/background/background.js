/**
 * background.js  —  Service Worker
 * Handles extension lifecycle, tab tracking, and relaying messages
 * between the popup and content scripts.
 */

// Track which tabs have the navigator active
const activeTabs = new Set();

const CONTENT_FILES = [
	'src/content/config.js',
  'src/content/utils.js',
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
