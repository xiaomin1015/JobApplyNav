/**
 * Tests for collectRequiredQuestions() in personal-info.js
 * Run with: node --test tests/collectRequiredQuestions.test.js
 *
 * Uses jsdom to create real DOM fixtures so the querySelector logic runs as it
 * would in the browser.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, '../src/content/personal-info.js'), 'utf8');

// ─── Load collectRequiredQuestions ─────────────────────────────────────────

global.CONFIG  = { address: '', city: '', state: '', zip: '', phone: '', country: '', apiKey: '' };
global.log     = () => {};

const exports = {};
const fn = new Function('exports', 'CONFIG', 'log', src + '\nexports.fn = collectRequiredQuestions;');
fn(exports, global.CONFIG, global.log);
const collectRequiredQuestions = exports.fn;

// ─── Helper: build a [document] root array from an HTML string ───────────────

function roots(html) {
  const { window } = new JSDOM(html);
  return [window.document];
}

// ─── Radio group tests ────────────────────────────────────────────────────────

describe('collectRequiredQuestions() — radio groups', () => {

  it('collects an unanswered required <fieldset> with <legend>', () => {
    const doc = roots(`
      <fieldset aria-required="true">
        <legend>Are you authorized to work in the US?</legend>
        <input type="radio" name="auth" value="Yes" required> Yes
        <input type="radio" name="auth" value="No"  required> No
      </fieldset>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].type, 'radio');
    assert.ok(qs[0].question.includes('authorized to work'));
    assert.deepEqual(qs[0].options, ['Yes', 'No']);
  });

  it('skips a radio group that is already answered', () => {
    const doc = roots(`
      <fieldset aria-required="true">
        <legend>Gender</legend>
        <input type="radio" name="gender" value="Female" required checked> Female
        <input type="radio" name="gender" value="Male"   required>        Male
      </fieldset>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

  it('skips a radio group that is not required', () => {
    const doc = roots(`
      <fieldset>
        <legend>Preferred contact method</legend>
        <input type="radio" name="contact" value="Email"> Email
        <input type="radio" name="contact" value="Phone"> Phone
      </fieldset>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

  it('collects a bare <div aria-required="true"> containing radio inputs (Workday pattern)', () => {
    // This is the disability-status / previous-worker pattern from the real Workday DOM
    const doc = roots(`
      <label id="radio-label11">Were you previously employed here?</label>
      <div aria-required="true" aria-labelledby="radio-label11">
        <input type="radio" id="r1" value="true"  aria-checked="false">
        <label for="r1">Yes</label>
        <input type="radio" id="r2" value="false" aria-checked="false">
        <label for="r2">No</label>
      </div>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.ok(qs[0].question.includes('previously employed'));
    assert.deepEqual(qs[0].options, ['true', 'false']); // value= since textContent is empty inside the input
  });

  it('resolves aria-labelledby with multiple IDs', () => {
    const doc = roots(`
      <span id="part1">Disability</span>
      <span id="part2">Status</span>
      <fieldset aria-required="true" aria-labelledby="part1 part2">
        <input type="radio" name="ds" value="Yes" required> Yes
        <input type="radio" name="ds" value="No"  required> No
      </fieldset>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.ok(qs[0].question.includes('Disability'));
    assert.ok(qs[0].question.includes('Status'));
  });

  it('skips a group with no question text', () => {
    const doc = roots(`
      <fieldset aria-required="true">
        <input type="radio" name="x" value="A" required> A
        <input type="radio" name="x" value="B" required> B
      </fieldset>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

});

// ─── Select tests ─────────────────────────────────────────────────────────────

describe('collectRequiredQuestions() — selects', () => {

  it('collects an unanswered required <select>', () => {
    const doc = roots(`
      <label for="country">Country</label>
      <select id="country" required>
        <option value="">-- select --</option>
        <option value="US">United States</option>
        <option value="CA">Canada</option>
      </select>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].type, 'select');
    assert.equal(qs[0].question, 'Country');
    assert.ok(qs[0].options.includes('United States'));
  });

  it('skips a select that already has a value chosen', () => {
    const doc = roots(`
      <label for="s">State</label>
      <select id="s" required>
        <option value="">--</option>
        <option value="CA" selected>California</option>
      </select>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

  it('skips a select with no associated label', () => {
    const doc = roots(`
      <select required>
        <option value="">--</option>
        <option value="A">A</option>
      </select>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

});

// ─── Textarea tests ───────────────────────────────────────────────────────────

describe('collectRequiredQuestions() — textareas', () => {

  it('collects an empty required textarea', () => {
    const doc = roots(`
      <label for="cover">Cover letter</label>
      <textarea id="cover" required></textarea>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].type, 'textarea');
    assert.equal(qs[0].question, 'Cover letter');
  });

  it('skips a textarea that already has content', () => {
    const doc = roots(`
      <label for="t">Summary</label>
      <textarea id="t" required>Already filled in.</textarea>
    `);
    assert.equal(collectRequiredQuestions(doc).length, 0);
  });

  it('falls back to placeholder when there is no label', () => {
    const doc = roots(`
      <textarea required placeholder="Describe yourself"></textarea>
    `);
    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].question, 'Describe yourself');
  });

});

// ─── Mixed page ───────────────────────────────────────────────────────────────

describe('collectRequiredQuestions() — mixed page', () => {

  it('collects multiple question types from one page and skips answered ones', () => {
    const doc = roots(`
      <!-- answered radio — should be skipped -->
      <fieldset aria-required="true">
        <legend>US work authorization</legend>
        <input type="radio" name="auth" value="Yes" required checked> Yes
        <input type="radio" name="auth" value="No"  required>        No
      </fieldset>

      <!-- unanswered radio -->
      <fieldset aria-required="true">
        <legend>Are you a veteran?</legend>
        <input type="radio" name="vet" value="Yes" required> Yes
        <input type="radio" name="vet" value="No"  required> No
      </fieldset>

      <!-- unanswered select -->
      <label for="edu">Highest education level</label>
      <select id="edu" required>
        <option value="">--</option>
        <option value="bs">Bachelor's</option>
        <option value="ms">Master's</option>
      </select>

      <!-- already answered select — skipped -->
      <label for="lang">Preferred language</label>
      <select id="lang" required>
        <option value="">--</option>
        <option value="en" selected>English</option>
      </select>

      <!-- unanswered textarea -->
      <label for="cover">Cover letter</label>
      <textarea id="cover" required></textarea>
    `);

    const qs = collectRequiredQuestions(doc);
    assert.equal(qs.length, 3);

    const types = qs.map(q => q.type);
    assert.ok(types.includes('radio'));
    assert.ok(types.includes('select'));
    assert.ok(types.includes('textarea'));
  });

});
