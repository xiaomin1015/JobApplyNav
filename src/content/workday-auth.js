// ─── Workday login / sign-up auto-fill ───────────────────────────────────────
// Handles the create-account and sign-in pages before the application form.
// Depends on: utils.js (log, sleep, waitForElement, fillInput, nativeClick)

const WD_EMAIL_SEL = 'input[data-automation-id="email"], input[type="email"]';

// Persisted in sessionStorage so it survives full-page redirects after sign-in.
// sessionStorage is per-tab and clears when the tab is closed.
const AUTH_DONE_KEY = 'jobNavAuthDone';
let authDone = sessionStorage.getItem(AUTH_DONE_KEY) === 'true';

// Returns true if it handled an auth page, false if this is a normal form page.
async function tryWorkdaySignIn() {
  if (!/myworkdayjobs\.com/i.test(window.location.hostname)) return false;
  if (authDone) return false;

  // Detect auth page by its unique submit buttons (rendered async, wait up to 6s)
  // aria-hidden="true"
	const AUTH_SEL = [
    'button[data-automation-id="createAccountSubmitButton"]',
    'button[data-automation-id="signInSubmitButton"]',
  ].join(', ');
  const authBtn = await waitForElement(AUTH_SEL, 6000).catch(() => null);
  if (!authBtn) return false;

  const isCreateAccount = authBtn.getAttribute('data-automation-id') === 'createAccountSubmitButton';

  const emailEl = await waitForElement(WD_EMAIL_SEL, 4000).catch(() => null);
  if (!emailEl) return true; // auth page but couldn't fill — still don't start autofill

  //log('Auth page detected');
  fillInput(emailEl, CONFIG.email);

  if (isCreateAccount) {
    //log('Create Account flow — filling passwords and submitting');
    const pwFields = await waitForElement('input[type="password"]', 4000).catch(() => null);
    if (!pwFields) { log('Password fields never appeared', 'warn'); return true; }
    [...document.querySelectorAll('input[type="password"]')].forEach((el, i) => {
      fillInput(el, CONFIG.password);
      //log(`Filled password field ${i + 1}`);
    });
		// giving React/Angular time to process the fillInput events before reading cb.checked
    await sleep(20);
    [...document.querySelectorAll('input[type="checkbox"]')].forEach((cb, i) => {
      if (!cb.checked) { cb.click(); log(`Checked checkbox ${i + 1}`); }
    });

    await sleep(1000);
    // Workday overlays a transparent div[data-automation-id="click_filter"] on top of the button
    const clickTarget = document.querySelector('div[data-automation-id="click_filter"]')
      ?? document.querySelector('button[data-automation-id="createAccountSubmitButton"]');
    if (clickTarget) {
      //log(`Clicking Create Account via: ${clickTarget.getAttribute('data-automation-id')}`);
      nativeClick(clickTarget);
    } else {
      log('Create Account target not found', 'warn');
    }

  } else {
    //log('Sign In flow — filling email + password and submitting');

    const pwEl = document.querySelector('input[type="password"]');
    if (!pwEl) { log('Password field not found', 'warn'); return true; }

    fillInput(pwEl, CONFIG.password);
    await sleep(1000);

    const submitBtn = document.querySelector('div[data-automation-id="click_filter"]')
      ?? document.querySelector('button[data-automation-id="signInSubmitButton"]');
    if (submitBtn) {
      log('Clicking Sign In');
      authDone = true;
      sessionStorage.setItem(AUTH_DONE_KEY, 'true');
			log('auth Done!!!!!!!!');
      nativeClick(submitBtn);
    }
  }
  return true;
}
