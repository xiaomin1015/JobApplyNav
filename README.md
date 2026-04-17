# Job Apply Navigator

A Chrome MV3 extension that automates multi-page job application forms by orchestrating **Simplify**'s autofill, filling extra fields Simplify skips, and automatically clicking Next/Continue to advance through every form step.

---

## How It Works (High Level)

1. When a supported job application page loads, the extension auto-starts an autofill flow
2. It waits for Simplify's "Autofill this page" button to appear, then clicks it
3. It watches for Simplify to finish
4. It fills additional fields Simplify doesn't handle — address, phone, former-employee questions, required checkboxes
5. It clicks the Next/Continue button and waits for the new page to render
6. The cycle repeats automatically until the final submit page

If the user interacts with the form mid-flow, auto-Next is skipped so the page doesn't switch away. The user can then manually click Continue and the extension picks up again on the new page.

---

## Autofill Flow

```text
                            start application
                                 │
                                 ▼
                    ┌─ Auth page? (Workday sign-in) ─┐
              YES   │                                │ NO
                    ▼                                │ 
                    │                                │
          handle sign up/log in                      │
                    │                                │
                    └──────────────┬─────────────────┘
                                   │
																	 ▼
							┌───────────►	 New page loads
							│					   			   │
              │                    ▼
              │       let Simplify's start filling this page
              │                    │
              │                    ▼
              │       Wait for Simplify to finish ────── User clicked page? ──▶ PAUSED
              │                    │                                                │
 (repeat cycle)                    ▼                                                │
              │       Fill extra fields Simplify skips                              │
              │       (address, former-employee question                            │
              │         required checkboxes)                                        │
              │                    │                                                │
              │                    ▼                                                │
              │          Auto-click Continue                   User manually clicks Continue
              │                    │                                                │
              │                    └────────────────────────────────────────────────┘
              │                                          │
              └──────────────────────────────────────────┘
```

---

## Requirements

### 1. Simplify extension

The **[Simplify](https://simplify.jobs)** Chrome extension must be installed and configured with your resume/profile. This extension orchestrates Simplify — it does not fill forms independently.

### 2. `config.js`

Copy the template and fill in your details:

```bash
cp src/content/config.example.js src/content/config.js
```

Edit `src/content/config.js`:

```js
const CONFIG = {
  email:    'you@example.com',
  password: 'your-password',    // used for Workday auto sign-in

  address: '123 Main St',
  city:    'Your City',
  state:   'CA',
  zip:     '00000',
  phone:   '0000000000',
  country: 'United States',
};
```

> `config.js` is gitignored and will never be committed.

### 3. Load the extension in Chrome

1. Go to `chrome://extensions/`
2. Enable **Developer mode** (top right toggle)
3. Click **Load unpacked** → select the `job-apply-navigator/` folder

---

## Supported ATS Platforms

Workday, Greenhouse, Lever, iCIMS, Oracle HCM, SmartRecruiters, Ashby, SAP SuccessFactors

To add a new platform, append an entry to `ATS_CONFIGS` in `src/content/page-navigator.js`.

---

---

## Critical Design Decisions

### Shadow DOM caching (`simplify-bridge.js`)

After clicking Simplify's `#fill-button`, Simplify **replaces** it with a pause button. A naive scan for `#fill-button` to find the shadow root would then fail. The fix: cache `_cachedRoot` the first time the shadow root is found, and reuse it even after the button is swapped.

### Same-URL SPA navigation (`navigation.js`)

Workday often advances between form steps **without changing the URL**, so `pushState`/`popstate` never fire. Two mechanisms handle this:

- `onUrlChange()` patches `history.pushState/replaceState` and polls every 800ms for URL changes
- A `MutationObserver` on `document.body` detects significant form content changes when the flow is idle/paused, resets state, and restarts autofill

### Manual Continue click detection (`autofill.js`)

A capture-phase click listener monitors all trusted clicks. If the user clicks a nav button (Next/Continue), it calls `waitForPageTransition()` — a `MutationObserver` on `document.body` that waits for the form content to change, then starts a fresh flow. Clicks on Simplify's panel and the extension panel are explicitly excluded so they don't interfere.

### userClickedPage flag (`autofill.js`)

If the user clicks a non-nav element while a flow is running, `userClickedPage` is set. Step 6 checks this and skips auto-clicking Next — preventing the extension from advancing the page while the user is reviewing or editing. The flag is reset at the start of every new page's flow.

### Workday auth persistence (`workday-auth.js`)

After signing in, Workday does a full-page redirect which re-injects content scripts and resets all variables. `authDone` is persisted in `sessionStorage` so the 6s auth-button wait is skipped on all subsequent pages within the same tab.

### Next button self-check (`page-navigator.js`)

After clicking Next, `diagnoseBlockers()` scans for `aria-invalid="true"` fields, unchecked required checkboxes, and visible error banners. Results are logged as warnings so you can see exactly what's preventing navigation.


