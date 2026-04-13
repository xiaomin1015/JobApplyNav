# Job Apply Navigator

A Chrome extension that automates multi-page job applications by:
1. Triggering **Simplify**'s "Autofill this page" button
2. Waiting for the autofill to complete
3. Clicking the form's **Next** button to advance to the next page

---

## Project Structure

```
job-apply-navigator/
├── manifest.json               # Extension config (MV3)
├── popup/
│   ├── popup.html              # Extension toolbar popup
│   ├── popup.css
│   └── popup.js
├── src/
│   ├── content/
│   │   ├── content.js          # Main orchestrator (injected into job pages)
│   │   ├── simplifyBridge.js   # Finds & interacts with Simplify's shadow DOM
│   │   └── pageNavigator.js    # Clicks ATS-specific "Next" buttons
│   ├── background/
│   │   └── background.js       # Service worker
│   └── utils/
│       └── logger.js
└── icons/                      # Add icon16.png, icon48.png, icon128.png
```

---

## Setup in VS Code

1. **Open the folder**: `File → Open Folder → job-apply-navigator/`
2. **Load in Chrome**:
   - Go to `chrome://extensions/`
   - Enable **Developer mode** (top right)
   - Click **Load unpacked** → select this folder
3. **Debug**: Use `F5` (requires the Debugger for Chrome extension installed in VS Code)

---

## ⚠️ Before It Will Work — Fill In Selectors

Simplify's button lives inside a **Shadow DOM**. You need to discover the real selectors:

1. Open a Workday job application page with Simplify installed
2. Open DevTools → Console
3. Paste:
   ```js
   document.querySelectorAll('*').forEach(el => {
     if (el.shadowRoot) {
       console.log(el.tagName, '#' + el.id, '.' + el.className,
         '\n', el.shadowRoot.innerHTML.slice(0, 300), '\n---');
     }
   });
   ```
4. Find the Simplify entry and note:
   - The **host element** selector → update `SIMPLIFY_HOST_SELECTOR` in `simplifyBridge.js`
   - The **autofill button** selector → update `AUTOFILL_BTN_SELECTOR` in `simplifyBridge.js`
   - Any **completion signals** (button text changes, disabled state, data attributes) → update `COMPLETION_SIGNALS`

---

## Adding Support for More ATS Platforms

Add a new entry to `ATS_CONFIGS` in `pageNavigator.js`:

```js
{
  name: 'MyNewATS',
  hostPattern: /mynewats\.com/,
  nextSelectors: ['button.next-step'],
}
```

---

## Icons

Drop PNG files into `icons/`:
- `icon16.png`  (16×16)
- `icon48.png`  (48×48)
- `icon128.png` (128×128)

Until then, Chrome will show a placeholder.
