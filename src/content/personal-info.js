// ─── Personal info auto-fill ──────────────────────────────────────────────────
// Fills fields Simplify doesn't handle (address, phone, etc.)
// Called after Simplify completes, before clicking Next.
// Depends on: utils.js (log, sleep, fillInput)

async function fillPersonalInfo_checking(unanswered=true) {
	const PERSONAL_FIELD_MAP = [
		{ ids: ['addressLine1', 'address1', 'streetAddress', 'street'], value: CONFIG.address },
		{ ids: ['city', 'cityInput'],                                    value: CONFIG.city },
		{ ids: ['state', 'stateInput', 'region'],                       value: CONFIG.state },
		{ ids: ['postalCode', 'zipCode', 'zip'],                        value: CONFIG.zip },
		{ ids: ['phone', 'phoneNumber', 'mobilePhone', 'workPhone'],    value: CONFIG.phone },
		{ ids: ['country', 'countryInput'],                             value: CONFIG.country },
	];
  // Search document + same-origin iframes (Workday uses iframes)
  const roots = [document];
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {
			log(`Could not access iframe for personal info filling — skipping that iframe.`, 'warn');
		}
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
        const isRequired = el && (el.required || el.getAttribute('aria-required') === 'true');
        if (el && !el.value && isRequired) {
          fillInput(el, value);
          filled++;
          break;
        }
      }
    }
  }

  //await sleep(500);
  await checkRequiredCheckboxes(roots);
  await verifyEducationFields(roots);
  await deleteLanguagesSection(roots);
  await answerUnknownQuestions(roots, unanswered);
}

// ─── AI question answering ────────────────────────────────────────────────────
// Routes a question + optional choices through background.js to the Claude API.
// Returns the answer string, or null if the API key is missing or the call fails.
async function askAI(question, options = []) {
  if (!CONFIG.apiKey || CONFIG.apiKey.startsWith('sk-ant-your')) {
    log('askAI: no API key configured, skipping', 'warn');
    return null;
  }
  try {
    const response = await chrome.runtime.sendMessage({
      action:     'ask_ai',
      question,
      options,
      apiKey:     CONFIG.apiKey,
      background: CONFIG.background ?? '',
    });
    if (response?.ok) {
			log(`askAI: ${response.answer} for Q: ${question.slice(0, 120)} with options: ${options}`)
      return response.answer;
    }
    log(`askAI failed: ${response?.error}`, 'warn');
  } catch (err) {
    log(`askAI error: ${err.message}`, 'warn');
  }
  return null;
}

