// Runs the code of `Anonymize Classifier Record` from the workflow JSON on made-up mail and checks
// what leaves n8n. One test per rule that a production record once got wrong, plus what must stay.
// Run: npm run test:anonymizer
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DateTime } from 'luxon';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const wf = JSON.parse(fs.readFileSync(path.join(HERE, '../workflows/inbox-attachment-organizer.json'), 'utf8'));
const code = wf.nodes.find((n) => n.name === 'Anonymize Classifier Record').parameters.jsCode;
const anonymize = new Function('$', 'DateTime', '$now', code);

// Everything here is invented: the repo is public.
const record = ({ body = '', att = '', answer = {} } = {}) => {
  const nodes = {
    'Set Run Config': { owner_name: 'Anna Beispiel', owner_aliases: 'Maria', company_name: 'Beispiel-Labs', email_ID: 'm1' },
    'Build Email Context': {
      owner_email: 'anna.beispiel@example.net', direction: 'inbound',
      contact_name: 'Hans Sender', contact_email: 'hans.sender@example.org',
      cleaned_email: { data: [{ body_sanitized: body }] }, attachment_check: att,
    },
    'Classify Email': { output: { contact_name_extracted: '', ...answer } },
    'Get Email With Attachments': {
      date: '2026-12-08T10:00:00Z', from: { value: [{ name: 'Hans Sender', address: 'hans.sender@example.org' }] },
    },
  };
  const $ = (name) => ({ first: () => ({ json: nodes[name] }) });
  const [{ json }] = anonymize($, DateTime, { zoneName: 'Europe/Zurich' });
  return { query: JSON.parse(json.query), answer: json.answer };
};

test('a middle name listed in owner_aliases is removed', () => {
  const { query } = record({ body: 'Guten Tag Anna Maria Beispiel, danke.' });
  assert.match(query.body_sanitized, /Guten Tag John Doe, danke\./);
  assert.doesNotMatch(query.body_sanitized, /Maria/);
});

test('a phone number written without spaces becomes zeros', () => {
  const { query } = record({ body: 'Telefon: 0791234567' });
  assert.equal(query.body_sanitized, 'Telefon: 0000000000');
});

test('a phone number inside a tel: link becomes zeros', () => {
  const { query } = record({ body: 'Direkt 044 123 45 67<tel:+41%2044%20123%2045%2067>' });
  assert.doesNotMatch(query.body_sanitized, /[1-9]/);
});

test('a street written in capitals becomes the stand-in address', () => {
  const { query } = record({ body: 'Objekt: BAHNHOFSTRASSE 5, 8001 Zürich' });
  assert.equal(query.body_sanitized, 'Objekt: Musterstrasse 1, 0000 Musterstadt');
});

test('a link in the attachment text becomes [link], with its secret', () => {
  const { query } = record({ att: 'Update payment method (https://billing.example.com/p/session/flow?secret=live_abc123&referer=x)' });
  assert.equal(query.attachment_check, 'Update payment method ([link])');
});

test('invoice numbers, amounts and dates stay', () => {
  const body = "Rechnung Nr. 2026-1234 über CHF 1'371.00, fällig am 31.12.2026.";
  assert.equal(record({ body }).query.body_sanitized, body);
});

test('a -weg without postcode and town is no address', () => {
  const body = 'Mein Arbeitsweg 20 Minuten.';
  assert.equal(record({ body }).query.body_sanitized, body);
});

test('the answer stays valid JSON when it holds a link', () => {
  const { answer } = record({ answer: { message: 'Pay at https://pay.example.com/x?token=abc "now"' } });
  assert.equal(JSON.parse(answer).message, 'Pay at [link] "now"');
});
