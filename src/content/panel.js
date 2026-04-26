// ─── Floating UI panel ────────────────────────────────────────────────────────
// Depends on: utils.js (log, sleep), autofill.js (startAutofillFlow, stopRequested,
//             setState, state), next-page.js (clickNextButton)

const STATE_LABELS = {
  idle:                 'Idle',
  waiting_for_simplify: 'Detecting Simplify…',
  autofilling:          'Autofilling…',
  filling_check:        'Filling personal info & checking',
  navigating:           'Navigating…',
  done:                 'Done ✓',
  paused:               'Paused — click → Next',
};

const STATE_COLORS = {
  idle:                 '#6b7280',
  waiting_for_simplify: '#f59e0b',
  autofilling:          '#3b82f6',
  filling_check:        '#06b6d4',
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
      background: #fff; border: 1px solid #e5e7eb; border-radius: 15px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.15); padding: 18px 21px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 18px; color: #111; min-width: 300px; user-select: none;
      transition: all 0.2s ease;
    }
    #jobnav-panel.collapsed {
      min-width: 0; padding: 9px 15px; border-radius: 999px; cursor: pointer;
    }
    #jobnav-panel.collapsed #jobnav-body { display: none; }
    #jobnav-panel.collapsed #jobnav-header { margin-bottom: 0; }
    #jobnav-panel.collapsed #jobnav-title { display: none; }
    #jobnav-panel.collapsed #jobnav-dismiss { display: none; }
    #jobnav-panel.collapsed #jobnav-expand { display: inline; }
    #jobnav-header {
      display: flex; align-items: center; justify-content: space-between; margin-bottom: 15px;
    }
    #jobnav-badge {
      font-size: 16px; font-weight: 500; padding: 3px 12px; border-radius: 999px;
      background: #6b7280; color: #fff; transition: background 0.2s;
    }
    #jobnav-dismiss, #jobnav-expand {
      background: none; border: none; cursor: pointer; font-size: 21px;
      color: #9ca3af; padding: 0 0 0 12px; line-height: 1;
    }
    #jobnav-dismiss:hover, #jobnav-expand:hover { color: #374151; }
    #jobnav-expand { display: none; }
    #jobnav-row { display: flex; gap: 12px; }
    #jobnav-row + #jobnav-row { margin-top: 9px; }
    #jobnav-row button {
      flex: 1; padding: 9px 0; border: none; border-radius: 9px;
      font-size: 18px; font-weight: 500; cursor: pointer;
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
      <span id="jobnav-title" style="font-weight:600;font-size:19px;">Job Apply Navigator</span>
      <span id="jobnav-badge">Idle</span>
      <button id="jobnav-expand" title="Expand">◀</button>
      <button id="jobnav-dismiss" title="Minimize">×</button>
    </div>
    <div id="jobnav-body">
      <div id="jobnav-step" style="font-size:14px;color:#6b7280;margin-bottom:10px;display:none;"></div>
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
  stopBtn.addEventListener('click', () => {
    log('Stop requested by user');
    stopRequested = true;
    try { pauseSimplify(); } catch (_) { log('pauseSimplify threw on stop', 'warn'); }
    setState('idle');
  });
  panel.querySelector('#jobnav-next').addEventListener('click', () => {
    clickNextButton({ timeoutMs: 5000 }).then(ok => {
      log(ok ? 'Next clicked on extension panel' : 'Next button not found', ok ? 'info' : 'warn');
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
  stopBtn.disabled  = false;

  // Step indicator — optional, hides itself if Workday progress bar isn't found
  const stepEl = document.getElementById('jobnav-step');
  if (stepEl) {
    if (currentStep) {
      stepEl.textContent = `Step ${currentStep.current} of ${currentStep.total}`;
      stepEl.style.display = '';
    } else {
      stepEl.style.display = 'none';
    }
  }
}

// Re-inject if Workday's SPA removes our panel
const panelObserver = new MutationObserver(() => {
  if (!document.getElementById('jobnav-panel') && document.body) {
    log('Panel removed — re-injecting');
    injectPanel();
  }
});