// Scans DOM roots for all required questions and returns a structured list.
// if unanswered is true, only collect unanswered questions
// Each entry: { question, type: 'radio'|'select'|'multiselect'|'listbox-button'|'checkbox-group'|'textarea'|'text-input', options, els }
function collectRequiredQuestions(roots, unanswered = true) {
  const questions = [];
  const seen = new Set(); // deduplicate by question text across all roots and field types

  const push = entry => {
    if (seen.has(entry.question)) return;
    seen.add(entry.question);
    questions.push(entry);
  };

  for (const root of roots) {
    // ── Radio groups ──────────────────────────────────────────────────────
    const groups = [...new Set([
      ...root.querySelectorAll('fieldset'),
      ...root.querySelectorAll('[role="radiogroup"]'),
      ...root.querySelectorAll('[role="group"]'),
      ...root.querySelectorAll('[aria-required="true"]:has(input[type="radio"])'),
    ])];

    for (const group of groups) {
      const roleRadios  = [...group.querySelectorAll('[role="radio"]')];
      const inputRadios = [...group.querySelectorAll('input[type="radio"]')];
      const els = roleRadios.length ? roleRadios : inputRadios;
      if (!els.length) continue;

      // Only handle required groups
      const isRequired =
        group.getAttribute('aria-required') === 'true' ||
        els.some(r => r.required || r.getAttribute('aria-required') === 'true');
      if (!isRequired) continue;

      if (unanswered) {
        const answered = els.some(r => r.getAttribute('aria-checked') === 'true' || r.checked);
        if (answered) continue;
      }

      // Resolve aria-labelledby first (label element may be outside the group)
      const labelledById = group.getAttribute('aria-labelledby');
      const question = (
        (labelledById
          ? labelledById.trim().split(/\s+/).map(id => root.getElementById(id)?.textContent ?? '').join(' ')
          : null
        ) ||
        group.querySelector('legend, label, [data-automation-id="promptOption"]')?.textContent ||
        ''
      ).trim();
      if (!question) continue;

      const options = els.map(r => r.textContent?.trim() || r.value).filter(Boolean);
      captureElement('radio-group', group, { question, options });
      push({ question, type: 'radio', options, els });
    }

    // ── Selects ───────────────────────────────────────────────────────────
    for (const select of root.querySelectorAll(
      'select[required], select[aria-required="true"]'
    )) {
      if (unanswered && select.value && select.selectedIndex > 0 && select.options[select.selectedIndex]?.text.trim()) continue;
      const labelEl = select.labels?.[0] ?? root.querySelector(`label[for="${select.id}"]`);
      const question = labelEl?.textContent?.trim();
      if (!question) continue;

      const options = [...select.options].map(o => o.text.trim()).filter(Boolean);
      captureElement('select', select, { question, options });
      push({ question, type: 'select', options, els: [select] });
    }

    // ── Workday multiselect (custom widget, not a <select>) ──────────────
    for (const container of root.querySelectorAll('[data-automation-id="multiSelectContainer"]')) {
      const input = container.querySelector('input[aria-required="true"]');
      if (!input) continue;

      // Education fields are fully handled by verifyEducationFields — skip here
      const enclosingGroup = container.closest('[role="group"]');
      if (enclosingGroup && /education/i.test(enclosingGroup.getAttribute('aria-labelledby') ?? '')) continue;

      // tabindex="-1" means Workday withdrew the input from tab order — selection already made
      if (unanswered && input.getAttribute('tabindex') === '-1') continue;

      // Already has a selection when promptSelectionLabel is non-empty
      // (promptAriaInstruction can say "Expanded" when open-but-empty, so don't rely on it alone)
      const selectionLabel = container.querySelector('[data-automation-id="promptSelectionLabel"]')?.textContent?.trim() ?? '';
      const instruction    = container.querySelector('[data-automation-id="promptAriaInstruction"]')?.textContent?.trim() ?? '';
      const hasItems = selectionLabel.length > 0 || (/\d+ items? selected/i.test(instruction) && !instruction.startsWith('0'));
      if (unanswered && hasItems) continue;

      // Find label — check formField-* ancestor first (input id is often "fieldname--fieldname"),
      // then fall back to a label whose "for" matches the container or input id.
      const formFieldAncestor = container.closest('[data-automation-id^="formField-"]');
      const labelEl =
        formFieldAncestor?.querySelector('label') ??
        root.querySelector(`label[for="${container.id}"]`) ??
        root.querySelector(`label[for="${input.id}"]`) ??
        container.closest('[data-automation-id]')?.previousElementSibling?.querySelector('label') ??
        container.closest('div[class]')?.previousElementSibling;
      const question = labelEl?.textContent?.trim();
      if (!question) continue;

      captureElement('multiselect', container, { question });
      push({ question, type: 'multiselect', options: [], els: [input] });
    }

    // ── Workday listbox button (button[aria-haspopup="listbox"]) ─────────
    for (const btn of root.querySelectorAll('button[aria-haspopup="listbox"]')) {
      const isRequired =
        btn.getAttribute('aria-required') === 'true' ||
        btn.getAttribute('aria-invalid') === 'true' ||
        /required/i.test(btn.getAttribute('aria-label') ?? '');
      if (!isRequired) continue;

      // Empty when value is blank or text is the placeholder
      const isEmpty = !btn.value && /^select\b/i.test(btn.textContent.trim());
      if (unanswered && !isEmpty) continue;

      // Question is in aria-label; fall back to first <p> in legend's richText
      let question = (btn.getAttribute('aria-label') ?? '')
        .replace(/\s*select one\s*required\s*$/i, '')
        .replace(/\s*required\s*$/i, '')
        .trim();
      if (!question) {
        const legend = btn.closest('fieldset')?.querySelector('legend');
        question =
          legend?.querySelector('[data-automation-id="richText"] p')?.textContent?.replace(/\*$/, '').trim() ??
          legend?.textContent?.replace(/\*$/, '').trim() ?? '';
      }
      if (!question) continue;

      captureElement('listbox-button', btn, { question });
      push({ question, type: 'listbox-button', options: [], els: [btn] });
    }

    // ── Workday CheckboxGroup (select-all-that-apply) ────────────────────
    for (const group of root.querySelectorAll('fieldset[data-automation-id$="-CheckboxGroup"][aria-required="true"]')) {
      const checkboxes = [...group.querySelectorAll('input[type="checkbox"]')];
      if (!checkboxes.length) continue;

      const answered = checkboxes.some(cb => cb.checked || cb.getAttribute('aria-checked') === 'true');
      if (unanswered && answered) continue;

      // Question lives in the outer fieldset's legend richText
      const outerFieldset = group.closest('fieldset:not([data-automation-id$="-CheckboxGroup"])');
      const question =
        outerFieldset?.querySelector('[data-automation-id="richText"] p')?.textContent?.replace(/\*$/, '').trim() ??
        outerFieldset?.querySelector('legend')?.textContent?.replace(/\*$/, '').trim();
      if (!question) continue;

      const options = checkboxes.map(cb => {
        const label = root.querySelector(`label[for="${cb.id}"]`);
        return label?.textContent?.trim() ?? '';
      }).filter(Boolean);

      captureElement('checkbox-group', group, { question, options });
      push({ question, type: 'checkbox-group', options, els: checkboxes });
    }

    // ── Textareas ─────────────────────────────────────────────────────────
    for (const textarea of root.querySelectorAll(
      'textarea[required], textarea[aria-required="true"]'
    )) {
      if (unanswered && textarea.value.trim()) {
				continue;
			}
      const labelEl = textarea.labels?.[0] ?? root.querySelector(`label[for="${textarea.id}"]`);
      const legendEl = textarea.closest('fieldset')?.querySelector('legend');
      const legendText = legendEl
        ? [...legendEl.childNodes]
            .filter(n => !n.contains?.(textarea) && n !== textarea)
            .map(n => n.textContent?.trim())
            .join(' ')
            .replace(/\*$/, '')
            .trim()
        : null;
      const richTextP = textarea.closest('fieldset')?.querySelector('[data-automation-id="richText"] p');
      const question =
        labelEl?.textContent?.trim() ||
        richTextP?.textContent?.replace(/\*$/, '').trim() ||
        legendText ||
        textarea.getAttribute('placeholder')?.trim();
      log(`textarea "${textarea.id}": label="${labelEl?.textContent?.trim()}" richTextP="${richTextP?.textContent?.trim()}" legendText="${legendText}" placeholder="${textarea.getAttribute('placeholder')}" → question="${question}"`);
      if (!question) {
        log(`textarea "${textarea.id}" skipped — no question label found`, 'warn');
        continue;
      }
      captureElement('textarea', textarea, { question });
      push({ question, type: 'textarea', options: [], els: [textarea] });
    }

    // ── Required text inputs (e.g. primaryQuestionnaire short-answer fields) ──
    for (const input of root.querySelectorAll(
      'input[type="text"][required], input[type="text"][aria-required="true"]'
    )) {
      // Skip inputs already covered by other widget handlers
      if (input.closest('[data-automation-id="multiSelectContainer"]')) continue;
      if (input.closest('[data-automation-id="monikerSearchBox"]')) continue;
      if (unanswered && input.value.trim()) continue;

      const labelEl = input.labels?.[0] ?? root.querySelector(`label[for="${input.id}"]`);
      const legendEl = input.closest('fieldset')?.querySelector('legend');
      const legendText = legendEl
        ? [...legendEl.childNodes]
            .filter(n => !n.contains?.(input) && n !== input)
            .map(n => n.textContent?.trim())
            .join(' ')
            .replace(/\*$/, '')
            .trim()
        : null;
      const richTextP = input.closest('fieldset, [data-automation-id^="formField-"]')
        ?.querySelector('[data-automation-id="richText"] p');
      const question =
        labelEl?.textContent?.trim() ||
        input.getAttribute('aria-label')?.trim() ||
        richTextP?.textContent?.replace(/\*$/, '').trim() ||
        legendText ||
        input.getAttribute('placeholder')?.trim();
      log(`text-input "${input.id}": label="${labelEl?.textContent?.trim()}" ariaLabel="${input.getAttribute('aria-label')}" richTextP="${richTextP?.textContent?.trim()}" legendText="${legendText}" → question="${question}"`);
      if (!question) {
        log(`text-input "${input.id}" skipped — no question label found`, 'warn');
        continue;
      }
      captureElement('text-input', input, { question });
      push({ question, type: 'text-input', options: [], els: [input] });
    }
  }
  return questions;
}

