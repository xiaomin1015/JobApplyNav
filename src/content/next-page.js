// ─── Page navigator ───────────────────────────────────────────────────────────
// Detects the ATS and clicks the correct Next/Continue button.
// To add a new ATS, append an entry to ATS_CONFIGS.
// Depends on: utils.js (log, sleep)

const ATS_CONFIGS = [
  {
    name: 'Workday',
    hostPattern: /myworkdayjobs\.com/,
    nextSelectors: ['button[data-automation-id="pageFooterNextButton"]'],
    searchIframes: true,
  },
  {
    name: 'Greenhouse',
    hostPattern: /greenhouse\.io/,
    nextSelectors: ['button#submit_app', 'input[type="submit"]'],
  },
  {
    name: 'Lever',
    hostPattern: /jobs\.lever\.co/,
    nextSelectors: ['button.template-btn-submit'],
  },
  {
    // SmartRecruiters — jobs.smartrecruiters.com
    name: 'SmartRecruiters',
    hostPattern: /smartrecruiters\.com/,
    nextSelectors: [
      'button[data-ui="next-btn"]',
      'button.wui-btn--primary',
    ],
    filterByText: ['next', 'continue', 'submit application', 'submit'],
  },
  {
    // Ashby — jobs.ashbyhq.com
    // Confirmed selector: button.ashby-application-form-submit-button "Submit Application"
    // Single-page form — no intermediate Next, just one final Submit
    name: 'Ashby',
    hostPattern: /ashbyhq\.com/,
    nextSelectors: [
      'button.ashby-application-form-submit-button', // confirmed
    ],
    filterByText: ['submit application', 'submit', 'apply'],
  },
  {
    name: 'iCIMS',
    hostPattern: /icims\.com/,
    nextSelectors: ['input[value="Next"]', 'a.iCIMS_Button_Next'],
  },
  {
    // Oracle Fusion HCM / Oracle Cloud Recruiting
    // Confirmed selectors from live DOM inspection
    name: 'Oracle HCM',
    hostPattern: /oraclecloud\.com|oracle\.com/,
    nextSelectors: [
      'button.apply-flow-pagination__submit-button', // confirmed: Next / Submit button
      'button.apply-flow-pagination__button',        // broader fallback
    ],
    filterByText: ['next', 'continue', 'submit', 'save'],
    searchIframes: true,
  },
  {
    // SAP SuccessFactors — career5.successfactors.eu, successfactors.com
    name: 'SAP SuccessFactors',
    hostPattern: /successfactors\.(eu|com)/,
    nextSelectors: [
      'button[data-automation-id="button-next"]',
      'button[id$="-next"]',
      'button.sapMBtnEmphasized',
      'button[title="Next"]',
      'button[title="Continue"]',
    ],
    filterByText: ['next', 'continue', 'save', 'submit'],
  },
  {
    name: 'Generic',
    hostPattern: /.*/,
    nextSelectors: [
      'button[aria-label*="Next"]',
      'button[aria-label*="Continue"]',
      'button[type="submit"]',          // catches btn--pill and other custom submit buttons
      'button:not([disabled])',
    ],
    filterByText: ['next', 'continue', 'save and continue', 'proceed', 'submit', 'submit application'],
    searchIframes: true,
  },
];

function detectATS() {
  return ATS_CONFIGS.find(c => c.hostPattern.test(window.location.href)) ?? ATS_CONFIGS.at(-1);
}

function findNextButton(selector, config) {
  const start = Date.now();
  const roots = [document];
  if (config.searchIframes) {
    for (const frame of document.querySelectorAll('iframe')) {
      try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
    }
  }
  for (const root of roots) {
    try {
      for (const el of root.querySelectorAll(selector)) {
        if (!config.filterByText || config.filterByText.some(f => el.textContent.trim().toLowerCase().includes(f))) {
          //log(`findButton: "${selector}" found in ${Date.now() - start}ms`);
          return el;
        }
      }
    } catch (_) {}
  }
  log(`next button: "${selector}" not found (${Date.now() - start}ms)`);
  return null;
}

// ─── Workday progress bar ─────────────────────────────────────────────────────
// Updates currentStep and currentStepName (globals in autofill.js).
// The two try/catch blocks are independent — a missing label never affects { current, total }.
//
// Workday has two progress bar styles:
//   style 1: <li data-automation-id="progressBarActiveStep|progressBarCompletedStep|progressBarInactiveStep">
//              → active step is directly marked, findIndex on data-automation-id
//   style 2: done steps contain a checkmark SVG (.wd-icon-container), no explicit active marker
//              → current step = first <li> without .wd-icon-container
//              → caveat: findIndex returns 0 (not -1) when NO items have .wd-icon-container,
//                so this fallback only works correctly when at least one step is done
//
// Optional: pass originalStep to get a change-detection return value.
//   Returns true  if step changed
//   Returns false if unchanged, step not found, or no originalStep passed.
function updateWorkdayStep(originalStep) {
  try {
    const items = [...document.querySelectorAll('ol[data-automation-id="progressBar"] li')];
    if (items.length) {
      const activeIdx = items.findIndex(li => li.getAttribute('data-automation-id') === 'progressBarActiveStep');
      if (activeIdx !== -1) {
        currentStep = { current: activeIdx + 1, total: items.length };
      } else {
        const idx = items.findIndex(li => !li.querySelector('.wd-icon-container'));
        currentStep = { current: idx === -1 ? items.length : idx + 1, total: items.length };
      }
    } else {
      currentStep = null;
    }
  } catch (_) {
    currentStep = null;
  }

  if (!currentStep) return false;
  if (originalStep && currentStep.current === originalStep.current) return false;

  // Each <li> has two labels: [0] "step X of Y" (aria-live), [1] step name e.g. "Self Identify"
  try {
    const items = [...document.querySelectorAll('ol[data-automation-id="progressBar"] li')];
    if (items.length) {
      const activeIdx = items.findIndex(li => li.getAttribute('data-automation-id') === 'progressBarActiveStep');
      const activeLi = activeIdx !== -1
        ? items[activeIdx]
        : (() => { const idx = items.findIndex(li => !li.querySelector('.wd-icon-container')); return idx === -1 ? items.at(-1) : items[idx]; })();
      currentStepName = activeLi.querySelectorAll('label')[1]?.textContent.trim() || null;
    } else {
      currentStepName = null;
    }
  } catch (_) {
    currentStepName = null;
  }

  if (!originalStep) return false;
  return true;
}

