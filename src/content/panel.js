// ─── Floating UI panel ────────────────────────────────────────────────────────
// Depends on: utils.js (log, sleep), autofill.js (startAutofillFlow, stopRequested,
//             setState, state), page-navigator.js (clickNextButton)

const STATE_LABELS = {
  idle:                 'Idle',
  waiting_for_simplify: 'Detecting Simplify…',
  autofilling:          'Autofilling…',
  filling_personal:     'Filling personal info…',
  navigating:           'Navigating…',
  done:                 'Done ✓',
  paused:               'Paused — click → Next',
};

const STATE_COLORS = {
  idle:                 '#6b7280',
  waiting_for_simplify: '#f59e0b',
  autofilling:          '#3b82f6',
  filling_personal:     '#06b6d4',
  navigating:           '#8b5cf6',
  done:                 '#10b981',
  paused:               '#f59e0b',
};

let badgeEl, startBtn, stopBtn;
let panelCollapsed = false;

function injectPanel() {
  document.getElementById('jobnav-panel')?.remove();

  const style = document.createElement('style');
  style.id = 'jobnav-style';
  style.textContent = `
    #jobnav-panel {
      position: fixed; bottom: 20px; right: 20px; z-index: 2147483647;
      background: #fff; border: 1px solid #e5e7eb; border-radius: 10px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.15); padding: 12px 14px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 12px; color: #111; min-width: 200px; user-select: none;
      transition: all 0.2s ease;
    }
    #jobnav-panel.collapsed {
      min-width: 0; padding: 6px 10px; border-radius: 999px; cursor: pointer;
    }
    #jobnav-panel.collapsed #jobnav-body { display: none; }
    #jobnav-panel.collapsed #jobnav-header { margin-bottom: 0; }
    #jobnav-panel.collapsed #jobnav-title { display: none; }
    #jobnav-panel.collapsed #jobnav-dismiss { display: none; }
    #jobnav-panel.collapsed #jobnav-expand { display: inline; }
    #jobnav-header {
      display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;
    }
    #jobnav-badge {
      font-size: 11px; font-weight: 500; padding: 2px 8px; border-radius: 999px;
      background: #6b7280; color: #fff; transition: background 0.2s;
    }
    #jobnav-dismiss, #jobnav-expand {
      background: none; border: none; cursor: pointer; font-size: 14px;
      color: #9ca3af; padding: 0 0 0 8px; line-height: 1;
    }
    #jobnav-dismiss:hover, #jobnav-expand:hover { color: #374151; }
    #jobnav-expand { display: none; }
    #jobnav-row { display: flex; gap: 8px; }
    #jobnav-row + #jobnav-row { margin-top: 6px; }
    #jobnav-row button {
      flex: 1; padding: 6px 0; border: none; border-radius: 6px;
      font-size: 12px; font-weight: 500; cursor: pointer;
    }
    #jobnav-row button:disabled { opacity: 0.4; cursor: default; }
    #jobnav-start { background: #3b82f6; color: #fff; }
    #jobnav-stop  { background: #ef4444; color: #fff; }
    #jobnav-next  { background: #10b981; color: #fff; }
  `;
  document.getElementById('jobnav-style')?.remove();
  document.head.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'jobnav-panel';
  panel.innerHTML = `
    <div id="jobnav-header">
      <span id="jobnav-title" style="font-weight:600;font-size:13px;">Job Apply Navigator</span>
      <span id="jobnav-badge">Idle</span>
      <button id="jobnav-expand" title="Expand">◀</button>
      <button id="jobnav-dismiss" title="Minimize">×</button>
    </div>
    <div id="jobnav-body">
      <div id="jobnav-row">
        <button id="jobnav-start">▶ Start</button>
        <button id="jobnav-stop" disabled>■ Stop</button>
      </div>
      <div id="jobnav-row" style="margin-top:6px;">
        <button id="jobnav-next">→ Next Page</button>
      </div>
    </div>
  `;
  document.body.appendChild(panel);

  badgeEl  = panel.querySelector('#jobnav-badge');
  startBtn = panel.querySelector('#jobnav-start');
  stopBtn  = panel.querySelector('#jobnav-stop');

  // Collapse / expand
  panel.querySelector('#jobnav-dismiss').addEventListener('click', () => {
    panelCollapsed = true;
    panel.classList.add('collapsed');
  });
  panel.querySelector('#jobnav-expand').addEventListener('click', () => {
    panelCollapsed = false;
    panel.classList.remove('collapsed');
  });
  panel.addEventListener('click', e => {
    if (panelCollapsed && e.target === panel) {
      panelCollapsed = false;
      panel.classList.remove('collapsed');
    }
  });

  startBtn.addEventListener('click', () => startAutofillFlow());
  stopBtn.addEventListener('click', () => { stopRequested = true; setState('idle'); });
  panel.querySelector('#jobnav-next').addEventListener('click', () => {
    log('Manual Next clicked');
    clickNextButton({ timeoutMs: 5000 }).then(ok => {
      log(ok ? 'Next clicked' : 'Next button not found', ok ? 'info' : 'warn');
      if (ok) setTimeout(() => { setState('idle'); startAutofillFlow(); }, 1500);
    });
  });

  // Restore collapsed state if it was collapsed before re-injection
  if (panelCollapsed) panel.classList.add('collapsed');
  updatePanel(state);
}

function updatePanel(s) {
  if (!badgeEl) return;
  badgeEl.textContent = STATE_LABELS[s] ?? s;
  badgeEl.style.background = STATE_COLORS[s] ?? '#6b7280';
  const isRunning = !['idle', 'done', 'paused'].includes(s);
  startBtn.disabled = isRunning;
  stopBtn.disabled  = !isRunning;
}

// Re-inject if Workday's SPA removes our panel
const panelObserver = new MutationObserver(() => {
  if (!document.getElementById('jobnav-panel') && document.body) {
    log('Panel removed — re-injecting');
    injectPanel();
  }
});