// Searches a Workday monikerSearchBox multiselect, asks AI to pick the best option,
// and clicks it. Returns true if an option was picked, false otherwise.
// searchTerm  — typed into the search input to filter the virtual list
// aiPrompt    — question sent to askAI along with the filtered option texts
// fosCheck    — optional fallback predicate (o.textContent) if AI returns no match
async function searchMonikerAndPick(searchInput, searchTerm, aiPrompt, fosCheck) {
  const OPTION_SEL = [
    '[data-automation-id="activeListContainer"] [data-automation-id="menuItem"]',
    '[data-automation-id="multiselectList"] [role="option"]',
    '[data-automation-id="multiselectList"] [data-automation-id="multiselectListItem"]',
    '[data-automation-id="selectListContainer"] [role="option"]',
  ].join(', ');

  // click → focus → nativeSetter → Enter to trigger Workday's onSearch filter
  searchInput.click();
  await sleep(500);
  searchInput.focus();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  await sleep(1000);
  setter?.call(searchInput, searchTerm);
  searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));
  searchInput.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Enter', keyCode: 13, code: 'Enter', bubbles: true, cancelable: true }));
  await sleep(1000);

  const optionEls   = [...document.querySelectorAll(OPTION_SEL)];
  const optionTexts = optionEls.map(o => o.textContent.trim());
  if (!optionEls.length) return false;

  const aiAnswer = await askAI(aiPrompt, optionTexts);
  let best = null;
  if (aiAnswer) {
    const al = aiAnswer.toLowerCase();
    best = optionEls.find(o => o.textContent.trim().toLowerCase() === al)
      ?? optionEls.find(o => o.textContent.trim().toLowerCase().includes(al))
      ?? optionEls.find(o => al.includes(o.textContent.trim().toLowerCase()));
  }
  best = best ?? (fosCheck ? optionEls.find(o => fosCheck(o.textContent)) : null) ?? optionEls[0];

  log(`searchMonikerAndPick: picking "${best.textContent.trim()}"`);
  const inner = best.querySelector('div') ?? best;
  nativeClick(inner);
  await sleep(200);
  inner.click();
  await sleep(600);
  return true;
}