// ─── Post-click self-check ─────────────────────────────────────────────────────
// After clicking Next, waits to see if the page actually transitioned.
// If it didn't, scans the form for what's still blocking navigation and logs it.

const PAGE_SNAP_ROOT_SEL = '[data-automation-id="wd-popup-content"], main, form';

function snapPage() {
  const root = document.querySelector(PAGE_SNAP_ROOT_SEL) ?? document.body;
  return root.innerHTML.slice(0, 800);
}

function diagnoseBlockers() {
  const roots = [document];
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
  }

  const issues = [];

  for (const root of roots) {
    // 1. Fields flagged as invalid by the ATS
    for (const el of root.querySelectorAll('[aria-invalid="true"]')) {
      const label =
        el.getAttribute('aria-label') ||
        root.querySelector(`label[for="${el.id}"]`)?.textContent?.trim() ||
        el.getAttribute('name') ||
        el.id ||
        el.tagName.toLowerCase();

      // Look for an associated error message
      const errId = el.getAttribute('aria-describedby');
      const errText = errId
        ? root.getElementById(errId)?.textContent?.trim()
        : null;

      issues.push(errText ? `"${label}": ${errText}` : `"${label}" is invalid`);
    }

    // 2. Required checkboxes that are still unchecked
    for (const cb of root.querySelectorAll('input[type="checkbox"][aria-required="true"], input[type="checkbox"][required]')) {
      if (!cb.checked && cb.getAttribute('aria-checked') !== 'true') {
        const label =
          root.querySelector(`label[for="${cb.id}"]`)?.textContent?.trim() ||
          cb.getAttribute('name') || cb.id;
        issues.push(`Required checkbox unchecked: "${label}"`);
      }
    }

    // 3. Visible error/alert banners — skip success/info confirmations
    for (const el of root.querySelectorAll('[role="alert"], .error-message, [class*="error"], [class*="Error"]')) {
      const text = el.textContent.trim().slice(0, 120);
      if (!text) continue;
      if (/successfully|success|uploaded|saved|complete/i.test(text)) continue;
      issues.push(`Alert: "${text}"`);
    }
  }

  // Deduplicate
  return [...new Set(issues)];
}

async function verifyNavigation(beforeSnap, { waitMs = 2000 } = {}) {
  await sleep(waitMs);
  const afterSnap = snapPage();

  if (afterSnap !== beforeSnap) {
    log('Navigation verified — page content changed');
    return true;
  }

  // Page did not change — diagnose why
  log('Click did not navigate — running self-check…', 'warn');
  const blockers = diagnoseBlockers();

  if (blockers.length) {
    log(`Self-check found ${blockers.length} blocker(s):`, 'warn');
    blockers.forEach((b, i) => log(`  [${i + 1}] ${b}`, 'warn'));
  } else {
    log('Self-check: no obvious blockers found (page may still be loading)', 'warn');
  }

  return false;
}

// Polls until the Next button is enabled and clicks it.
// Workday re-validates fields after autofill so the button may start disabled.
// After clicking, verifies that navigation actually occurred; if not, logs blockers.
async function clickNextButton({ timeoutMs = 12000 } = {}) {
  const config = detectATS();
  //log(`Detected ATS: ${config.name}`);

  return new Promise(resolve => {
    const deadline = Date.now() + timeoutMs;

    const attempt = () => {
      for (const sel of config.nextSelectors) {
        const btn = findNextButton(sel, config);
        if (btn) {
          if (!btn.disabled) {
            const btnText = btn.textContent.trim();
            log(`Clicking Next [${config.name}]: "${btnText.slice(0, 30)}"`);
            // Auto-download logs when this is the final submit button
            if (/submit/i.test(btnText)) downloadLogs();
            nativeClick(btn);
            resolve(true);
            // verifyNavigation commented out — relying on autofill.js restart timer instead
            // const beforeSnap = snapPage();
            // verifyNavigation(beforeSnap).then(navigated => resolve(navigated));
            return;
          } else {
						//log(`Next button found but disabled: "${btn.textContent.trim().slice(0, 40)}"`, 'warn');
					}
        }
      }
      if (Date.now() >= deadline) {
        log('Next button not clicked within timeout. Visible buttons:', 'warn');
        document.querySelectorAll('button').forEach(b =>
          log(`  [${b.disabled ? 'disabled' : 'enabled'}] automation-id="${b.getAttribute('data-automation-id')}" text="${b.textContent.trim().slice(0, 40)}"`, 'warn')
        );
        resolve(false);
      } else {
        setTimeout(attempt, 400);
      }
    };

    setTimeout(attempt, 1000); // initial delay for post-fill validation to settle
  });
}
