// AI Radar: przebieg wysylki czyta tylko wysylki swojego numeru, nie cala kolekcje (limit Firestore, 11.12.2026).
const test = require('node:test');
const assert = require('node:assert/strict');
const { listIssueSends } = require('../api/newsletter-send');

test('listIssueSends pyta bazę tylko o wysyłki danego numeru', async () => {
  const calls = [];
  const fake = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return [
      { document: { name: 'projects/p/databases/(default)/documents/newsletter_sends/ai-radar-016__a', fields: { issue_id: { stringValue: 'ai-radar-016' }, subscriber_id: { stringValue: 'a' }, status: { stringValue: 'sent' } } } },
      { readTime: '2026-12-11T10:00:00Z' },
    ];
  };
  const rows = await listIssueSends('ai-radar-016', 'tok', fake);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /:runQuery$/);
  assert.equal(calls[0].opts.method, 'POST');
  const where = calls[0].opts.body.structuredQuery.where.fieldFilter;
  assert.equal(where.field.fieldPath, 'issue_id');
  assert.deepEqual(where.value, { stringValue: 'ai-radar-016' });
  assert.deepEqual(rows.map((r) => [r.id, r.subscriber_id, r.status]), [['ai-radar-016__a', 'a', 'sent']]);
});

test('listIssueSends: brak kolekcji to pusta lista', async () => {
  const fake = async () => { const e = new Error('nie ma'); e.statusCode = 404; throw e; };
  assert.deepEqual(await listIssueSends('x', 'tok', fake), []);
});
