import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBulkReviewItems,
  normalizeBulkDispatchSummary,
  selectBulkTargets,
} from './bulkReminderSummary.ts';
import type { SmsReminder, SmsTemplate } from '../../shared/types/domain.ts';

const SAMPLE_REMINDERS: SmsReminder[] = [
  {
    id: 'rem-1',
    owner_id: 'o1',
    owner_name: 'Fatima Mansouri',
    owner_phone: '+213555555555',
    animal_id: 'a1',
    animal_name: 'Nina',
    species: 'Chat',
    vaccine_name: 'Typhus-Coryza',
    due_date: '2026-08-20',
    reminder_type: 'VACCINATION_3D',
    scheduled_at: '2026-08-17T08:00:00+01:00',
    status: 'Scheduled',
    idempotency_key: 'k1',
  },
  {
    id: 'rem-2',
    owner_id: 'o2',
    owner_name: 'Karim Dubois',
    owner_phone: '0661223344',
    animal_id: 'a2',
    animal_name: 'Rocky',
    species: 'Chien',
    vaccine_name: 'CHPPi-L',
    due_date: '2026-08-20',
    reminder_type: 'VACCINATION_1D',
    scheduled_at: '2026-08-19T08:00:00+01:00',
    status: 'Scheduled',
    idempotency_key: 'k2',
  },
  {
    id: 'rem-3',
    owner_id: 'o3',
    owner_name: 'Amine Ziani',
    owner_phone: '0770112233',
    animal_id: 'a3',
    animal_name: 'Simba',
    species: 'Chat',
    vaccine_name: 'Rage',
    due_date: '2026-08-25',
    reminder_type: 'VACCINATION_7D',
    scheduled_at: '2026-08-18T08:00:00+01:00',
    status: 'Sent',
    idempotency_key: 'k3',
  },
];

const SAMPLE_TEMPLATES: SmsTemplate[] = [
  {
    id: 'tpl-vac-fr',
    category: 'VACCINATION',
    title: 'Standard FR',
    content: 'Cabinet My Vet: Bonjour {proprietaire}, vaccin {vaccin} pour {animal} le {date}.',
    language: 'fr',
    is_default: true,
  },
];

test('selectBulkTargets prioritizes explicit checkbox selection and falls back to active date filter', () => {
  const selected = selectBulkTargets(SAMPLE_REMINDERS, ['rem-2'], '');
  assert.deepEqual(
    selected.map((r) => r.id),
    ['rem-2']
  );

  const byDueDate = selectBulkTargets(SAMPLE_REMINDERS, [], '2026-08-20', 'Africa/Algiers');
  assert.deepEqual(
    byDueDate.map((r) => r.id),
    ['rem-1', 'rem-2']
  );
});

test('buildBulkReviewItems generates recipient details and rendered SMS message per target', () => {
  const items = buildBulkReviewItems([SAMPLE_REMINDERS[0]], SAMPLE_TEMPLATES, 'Africa/Algiers');
  assert.equal(items.length, 1);
  assert.equal(items[0].ownerName, 'Fatima Mansouri');
  assert.equal(items[0].phone, '+213555555555');
  assert.equal(items[0].carrier, 'Ooredoo');
  assert.equal(items[0].animalName, 'Nina');
  assert.equal(items[0].vaccineName, 'Typhus-Coryza');
  assert.equal(items[0].dueDateKey, '2026-08-20');
  assert.equal(
    items[0].message,
    'Cabinet My Vet: Bonjour Fatima Mansouri, vaccin Typhus-Coryza pour Nina le 2026-08-20.'
  );
});

test('normalizeBulkDispatchSummary separates Sent, Simulated, Skipped, and Failed cleanly', () => {
  const testSummary = normalizeBulkDispatchSummary(
    {
      total: 3,
      sent: 2,
      simulated: 2,
      realSent: 0,
      skippedNoConsent: 1,
      failed: 0,
      isSimulatedMode: true,
    },
    3,
    '2026-08-17T08:05:00.000Z'
  );
  assert.equal(testSummary.sent, 0);
  assert.equal(testSummary.simulated, 2);
  assert.equal(testSummary.skipped, 1);
  assert.equal(testSummary.failed, 0);
  assert.equal(testSummary.total, 3);
  assert.equal(testSummary.isSimulatedMode, true);

  const prodSummary = normalizeBulkDispatchSummary(
    {
      total: 3,
      sent: 2,
      simulated: 0,
      realSent: 2,
      skippedNoConsent: 0,
      failed: 1,
      isSimulatedMode: false,
      providerConfigured: true,
    },
    3,
    '2026-08-17T08:05:00.000Z'
  );
  assert.equal(prodSummary.sent, 2);
  assert.equal(prodSummary.simulated, 0);
  assert.equal(prodSummary.skipped, 0);
  assert.equal(prodSummary.failed, 1);
  assert.equal(prodSummary.isSimulatedMode, false);
});
