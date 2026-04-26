/**
 * Tests for askClaude() in background.js
 * Run with: node --test tests/askClaude.test.js
 *
 * askClaude() calls fetch() directly — we stub global.fetch per-test.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, '../src/background/background.js'), 'utf8');

// background.js uses chrome.* and registers listeners at the top level — stub them
// so the file loads without errors.
global.chrome = {
  runtime:   { onMessage: { addListener: () => {} } },
  tabs:      { onUpdated: { addListener: () => {} } },
  scripting: {},
};

let fetchStub;
global.fetch = (...args) => fetchStub(...args);

// Load askClaude from the source file
const exports = {};
const fn = new Function('exports', 'fetch', 'chrome', 'console', src + '\nexports.askClaude = askClaude;');
fn(exports, (...a) => fetchStub(...a), global.chrome, console);
const { askClaude } = exports;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeResponse(status, body) {
  return Promise.resolve({
    ok:   status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
    json: () => Promise.resolve(body),
  });
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('askClaude()', () => {
  beforeEach(() => { fetchStub = null; });

  it('calls the Anthropic messages endpoint', async () => {
    let calledUrl;
    fetchStub = (url, _opts) => {
      calledUrl = url;
      return makeResponse(200, { content: [{ text: 'Yes' }] });
    };

    await askClaude({ question: 'Are you a US citizen?', options: [], apiKey: 'sk-ant-test', background: '' });

    assert.equal(calledUrl, 'https://api.anthropic.com/v1/messages');
  });

  it('sends required headers including the browser-access header', async () => {
    let capturedHeaders;
    fetchStub = (_url, opts) => {
      capturedHeaders = opts.headers;
      return makeResponse(200, { content: [{ text: 'No' }] });
    };

    await askClaude({ question: 'Q', options: [], apiKey: 'sk-ant-key', background: '' });

    assert.equal(capturedHeaders['x-api-key'], 'sk-ant-key');
    assert.equal(capturedHeaders['anthropic-version'], '2023-06-01');
    assert.ok(capturedHeaders['anthropic-dangerous-direct-browser-access'],
      'must include the browser-access header');
    assert.equal(capturedHeaders['content-type'], 'application/json');
  });

  it('includes the candidate background in the system prompt', async () => {
    let capturedBody;
    fetchStub = (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return makeResponse(200, { content: [{ text: 'answer' }] });
    };

    await askClaude({ question: 'Q', options: [], apiKey: 'k', background: 'Has 5 years of Java experience.' });

    const systemText = capturedBody.system[0].text;
    assert.ok(systemText.includes('Has 5 years of Java experience.'), 'background should appear in system prompt');
  });

  it('appends options to the user message when provided', async () => {
    let capturedBody;
    fetchStub = (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return makeResponse(200, { content: [{ text: 'Yes' }] });
    };

    await askClaude({ question: 'Authorized to work?', options: ['Yes', 'No'], apiKey: 'k', background: '' });

    const userContent = capturedBody.messages[0].content;
    assert.ok(userContent.includes('Yes | No'), 'options should appear in user message');
  });

  it('omits options text when options array is empty', async () => {
    let capturedBody;
    fetchStub = (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return makeResponse(200, { content: [{ text: '5' }] });
    };

    await askClaude({ question: 'Years of experience?', options: [], apiKey: 'k', background: '' });

    const userContent = capturedBody.messages[0].content;
    assert.ok(!userContent.includes('Options'), 'no options text when options is empty');
  });

  it('returns the trimmed answer text on success', async () => {
    fetchStub = () => makeResponse(200, { content: [{ text: '  No  ' }] });

    const result = await askClaude({ question: 'Q', options: [], apiKey: 'k', background: '' });

    assert.equal(result, 'No');
  });

  it('throws an error when the API returns a non-OK status', async () => {
    fetchStub = () => makeResponse(401, '{"error":"invalid_api_key"}');

    await assert.rejects(
      () => askClaude({ question: 'Q', options: [], apiKey: 'bad', background: '' }),
      /Claude API 401/,
    );
  });

  it('throws an error on 429 rate limit', async () => {
    fetchStub = () => makeResponse(429, '{"error":"rate_limit_exceeded"}');

    await assert.rejects(
      () => askClaude({ question: 'Q', options: [], apiKey: 'k', background: '' }),
      /Claude API 429/,
    );
  });
});
