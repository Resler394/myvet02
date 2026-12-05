import type { SmsReminder, VaccinationRecord } from '../types';

export interface DueDateReminderGroup {
  dueDateKey: string;
  totalCount: number;
  scheduledCount: number;
  sentCount: number;
  failedCount: number;
  reminders: SmsReminder[];
}

export function getDateKeyInTimeZone(isoOrDate: string, timeZone = 'Africa/Algiers'): string {
  try {
    const dt = new Date(isoOrDate);
    if (Number.isNaN(dt.getTime())) return String(isoOrDate).slice(0, 10);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dt);
  } catch {
    return String(isoOrDate).slice(0, 10);
  }
}

export function getReminderScheduledDateKey(
  reminder: Pick<SmsReminder, 'scheduled_at'>,
  timeZone = 'Africa/Algiers'
): string {
  return getDateKeyInTimeZone(reminder.scheduled_at, timeZone);
}

export function getReminderDueDateKey(
  reminder: Pick<SmsReminder, 'due_date' | 'appointment_date' | 'scheduled_at'>,
  timeZone = 'Africa/Algiers'
): string {
  if (reminder.due_date && String(reminder.due_date).trim()) {
    return String(reminder.due_date).slice(0, 10);
  }
  if (reminder.appointment_date && String(reminder.appointment_date).trim()) {
    return String(reminder.appointment_date).slice(0, 10);
  }
  return getDateKeyInTimeZone(reminder.scheduled_at, timeZone);
}

export function groupRemindersByDueDate(
  reminders: SmsReminder[],
  timeZone = 'Africa/Algiers'
): DueDateReminderGroup[] {
  const map = new Map<string, SmsReminder[]>();
  for (const rem of reminders) {
    if (rem.status === 'Cancelled') continue;
    const dueDateKey = getReminderDueDateKey(rem, timeZone);
    const list = map.get(dueDateKey);
    if (list) list.push(rem);
    else map.set(dueDateKey, [rem]);
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dueDateKey, items]) => ({
      dueDateKey,
      totalCount: items.length,
      scheduledCount: items.filter((r) => r.status === 'Scheduled').length,
      sentCount: items.filter((r) => r.status === 'Sent' || r.status === 'Delivered').length,
      failedCount: items.filter((r) => r.status === 'Failed').length,
      reminders: items,
    }));
}

export function reminderMatchesDateFilter(
  reminder: Pick<SmsReminder, 'due_date' | 'appointment_date' | 'scheduled_at'>,
  selectedDate: string,
  timeZone = 'Africa/Algiers'
): boolean {
  if (!selectedDate) return true;
  return (
    getReminderScheduledDateKey(reminder, timeZone) === selectedDate ||
    getReminderDueDateKey(reminder, timeZone) === selectedDate
  );
}

export function pickRelevantVaccination(
  animalId: string | undefined,
  vaccinations: VaccinationRecord[]
): VaccinationRecord | undefined {
  if (!animalId) return undefined;
  const matches = vaccinations.filter((v) => v.animalId === animalId);
  if (matches.length === 0) return undefined;

  const statusRank = (status: VaccinationRecord['status']): number => {
    if (status === 'En retard') return 0;
    if (status === 'À planifier') return 1;
    return 2;
  };

  return [...matches].sort((a, b) => {
    const rankDiff = statusRank(a.status) - statusRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    return (a.nextDueDate || '').localeCompare(b.nextDueDate || '');
  })[0];
}