// Waits for a [role="listbox"] inside a [visibility="opened"] container using
// MutationObserver so we catch the exact moment the dropdown opens.
function waitForOpenedListbox(timeoutMs = 2000) {
  return new Promise(resolve => {
    const find = () => document.querySelector('[visibility="opened"] [role="listbox"]');
    const el = find();
    if (el) return resolve(el);
    const obs = new MutationObserver(() => {
      const found = find();
      if (found) { obs.disconnect(); resolve(found); }
    });
    obs.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['visibility'] });
    setTimeout(() => { obs.disconnect(); resolve(null); }, timeoutMs);
  });
}

// ─── Delete Languages section ─────────────────────────────────────────────────
// Workday sometimes pre-populates a Languages entry that we don't want.
// Finds every [role="group"] whose aria-labelledby references a "Languages" panel
// and clicks the Delete button inside it, then confirms if a dialog appears.
async function deleteLanguagesSection(roots) {
  const seenBtns = new Set();
  for (const root of roots) {
    const groups = [...root.querySelectorAll('[role="group"]')].filter(g =>
      /languages/i.test(g.getAttribute('aria-labelledby') ?? '')
    );
    for (const group of groups) {
      const deleteBtn = [...group.querySelectorAll('button')].find(
        b => /^delete$/i.test(b.textContent.trim())
      );
      if (!deleteBtn || seenBtns.has(deleteBtn)) continue;
      seenBtns.add(deleteBtn);
      log(`Languages: clicking Delete on group "${group.getAttribute('aria-labelledby')}"`);
      nativeClick(deleteBtn);
      await sleep(600);
      // Workday may show a confirmation dialog — click the confirm/delete button
      const confirmBtn = [...document.querySelectorAll('button')].find(
        b => /^delete$/i.test(b.textContent.trim()) && b !== deleteBtn
      );
      if (confirmBtn) {
        log('Languages: confirming deletion');
        nativeClick(confirmBtn);
        await sleep(600);
      }
    }
  }
}

