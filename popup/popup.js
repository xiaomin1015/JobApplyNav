/**
 * popup.js
 * Drives the popup UI — sends commands to the content script.
 * On init, injects content files: content/.js into the active tab if not already present.
 */

const btnStart  = document.getElementById('btn-start');
const btnStop   = document.getElementById('btn-stop');
const badge     = document.getElementById('status-badge');
const logOutput = document.getElementById('log-output');

const STATE_LABELS = {
  idle:                 'Idle',
  waiting_for_simplify: 'Detecting Simplify…',
  autofilling:          'Autofilling…',
  navigating:           'Navigating…',
  done:                 'Done ✓',
};

// ─── Init ─────────────────────────────────────────────────────────────────────

async function init() {
  const tab = await getActiveTab();
  if (!tab) return;

	// manifest auto-injects content scripts
	// but if userreload the extension, chrome doesn't re-inject into already-open tabs
  const contentScriptAlive = await ping(tab.id);
  if (contentScriptAlive) {
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'get_state' });
		if (response?.state) applyState(response.state);
    return;
  }

  // content script not running yet — ask background to inject
  try {
    await chrome.runtime.sendMessage({ action: 'inject', tabId: tab.id });
    setLog('Ready — click Start to begin.');
    applyState('idle');
  } catch (err) {
    setLog(`Cannot inject into this page.\n${err.message}`);
  }
}

// ─── Buttons ──────────────────────────────────────────────────────────────────

btnStart.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'start_autofill' });
    applyState('waiting_for_simplify');
  } catch {
    setLog('ERROR: Could not reach content script.');
  }
});

btnStop.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;
  await chrome.tabs.sendMessage(tab.id, { action: 'stop' }).catch(() => {});
  applyState('idle');
});

// ─── State updates from content script ───────────────────────────────────────
// listens for state_changed messages from content script
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'state_changed') applyState(message.state);
});

// ─── Helpers ──────────────────────────────────────────────────────────────────


/** Returns true if the content script is already alive in the tab. */
async function ping(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { action: 'get_state' });
    return r != null;
  } catch {
    return false;
  }
}

function applyState(state) {
  const label = STATE_LABELS[state] ?? state;
  badge.textContent = label;
  badge.className   = `badge ${state}`;
  setLog(label);
  const isRunning = !['idle', 'done'].includes(state);
  btnStart.disabled = isRunning;
  btnStop.disabled  = !isRunning;
}

function setLog(text) {
  logOutput.textContent = text;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab ?? null;
}

init();
