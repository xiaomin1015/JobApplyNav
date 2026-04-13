// ─── Personal info auto-fill ──────────────────────────────────────────────────
// Fills fields Simplify doesn't handle (address, phone, etc.)
// Called after Simplify completes, before clicking Next.
// Depends on: utils.js (log, sleep, fillInput)

const PERSONAL_FIELD_MAP = [
  { ids: ['addressLine1', 'address1', 'streetAddress', 'street'], value: CONFIG.address },
  { ids: ['city', 'cityInput'],                                    value: CONFIG.city },
  { ids: ['state', 'stateInput', 'region'],                       value: CONFIG.state },
  { ids: ['postalCode', 'zipCode', 'zip'],                        value: CONFIG.zip },
  { ids: ['phone', 'phoneNumber', 'mobilePhone', 'workPhone'],    value: CONFIG.phone },
  { ids: ['country', 'countryInput'],                             value: CONFIG.country },
];

async function fillPersonalInfo() {
  // Search document + same-origin iframes (Workday uses iframes)
	log('Filling personal info fields...');
  const roots = [document];
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
  }

  let filled = 0;
  for (const { ids, value } of PERSONAL_FIELD_MAP) {
    for (const id of ids) {
      const sel = [
        `input[data-automation-id*="${id}" i]`,
        `input[name*="${id}" i]`,
        `input[placeholder*="${id}" i]`,
        `textarea[data-automation-id*="${id}" i]`,
      ].join(', ');

      for (const root of roots) {
        const el = root.querySelector(sel);
        if (el && !el.value) {
          fillInput(el, value);
          log(`Filled personal field "${id}": "${value}"`);
          filled++;
          break;
        }
      }
    }
  }

  //await sleep(500);
  await answerFormerEmployeeQuestion();
  await checkRequiredCheckboxes();
}

// ─── Former employee question ─────────────────────────────────────────────────
// Simplify has no profile field for "are you a former employee?" so it always
// skips it. We always answer No.

const FORMER_EMPLOYEE_KEYWORDS = [
  'former', 'previously employed',
  'previously worked', 'worked for', 'been employed',
  'previous worker', 'previous employee', 'contractor',
];

// NOTE: Currently assumes at most one former-employee question per page.
//       All `return` statements inside the group loop exit the function early
//       after the first match is handled.
// TODO: If pages with multiple such questions are encountered, replace `return`
//       with `break` inside the group loop so all matching groups get answered.
async function answerFormerEmployeeQuestion() {
	// for inside <iframe> elements
  const roots = [document];
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
  }
	//for (root of roots)
  //├── Strategy 1: scan groups (fieldset/radiogroup/group)
  //│     └── for each group → try radio strategies
  //└── Strategy 2: scan <select> elements   ← correctly at root level
  for (const root of roots) {
    // Strategy 1: Workday-style — <fieldset> or <div role="group"> whose legend/label
    //             contains a former-employee keyword, with <div role="radio"> children.
    const groups = [...new Set([
      ...root.querySelectorAll('fieldset'),
      ...root.querySelectorAll('[role="radiogroup"]'),
      ...root.querySelectorAll('[role="group"]'),
    ])];

    for (const group of groups) {
			// <fieldset>
  		//  <legend><label>Are you a previous worker...?</label></legend>
      const labelText = (
        group.querySelector('legend, label, [data-automation-id="promptOption"]')?.textContent ?? ''
      ).toLowerCase();

      if (!FORMER_EMPLOYEE_KEYWORDS.some(kw => labelText.includes(kw))) continue;

      log(`Former-employee question found: "${labelText.trim().slice(0, 150)}"`);

      const getLabel = input => input.labels?.[0] ?? root.querySelector(`label[for="${input.id}"]`);
      let target = null;

      // Workday-specific: <div role="radio"> with visible text
      const roleRadios = [...group.querySelectorAll('[role="radio"]')];
      if (roleRadios.length) {
        target = roleRadios.find(o => o.textContent.trim().toLowerCase() === 'no');
        if (!target) {
          log('Could not find "No" text in role=radio — clicking last option as fallback', 'warn');
          target = roleRadios.at(-1);
        }
      }

      // Workday-specific: <input type="radio" value="false"> (boolean encoding)
      if (!target) {
        const byValue = [...group.querySelectorAll('input[type="radio"]')].find(i => i.value === 'false');
        if (byValue) target = byValue; // click input directly — clicking label causes a trusted browser click on the input, falsely triggering userClickedPage
      }

      // Generic: <input type="radio"> matched by label text
      if (!target) {
        const inputs = [...group.querySelectorAll('input[type="radio"]')];
        const byText = inputs.find(i => getLabel(i)?.textContent.trim().toLowerCase() === 'no');
        if (byText) target = byText; // same reason — click input directly
      }

      if (target) {
        log(`Selecting "No": ${target.tagName.toLowerCase()}#${target.id}`);
        nativeClick(target);
        await sleep(300);
        return;
      }
    }

    // Strategy 2: <select> whose label text contains a keyword
    for (const select of root.querySelectorAll('select')) {
      const labelEl = select.labels?.[0] ?? root.querySelector(`label[for="${select.id}"]`);
      const labelText = (labelEl?.textContent ?? '').toLowerCase();
      if (!FORMER_EMPLOYEE_KEYWORDS.some(kw => labelText.includes(kw))) continue;

      log(`Former-employee <select> found — selecting "No"`);
      const noOption = [...select.options].find(o => o.text.trim().toLowerCase() === 'no');
      if (noOption) {
        fillInput(select, noOption.value);
        await sleep(300);
        return;
      }
    }
  }

  log('Former-employee question not found on this page');
}

// ─── Required checkboxes (e.g. Terms & Conditions) ───────────────────────────
// Workday uses aria-required="true" on checkboxes that must be checked before
// navigation. Simplify skips these, so we check them ourselves.

async function checkRequiredCheckboxes() {
  const roots = [document];
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
  }

  let checked = 0;
  for (const root of roots) {
    const candidates = root.querySelectorAll(
      'input[type="checkbox"][aria-required="true"], input[type="checkbox"][required]'
    );

    for (const checkbox of candidates) {
      const isChecked =
        checkbox.checked ||
        checkbox.getAttribute('aria-checked') === 'true';

      if (!isChecked) {
        log(`Checking required checkbox: id="${checkbox.id}" name="${checkbox.name}"`);
        nativeClick(checkbox);
        await sleep(300);
        checked++;
      }
    }
  }

  //await sleep(300);
}
