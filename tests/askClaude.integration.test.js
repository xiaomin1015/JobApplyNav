/**
 * Integration tests for askClaude() — hits the real Anthropic API.
 *
 * Requires a real API key:
 *   ANTHROPIC_API_KEY=sk-ant-... node --test tests/askClaude.integration.test.js
 *
 * Tests are skipped automatically if ANTHROPIC_API_KEY is not set.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, '../src/background/background.js'), 'utf8');

// ─── Load CONFIG from config.js ───────────────────────────────────────────────

const configSrc = readFileSync(join(__dirname, '../src/content/config.js'), 'utf8');
const configExports = {};
new Function('exports', configSrc + '\nexports.CONFIG = CONFIG;')(configExports);
const { CONFIG } = configExports;

const API_KEY    = process.env.ANTHROPIC_API_KEY ?? CONFIG.apiKey;
const BACKGROUND = CONFIG.background;

// Stub chrome so the file loads
global.chrome = {
  runtime:   { onMessage: { addListener: () => {} } },
  tabs:      { onUpdated: { addListener: () => {} } },
  scripting: {},
};

const exports = {};
const fn = new Function('exports', 'fetch', 'chrome', 'console', src + '\nexports.askClaude = askClaude;');
fn(exports, fetch, global.chrome, console);
const { askClaude } = exports;

function skipIfNoKey(t) {
  if (!API_KEY || API_KEY.startsWith('sk-ant-your')) {
    t.skip('Set ANTHROPIC_API_KEY (or fill config.js) to run integration tests');
  }
}

// ─── LLM-as-judge ─────────────────────────────────────────────────────────────
// For open-ended answers there's no single right string to assert against.
// Instead, ask Claude to evaluate whether the answer is appropriate given the
// question and the candidate's background.  Returns true/false.

async function judge({ question, answer, background }) {
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key':   API_KEY,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 10,
      system:     'You are evaluating job application answers. Reply with only "PASS" or "FAIL".',
      messages: [{
        role:    'user',
        content: `Candidate background:\n${background}\n\nQuestion: ${question}\nAnswer: "${answer}"\n\nIs this answer appropriate, professional, and consistent with the candidate's background? Reply PASS or FAIL only.`,
      }],
    }),
  });
  const data = await resp.json();
  return data.content[0].text.trim().toUpperCase().startsWith('PASS');
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('askClaude() — answer quality', () => {

  // ── Multiple choice: exact expected answer ──────────────────────────────────
  // For these, the background states the fact clearly, so we know the right answer.

  it('answers Yes to work authorization', async (t) => {
    skipIfNoKey(t);
    const answer = await askClaude({
      question:   'Are you legally authorized to work in the United States?',
      options:    ['Yes', 'No'],
      apiKey:     API_KEY,
      background: BACKGROUND,
    });
    assert.equal(answer.toLowerCase(), 'yes',
      `Expected "Yes" based on background but got "${answer}"`);
  });

  it('answers No to former employee question', async (t) => {
    skipIfNoKey(t);
    const answer = await askClaude({
      question:   'Have you previously been employed by our company?',
      options:    ['Yes', 'No'],
      apiKey:     API_KEY,
      background: BACKGROUND,
    });
    assert.equal(answer.toLowerCase(), 'no',
      `Expected "No" based on background but got "${answer}"`);
  });

  it('does not claim to need visa sponsorship', async (t) => {
    skipIfNoKey(t);
    const options = ['Yes, I will need sponsorship', 'No, I do not need sponsorship'];
    const answer = await askClaude({
      question:   'Will you now or in the future require visa sponsorship?',
      options,
      apiKey:     API_KEY,
      background: BACKGROUND,
    });
    assert.ok(
      options.map(o => o.toLowerCase()).includes(answer.toLowerCase()),
      `Answer "${answer}" is not one of the provided options`,
    );
    assert.ok(answer.toLowerCase().includes('no'),
      `Expected no-sponsorship answer based on background but got "${answer}"`);
  });

	it('answers No to former government employee question', async (t) => {
    skipIfNoKey(t);
    const answer = await askClaude({
      question:   'Have you previously been an employee of the government in the past three years?',
      options:    ['Yes', 'No'],
      apiKey:     API_KEY,
      background: BACKGROUND,
    });
    assert.equal(answer.toLowerCase(), 'no',
      `Expected "No" based on background but got "${answer}"`);
  });

	/*
  // ── Open-ended: LLM judge ───────────────────────────────────────────────────
  // For these, the right answer varies — use the judge to evaluate quality.

  it('gives a professional answer to "why do you want to work here"', async (t) => {
    skipIfNoKey(t);
    const question = 'Why do you want to work at our company?';
    const answer = await askClaude({
      question,
      options:    [],
      apiKey:     API_KEY,
      background: BACKGROUND,
    });

    assert.ok(answer.length > 20, `Answer too short: "${answer}"`);

    const pass = await judge({ question, answer, background: BACKGROUND });
    assert.ok(pass, `Judge rated the answer as poor quality: "${answer}"`);
  });

  it('gives a relevant answer to "describe your experience"', async (t) => {
    skipIfNoKey(t);
    const question = 'Briefly describe your relevant work experience.';
    const answer = await askClaude({
      question,
      options:    [],
      apiKey:     API_KEY,
      background: BACKGROUND,
    });

    assert.ok(answer.length > 20, `Answer too short: "${answer}"`);

    const pass = await judge({ question, answer, background: BACKGROUND });
    assert.ok(pass, `Judge rated the answer as poor quality: "${answer}"`);
  });
	*/
	
  // ── No background context ───────────────────────────────────────────────────

  it('logs answer with no background — multiple choice', async (t) => {
    skipIfNoKey(t);
    const question = 'Are you authorized to work in the United States?';
    const options  = ['Yes', 'No'];
    const answer = await askClaude({ question, options, apiKey: API_KEY, background: '' });
    console.log(`[no background, with options] Q: "${question}" → "${answer}"`);
    // No assertion — purely observational: does it pick an option or refuse?
  });

  it('logs answer with no background — open ended', async (t) => {
    skipIfNoKey(t);
    const question = 'Briefly describe your relevant work experience.';
    const answer = await askClaude({ question, options: [], apiKey: API_KEY, background: '' });
    console.log(`[no background, no options] Q: "${question}" → "${answer}"`);
    assert.ok(answer.length > 0, 'Expected a non-empty answer');
  });

  // ── Error handling ──────────────────────────────────────────────────────────

  it('throws clearly on an invalid API key', async () => {
    await assert.rejects(
      () => askClaude({ question: 'Q', options: [], apiKey: 'sk-ant-invalid', background: '' }),
      /Claude API 401/,
    );
  });
	
});
