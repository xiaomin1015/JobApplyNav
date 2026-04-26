/**
 * Tests for askAI() in personal-info.js
 * Run with: node --test tests/askAI.test.js
 *
 * askAI() depends on two globals that don't exist in Node:
 *   - CONFIG  (extension config)
 *   - chrome.runtime.sendMessage  (browser API)
 * Both are stubbed below before the function is loaded.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// ─── Stub globals ─────────────────────────────────────────────────────────────

let sendMessageStub;   // replaced per-test

global.CONFIG = {
  apiKey:     'sk-ant-real-key',
  background: 'Test candidate background.',
};

global.chrome = {
  runtime: {
    sendMessage: (...args) => sendMessageStub(...args),
  },
};

// Stub log() — personal-info.js calls log() from utils.js
global.log = () => {};

// ─── Load the function under test ────────────────────────────────────────────
// personal-info.js uses no import/export, so we eval it to pull askAI into scope.
// We only need the askAI function, so we strip the parts that reference DOM APIs
// that don't exist in Node (PERSONAL_FIELD_MAP references CONFIG which is fine,
// but querySelectorAll etc. would throw at call time — not at load time — so the
// file loads cleanly).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, '../src/content/personal-info.js'), 'utf8');

// Execute the source so askAI becomes available in this module's scope.
// Use a sandboxed eval so top-level consts don't conflict with our globals.
const moduleExports = {};
const fn = new Function('exports', 'CONFIG', 'chrome', 'log', src + '\nexports.askAI = askAI;');
fn(moduleExports, global.CONFIG, global.chrome, global.log);
const { askAI } = moduleExports;

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('askAI()', () => {
  beforeEach(() => {
    // Reset to a valid key before each test
    global.CONFIG.apiKey = 'sk-ant-real-key';
    sendMessageStub = null;
  });

  it('returns null and skips sendMessage when apiKey is missing', async () => {
    global.CONFIG.apiKey = '';
    let called = false;
    sendMessageStub = () => { called = true; };

    const result = await askAI('Are you a US citizen?');

    assert.equal(result, null);
    assert.equal(called, false, 'sendMessage should not be called with no API key');
  });

  it('returns null and skips sendMessage when apiKey is the placeholder', async () => {
    global.CONFIG.apiKey = 'sk-ant-your-key-here';
    let called = false;
    sendMessageStub = () => { called = true; };

    const result = await askAI('Some question');

    assert.equal(result, null);
    assert.equal(called, false);
  });

  it('sends the correct message shape to chrome.runtime.sendMessage', async () => {
    let captured;
    sendMessageStub = (msg) => {
      captured = msg;
      return Promise.resolve({ ok: true, answer: 'Yes' });
    };

    await askAI('Are you authorized to work in the US?', ['Yes', 'No']);

    assert.equal(captured.action, 'ask_ai');
    assert.equal(captured.question, 'Are you authorized to work in the US?');
    assert.deepEqual(captured.options, ['Yes', 'No']);
    assert.equal(captured.apiKey, 'sk-ant-real-key');
    assert.equal(captured.background, 'Test candidate background.');
  });

  it('returns the answer string on a successful response', async () => {
    sendMessageStub = () => Promise.resolve({ ok: true, answer: 'No' });

    const result = await askAI('Were you previously employed here?', ['Yes', 'No']);

    assert.equal(result, 'No');
  });

  it('returns null and does not throw when response.ok is false', async () => {
    sendMessageStub = () => Promise.resolve({ ok: false, error: 'rate_limit_exceeded' });

    const result = await askAI('Some question');

    assert.equal(result, null);
  });

  it('returns null and does not throw when sendMessage rejects', async () => {
    sendMessageStub = () => Promise.reject(new Error('Extension context invalidated'));

    const result = await askAI('Some question');

    assert.equal(result, null);
  });

  it('passes an empty options array by default', async () => {
    let captured;
    sendMessageStub = (msg) => { captured = msg; return Promise.resolve({ ok: true, answer: '3' }); };

    await askAI('How many years of experience do you have?');

    assert.deepEqual(captured.options, []);
  });
});
