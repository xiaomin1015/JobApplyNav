// ─── Shared utilities ─────────────────────────────────────────────────────────
// Loaded first. All other content scripts depend on these globals.

const PREFIX = '[JobNav]';

// Buffer accumulates all log entries for the current page/application run.
// Flushed to a download file when the submit button is clicked.
const logBuffer = [];

function log(message, level = 'info') {
  const ts = new Date().toISOString().split('T')[1].slice(0, 8);
  const out = `${PREFIX} [${ts}] ${message}`;
  if (level === 'error') console.log('%c' + out, 'color: #ff4d4d; font-weight: bold');
  else if (level === 'warn') console.log('%c' + out, 'color: #ffcc00; font-weight: bold');
  else console.log('%c' + out, 'color: #4fc3f7');
  logBuffer.push({ ts, level, message });
}

function downloadLogs() {
  if (!logBuffer.length) return;
  const slug = location.href
    .replace(/^https?:\/\//, '')
    .replace(/\?.*$/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 60);
  const filename = `log_${slug}.txt`;
  const text = logBuffer.map(e => `[${e.ts}] [${e.level}] ${e.message}`).join('\n');
  chrome.runtime.sendMessage({ action: 'download_text', filename, text }).catch(() => {});
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// wait for elements mounted
function waitForElement(selector, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const deadline = start + timeoutMs;
    const check = () => {
      const el = document.querySelector(selector);
      if (el) {
        //log(`waitForElement: "${selector}" ready in ${Date.now() - start}ms`);
        return resolve(el);
      }
      if (Date.now() >= deadline){
				log(`waitForElement: "${selector}" timed out after ${Date.now() - start}ms`);
				return reject(new Error(`Element not found: ${selector}`));
			} 
      setTimeout(check, 200);
    };
    check();
  });
}

function fillInput(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) nativeSetter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input',  { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

// Simulates character-by-character typing for search inputs that filter on keydown/keyup.
// Use this instead of fillInput() when the field needs to observe each keystroke.
async function typeText(el, text, delay = 40) {
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  el.focus();
  for (const char of text) {
    el.dispatchEvent(new KeyboardEvent('keydown',  { key: char, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keypress', { key: char, bubbles: true, cancelable: true }));
    const next = el.value + char;
    if (nativeSetter) nativeSetter.call(el, next); else el.value = next;
    el.dispatchEvent(new InputEvent('input', { data: char, inputType: 'insertText', bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup',    { key: char, bubbles: true, cancelable: true }));
    await sleep(delay);
  }
}

// Dispatches the full pointer+mouse+click event sequence React/Workday responds to
function nativeClick(el) {
  el.focus();
  ['pointerover', 'pointerenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(type => {
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, view: window,
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
    }));
  });
}
//deprecated
// Waits until el no longer has aria-disabled="true", using MutationObserver for precision.
function waitForEnabled(el, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    if (el.getAttribute('aria-disabled') !== 'true') {
      log(`waitForEnabled: already enabled (0ms)`);
      return resolve(el);
    }
    const timer = setTimeout(() => {
      observer.disconnect();
      log(`waitForEnabled: timed out after ${Date.now() - start}ms`, 'warn');
      reject(new Error('waitForEnabled timed out'));
    }, timeoutMs);
    const observer = new MutationObserver(() => {
      if (el.getAttribute('aria-disabled') !== 'true') {
        clearTimeout(timer); observer.disconnect();
        log(`waitForEnabled: enabled after ${Date.now() - start}ms`);
        resolve(el);
      }
    });
    observer.observe(el, { attributes: true, attributeFilter: ['aria-disabled'] });
  });
}

// Calls React's onClick via the fiber's memoizedProps (bypasses DOM events)
function reactClick(el) {
  if (!el) return false;
  const key = Object.keys(el).find(k => k.startsWith('__reactProps') || k.startsWith('__reactFiber'));
  if (!key) return false;
  const fiber = el[key];
  const onClick = fiber?.onClick ?? fiber?.memoizedProps?.onClick ?? fiber?.pendingProps?.onClick;
  if (typeof onClick !== 'function') {
    log(`reactClick: no onClick on <${el.tagName.toLowerCase()}>`);
    return false;
  }
  onClick({ type: 'click', bubbles: true, cancelable: true, preventDefault: () => {}, stopPropagation: () => {}, target: el, currentTarget: el });
  return true;
}
