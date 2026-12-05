import type { SmsReminder } from '../types/domain.ts';

export function getDateKeyInTimeZone(isoOrDate: string, timeZone = 'Africa/Algiers'): string {
  const trimmed = String(isoOrDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const dt = new Date(trimmed);
    if (Number.isNaN(dt.getTime())) return trimmed.slice(0, 10);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dt);
  } catch {
    return trimmed.slice(0, 10);
  }
}

export function getReminderScheduledDateKey(
  reminder: Pick<SmsReminder, 'scheduled_at'>,
  timeZone = 'Africa/Algiers'
): string {
  return getDateKeyInTimeZone(reminder.scheduled_at, timeZone);
}

/**
 * Resolves the canonical reminder date using UI precedence:
 *   due_date -> appointment_date -> scheduled_at (in clinic timezone).
 */
export function getReminderDueDateKey(
  reminder: Pick<SmsReminder, 'due_date' | 'appointment_date' | 'scheduled_at'>,
  timeZone = 'Africa/Algiers'
): string {
  if (reminder.due_date && String(reminder.due_date).trim()) {
    return getDateKeyInTimeZone(String(reminder.due_date), timeZone);
  }
  if (reminder.appointment_date && String(reminder.appointment_date).trim()) {
    return getDateKeyInTimeZone(String(reminder.appointment_date), timeZone);
  }
  return getDateKeyInTimeZone(reminder.scheduled_at, timeZone);
}

/**
 * Matches a reminder against a YYYY-MM-DD filter consistently with the UI:
 * checks either the scheduled send date OR the canonical due date (due_date -> appointment_date -> scheduled_at).
 */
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