// ─── Education field verification ─────────────────────────────────────────────
// Per-entry config: school name to enforce and search term + AI hint for field of study.
// Ordered to match Workday's DOM panel order (oldest entry is first in DOM)
const EDUCATION_CONFIG = [
  {
    keyword:     'tongji',
    school:      'Tongji University',
    schoolCheck: t => /tongji university/i.test(t) && !/institute|college/i.test(t),
    fosSearch:   'engineering',
    fosAI:       'Select the field of study that best represents Engineering / civil engineering / enginnering general, but not computer enginnering',
    fosCheck:    t => /engineering/i.test(t),
  },
  {
    keyword:     'northeastern',
    school:      'Northeastern University',
    schoolCheck: t => /northeastern university/i.test(t) && !/institute|neusoft/i.test(t) && !/[一-鿿]/.test(t),
    fosSearch:   'information',
    fosAI:       'Select the field of study that best represents Information Systems / Computer and Information Science, NOT management, business, accounting',
    fosCheck:    t => /information systems/i.test(t) && !/management/i.test(t) && !/business/i.test(t),
  },
];

// <div role = "group" aria-labelledby="Education-section">
//	<h4 color="#0071CE" id="Education-section" class="css-ccknvg">Education</h4>
//	<div role = "group" aria-labelledby="Education-1-panel">
//		<div>
//			<h5>
//			<button> delete </button>
//	 <div>
//		  <div data-automation-id="formField-schoolName">
//				<input type="text" id="education-252--schoolName" name="schoolName" value="Northeastern University">
// 			<div data-automation-id="formField-degree">
async function verifyEducationFields(roots) {
  const MULTISELECT_OPTION_SEL = [
    '[data-automation-id="activeListContainer"] [data-automation-id="menuItem"]',
    '[data-automation-id="multiselectList"] [role="option"]',
    '[data-automation-id="multiselectList"] [data-automation-id="multiselectListItem"]',
    '[data-automation-id="selectListContainer"] [role="option"]',
  ].join(', ');
  const PILL_SEL = [
    '[data-automation-id="selectedItem"]',
    '[data-automation-id="multiselectTag"]',
    '[role="option"][aria-selected="true"]',
  ].join(', ');

  for (const root of roots) {
    // Entry panels have a Delete button; the outer Education-section wrapper does not.
    const panels = [...root.querySelectorAll('[role="group"]')].filter(p =>
      /education/i.test(p.getAttribute('aria-labelledby') ?? '') &&
      [...p.querySelectorAll('button')].some(b => /^delete$/i.test(b.textContent.trim()))
    );

    const seen = new Set();
    for (const panel of panels) {
      const schoolInput = panel.querySelector(
        '[data-automation-id*="school"] input, input[name*="schoolName" i]'
      );
      const schoolPillTitle = panel.querySelector(
        '[data-automation-id*="school"] [data-automation-id="selectedItem"]'
      )?.getAttribute('title');
      const currentSchool = (schoolInput?.value?.trim() || schoolPillTitle || '');
      log(`verifyEducation panel "${panel.getAttribute('aria-labelledby')}": schoolInput=${!!schoolInput} schoolPillTitle="${schoolPillTitle}" → currentSchool="${currentSchool}"`);
      if (!currentSchool) continue;
      if (seen.has(currentSchool)) continue;
      seen.add(currentSchool);
      const config = EDUCATION_CONFIG.find(c =>
        currentSchool.toLowerCase().includes(c.keyword.toLowerCase())
      );
      if (!config) {
        log(`Education: unknown school "${currentSchool}" — skipping`);
        continue;
      }

      // ── School name correction ──────────────────────────────────────────
      // If the pill title is an alias (e.g. "Neusoft Institute… Northeastern University"),
      // search and re-select the canonical school name via monikerSearch.
      if (!config.schoolCheck(currentSchool)) {
        const schoolContainer = panel.querySelector(
          '[data-automation-id*="school"] [data-automation-id="multiSelectContainer"]'
        );
        const schoolSearchInput = schoolContainer?.querySelector('input');
        if (schoolSearchInput) {
          log(`Education: school name "${currentSchool}" needs correction → searching "${config.school}"`);
          await searchMonikerAndPick(
            schoolSearchInput,
            config.school,
            `Select the school named exactly "${config.school}, if not, select the one you think should be the same school as ${config.school}"`,
            config.schoolCheck
          );
        } else {
          log(`Education: school name needs correction but no search input found`, 'warn');
        }
      }

      // ── Field of study (multiselect) ────────────────────────────────────
      const fosContainer = panel.querySelector(
        '[data-automation-id*="fieldOfStudy"] [data-automation-id="multiSelectContainer"]'
      );
      log(`verifyEducation "${currentSchool}": fosContainer=${!!fosContainer}`);
      if (!fosContainer) continue;

      const pills     = [...fosContainer.querySelectorAll(PILL_SEL)];
      const pillTexts = pills.map(p => p.textContent.trim());
      if (pillTexts.length) log(`Education "${currentSchool}": FoS selected: [${pillTexts.join(', ')}]`);

      if (pillTexts.some(config.fosCheck)) {
        log(`Education: "${pillTexts}", Field of study ✓✓✓`);
        continue;
      }

      const searchInput = fosContainer.querySelector('input');
      if (!searchInput) { log(`Education "${currentSchool}": no FoS search input`, 'warn'); continue; }

      const picked = await searchMonikerAndPick(searchInput, config.fosSearch, config.fosAI, config.fosCheck);
      if (!picked) { log(`Education "${currentSchool}": no FoS options found`, 'warn'); continue; }
      captureElement('education-fos-pick', searchInput, { school: currentSchool });
    }
  }
}

