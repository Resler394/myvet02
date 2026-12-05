import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getReminderDueDateKey,
  getReminderScheduledDateKey,
  groupRemindersByDueDate,
  pickRelevantVaccination,
  reminderMatchesDateFilter,
} from './reminderGrouping';
import type { SmsReminder, VaccinationRecord } from '../types';

const sampleReminders: SmsReminder[] = [
  {
    id: 'r1',
    owner_id: 'o1',
    owner_name: 'Fatima Mansouri',
    animal_id: 'a1',
    animal_name: 'Nina',
    vaccine_name: 'Vaccin annuel',
    due_date: '2026-08-20',
    reminder_type: 'VACCINATION_7D',
    scheduled_at: '2026-08-13T08:00:00+01:00',
    status: 'Sent',
    idempotency_key: 'k1',
  },
  {
    id: 'r2',
    owner_id: 'o1',
    owner_name: 'Fatima Mansouri',
    animal_id: 'a1',
    animal_name: 'Nina',
    vaccine_name: 'Vaccin annuel',
    due_date: '2026-08-20',
    reminder_type: 'VACCINATION_3D',
    scheduled_at: '2026-08-17T08:00:00+01:00',
    status: 'Scheduled',
    idempotency_key: 'k2',
  },
  {
    id: 'r3',
    owner_id: 'o2',
    owner_name: 'Karim Dubois',
    animal_id: 'a2',
    animal_name: 'Rocky',
    appointment_date: '2026-08-18',
    reminder_type: 'APPOINTMENT_24H',
    scheduled_at: '2026-08-17T09:00:00+01:00',
    status: 'Scheduled',
    idempotency_key: 'k3',
  },
  {
    id: 'r4',
    owner_id: 'o3',
    owner_name: 'Yacine Laurent',
    animal_id: 'a3',
    animal_name: 'Maya',
    due_date: '2026-08-15',
    reminder_type: 'VACCINATION_1D',
    scheduled_at: '2026-08-14T08:00:00+01:00',
    status: 'Cancelled',
    idempotency_key: 'k4',
  },
];

test('getReminderDueDateKey prefers due_date, then appointment_date, then scheduled_at', () => {
  assert.equal(getReminderDueDateKey(sampleReminders[0]), '2026-08-20');
  assert.equal(getReminderDueDateKey(sampleReminders[2]), '2026-08-18');
  assert.equal(
    getReminderDueDateKey({ scheduled_at: '2026-08-22T10:00:00+01:00' }),
    '2026-08-22'
  );
  assert.equal(getReminderScheduledDateKey(sampleReminders[1]), '2026-08-17');
});

test('groupRemindersByDueDate groups active reminders sorted chronologically by due date', () => {
  const groups = groupRemindersByDueDate(sampleReminders);
  assert.equal(groups.length, 2);

  assert.equal(groups[0].dueDateKey, '2026-08-18');
  assert.equal(groups[0].totalCount, 1);
  assert.equal(groups[0].scheduledCount, 1);

  assert.equal(groups[1].dueDateKey, '2026-08-20');
  assert.equal(groups[1].totalCount, 2);
  assert.equal(groups[1].scheduledCount, 1);
  assert.equal(groups[1].sentCount, 1);
});

test('reminderMatchesDateFilter matches either due_date or scheduled_at date', () => {
  assert.equal(reminderMatchesDateFilter(sampleReminders[1], '2026-08-20'), true);
  assert.equal(reminderMatchesDateFilter(sampleReminders[1], '2026-08-17'), true);
  assert.equal(reminderMatchesDateFilter(sampleReminders[1], '2026-08-25'), false);
  assert.equal(reminderMatchesDateFilter(sampleReminders[1], ''), true);
});

test('pickRelevantVaccination prioritizes overdue and scheduled vaccines by nearest due date', () => {
  const records: VaccinationRecord[] = [
    {
      id: 'v1',
      animalId: 'pet-1',
      ownerId: 'c1',
      vaccineName: 'Rage',
      administeredDate: '2025-01-10',
      nextDueDate: '2026-01-10',
      veterinarian: 'Dr. Vet',
      status: 'Effectué',
    },
    {
      id: 'v2',
      animalId: 'pet-1',
      ownerId: 'c1',
      vaccineName: 'Typhus',
      administeredDate: '2025-08-20',
      nextDueDate: '2026-08-20',
      veterinarian: 'Dr. Vet',
      status: 'À planifier',
    },
    {
      id: 'v3',
      animalId: 'pet-1',
      ownerId: 'c1',
      vaccineName: 'Coryza',
      administeredDate: '2025-07-01',
      nextDueDate: '2026-07-01',
      veterinarian: 'Dr. Vet',
      status: 'En retard',
    },
  ];

  assert.equal(pickRelevantVaccination('pet-1', records)?.id, 'v3');
  assert.equal(pickRelevantVaccination('unknown-pet', records), undefined);
});
