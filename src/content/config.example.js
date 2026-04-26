// ─── Config template ──────────────────────────────────────────────────────────
// Copy this file to config.js and fill in your real values.
// config.js is gitignored and should never be committed.

const CONFIG = {
  email:    'you@example.com',
  password: 'your-password',

  address: '123 Main St',
  city:    'Your City',
  state:   'CA',
  zip:     '00000',
  phone:   '0000000000',
  country: 'United States',

  // ─── Element capture (dev only) ─────────────────────────────────────────────
  // Set to true to snapshot every element the extension interacts with.
  // Export via getCapturedElements() in the background service worker console.
  captureElements: false,

  // ─── AI question answering ───────────────────────────────────────────────────
  // Used to answer non-standard job application questions (radio groups, selects,
  // textareas) that keyword matching cannot handle.
  apiKey: 'sk-ant-your-key-here',

  // Background context sent to the AI with every question.
  // Include your work history, skills, and anything relevant to job applications.
  background: `
    Name: Your Name
    Current role: Software Engineer at Acme Corp (2022–present)
    Previous role: Junior Developer at Startup Inc (2020–2022)
    Skills: JavaScript, React, Node.js, Python
    Education: B.S. Computer Science, State University, 2020
    Work authorization: Authorized to work in the US, no sponsorship needed
    Willing to relocate: No
    Desired salary: 120000
  `.trim(),
};