// Receives pre-collected questions, asks the AI for each, and fills the answer.
async function answerUnknownQuestions(roots, unanswered = true) {
  if (!CONFIG.apiKey || CONFIG.apiKey.startsWith('sk-ant-your')) return;

	const questions = collectRequiredQuestions(roots, unanswered);
  if (!questions.length) return;
	const MAX_DEPTH = 3;
  for (const { question, type, options, els } of questions) {
    if (type === 'checkbox-group') {// Ask AI to return a comma-separated list of applicable options
			log(`checkbox-group to askAI:`)
      const answer = await askAI(
        `${question} (Reply with a comma-separated list of the applicable option texts exactly as written, or "None" if none apply.)`,
        options
      );
      if (!answer || /^none$/i.test(answer.trim())) continue;

      const selected = answer.split(/,/).map(s => s.trim().toLowerCase()).filter(Boolean);
      for (const cb of els) {
        const label = document.querySelector(`label[for="${cb.id}"]`);
        const labelText = label?.textContent?.trim().toLowerCase() ?? '';
        if (selected.some(s => labelText === s || labelText.includes(s) || s.includes(labelText))) {
          log(`checkbox-group: checking "${label?.textContent?.trim()}" for "${question.slice(0, 60)}"`);
          nativeClick(cb);
          await sleep(200);
        }
      }
    } else if (type === 'radio' || type === 'select' || type === 'textarea' || type === 'text-input') {
      log(`${type} → askAI: "${question.slice(0, 80)}"`);
      const answer = await askAI(question, options);
      if (!answer) { log(`${type} askAI returned null for "${question.slice(0, 60)}" — skipping`, 'warn'); continue; }

      if (type === 'radio') {
        const target = els.find(r =>
          (r.textContent?.trim() || r.value).toLowerCase() === answer.toLowerCase()
        );
        if (target) { nativeClick(target); await sleep(300); }
        else log(`askAI: no radio option matched "${answer}" for "${question.slice(0, 60)}"`, 'warn');

      } else if (type === 'select') {
        const select = els[0];
        const match = [...select.options].find(o => o.text.trim().toLowerCase() === answer.toLowerCase());
        if (match) { fillInput(select, match.value); await sleep(300); }
        else log(`askAI: no select option matched "${answer}" for "${question.slice(0, 60)}"`, 'warn');

      } else if (type === 'textarea' || type === 'text-input') {
        const el = els[0];
        nativeClick(el);
        await sleep(200);
        fillInput(el, answer);
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', keyCode: 9, code: 'Tab', bubbles: true, cancelable: true }));
        el.dispatchEvent(new KeyboardEvent('keyup',   { key: 'Tab', keyCode: 9, code: 'Tab', bubbles: true, cancelable: true }));
        el.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
        await sleep(300);
      }
    } else if (type === 'multiselect') {
      const input = els[0];
      const isSourceQ = /hear|source/i.test(question);

      nativeClick(input);
      await sleep(500);

      // monikerSearchBox is only injected when the dropdown is open — check after click
      const isMonikerSearch = !!input.closest('[data-automation-id="multiSelectContainer"]')
        ?.querySelector('[data-automation-id="monikerSearchBox"]');

      const OPTION_SEL = [
        '[data-automation-id="activeListContainer"] [data-automation-id="menuItem"]',
        '[data-automation-id="multiselectList"] [role="option"]',
        '[data-automation-id="multiselectList"] [data-automation-id="multiselectListItem"]',
        '[data-automation-id="selectListContainer"] [role="option"]',
        '[visibility="opened"] [role="option"]',
      ].join(', ');

      if (isMonikerSearch) {
        // Moniker-search (virtual list): document.querySelectorAll is global and would
        // cross-contaminate with other open dropdowns. searchMonikerAndPick filters the
        // list first with a search term, then picks from the scoped result.
        let searchTerm;
        if (isSourceQ) {
          searchTerm = 'linkedin';
        } else {
          const termAnswer = await askAI(
            `For the job application question "${question}", reply with a few words search term that will narrow the options list to the correct answer. Reply with ONLY the search term, nothing else.`,
            []
          );
          searchTerm = termAnswer?.trim() ?? '';
        }
        if (searchTerm) {
          log(`multiselect "${question.slice(0, 60)}" — isMonikerSearch, searching "${searchTerm}"`);
          await searchMonikerAndPick(input, searchTerm, question, null);
        } else {
          log(`multiselect "${question.slice(0, 60)}" — isMonikerSearch but no search term`, 'warn');
        }
      } else {
        if (isSourceQ) {
          await typeText(input, 'linkedin');
          await sleep(700);
        }

        for (let depth = 0; depth < MAX_DEPTH; depth++) {
          const allOptions = [...document.querySelectorAll(OPTION_SEL)];
          if (!allOptions.length) break;

          let pick;
          if (isSourceQ) {
            pick = allOptions[0];
          } else {
            const optionTexts = allOptions.map(o => o.textContent.trim());
            log(`multiselect to askAI with depth ${depth}`);

            const answer = optionTexts.length > 1 ? await askAI(question, optionTexts) : null;
            if (answer) {
              const al = answer.toLowerCase();
              pick = allOptions.find(o => o.textContent.trim().toLowerCase() === al);
              if (!pick) pick = allOptions.find(o => o.textContent.trim().toLowerCase().includes(al));
              if (!pick) pick = allOptions.find(o => al.includes(o.textContent.trim().toLowerCase()));
              if (!pick) {
                await typeText(input, answer);
                await sleep(700);
                const filtered = [...document.querySelectorAll(OPTION_SEL)];
                pick = filtered[0];
              }
            }
            pick = pick ?? allOptions[0];
          }

          log(`multiselect depth ${depth}: picking "${pick.textContent.trim().slice(0, 40)}" for "${question.slice(0, 60)}"`);
          captureElement('multiselect-pick', pick, { question, depth });
          const inner = pick.querySelector('div') ?? pick;
          nativeClick(inner);
          await sleep(200);
          inner.click();
          await sleep(600);
          if (!document.querySelector(OPTION_SEL)) break;
        }
        await sleep(300);
      }

    } else if (type === 'listbox-button') {
      const trigger = els[0];
      // Re-check: Workday may have pre-populated the field between collection and now
      if (trigger.value || !/^select\b/i.test(trigger.textContent.trim())) {
        log(`listbox: "${question.slice(0, 60)}" already filled ("${trigger.textContent.trim()}") — skipping`);
        continue;
      }
      nativeClick(trigger);

      const listbox = await waitForOpenedListbox(2000);
      if (!listbox) { log(`listbox: no opened listbox found for "${question.slice(0, 60)}"`, 'warn'); }
      else {
        const optionEls = [...listbox.querySelectorAll('[role="option"]:not([aria-disabled="true"])')];
        if (optionEls.length) {
          const optionTexts = optionEls.map(o => o.textContent.trim());
          let match = optionEls[0];
          if (optionTexts.length > 1) {
            const answer = await askAI(question, optionTexts);
            if (answer) {
              const found = optionEls.find(o => o.textContent.trim().toLowerCase() === answer.toLowerCase());
              if (found) match = found;
              else log(`listbox: no option matched "${answer}" for "${question.slice(0, 60)}" — using first`, 'warn');
            }
          }
          log(`listbox: clicking "${match.textContent.trim()}" for "${question.slice(0, 60)}"`);
          captureElement('listbox-pick', match, { question });
          const innerTarget = match.querySelector('div') ?? match;
          nativeClick(innerTarget);
          await sleep(200);
          innerTarget.click();
          await sleep(400);
        }
      }
      await sleep(300);
    }
  }
}

// ─── Former employee question ─────────────────────────────────────────────────
// Deprecated
async function answerFormerEmployeeQuestion() {
	const FORMER_EMPLOYEE_KEYWORDS = [
		'former', 'previously employed',
		'previously worked', 'worked for', 'been employed',
		'previous worker', 'previous employee', 'contractor',
	];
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

  //log('Former-employee question not found on this page');
}

// ─── Required checkboxes (e.g. Terms & Conditions) ───────────────────────────
// Workday uses aria-required="true" on checkboxes that must be checked before
// navigation. Simplify skips these, so we check them ourselves.
async function checkRequiredCheckboxes(roots) {
  for (const frame of document.querySelectorAll('iframe')) {
    try { if (frame.contentDocument) roots.push(frame.contentDocument); } catch (_) {}
  }

  let checked = 0;
  for (const root of roots) {
    const candidates = root.querySelectorAll(
      'input[type="checkbox"][aria-required="true"], input[type="checkbox"][required]'
    );

    for (const checkbox of candidates) {
      // If the checkbox lives inside a group that contains multiple required checkboxes,
      // it's a multi-select or mutually-exclusive choice question — skip it entirely.
      // Start from parentElement so closest() doesn't match aria-required on the input itself.
      const group = checkbox.parentElement?.closest(
        'fieldset, [role="radiogroup"], [role="group"], [data-automation-id$="CheckboxGroup"]'
      );
      if (group) {
        const siblingsInGroup = group.querySelectorAll(
          'input[type="checkbox"][aria-required="true"], input[type="checkbox"][required]'
        );
        if (siblingsInGroup.length > 1) {
          captureElement('checkbox-skipped-multi', group, {
            reason: 'multiple required checkboxes in group — treated as choice question',
            count: siblingsInGroup.length,
          });
          continue;
        }
      }

      const isChecked =
        checkbox.checked ||
        checkbox.getAttribute('aria-checked') === 'true';

      if (!isChecked) {
        captureElement('checkbox-clicked', checkbox, { id: checkbox.id, name: checkbox.name });
        log(`Checking required checkbox: id="${checkbox.id}" name="${checkbox.name}"`);
        nativeClick(checkbox);
        await sleep(300);
        checked++;
      }
    }
  }

  //await sleep(300);
}
