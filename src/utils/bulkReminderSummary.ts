import { formatAlgerianPhone } from './phoneUtils.ts';
import { getReminderDueDateKey, reminderMatchesDateFilter } from './reminderGrouping.ts';
import { renderReminderMessage } from '../../shared/utils/smsTemplate.ts';
import type { SmsReminder, SmsTemplate } from '../../shared/types/domain.ts';

export interface BulkReviewItem {
  id: string;
  ownerName: string;
  phone: string;
  carrier: string;
  animalName: string;
  species: string;
  vaccineName: string;
  reminderType: string;
  dueDateKey: string;
  scheduledAt: string;
  preferredLanguage: 'fr' | 'ar';
  message: string;
}

export interface BulkDispatchApiResultItem {
  reminderId: string;
  ownerName: string;
  animalName: string;
  phone: string;
  status: string;
  isSimulated: boolean;
  message?: string;
  reason?: string;
}

export interface BulkDispatchApiResponse {
  total?: number;
  sent?: number;
  simulated?: number;
  realSent?: number;
  skipped?: number;
  skippedNoConsent?: number;
  failed?: number;
  isSimulatedMode?: boolean;
  providerConfigured?: boolean;
  results?: BulkDispatchApiResultItem[];
}

export interface BulkDispatchSummary {
  total: number;
  sent: number;
  simulated: number;
  skipped: number;
  failed: number;
  isSimulatedMode: boolean;
  providerConfigured: boolean;
  completedAt: string;
  results: BulkDispatchApiResultItem[];
}

export function selectBulkTargets(
  reminders: SmsReminder[],
  selectedReminderIds: string[],
  selectedDate: string,
  timeZone = 'Africa/Algiers'
): SmsReminder[] {
  const activeSelectedIds = selectedReminderIds.filter((id) =>
    reminders.some((r) => r.id === id && r.status === 'Scheduled')
  );

  if (activeSelectedIds.length > 0) {
    return reminders.filter(
      (r) => r.status === 'Scheduled' && activeSelectedIds.includes(r.id)
    );
  }

  return reminders.filter(
    (r) =>
      r.status === 'Scheduled' &&
      reminderMatchesDateFilter(r, selectedDate, timeZone)
  );
}

export function buildBulkReviewItems(
  targets: SmsReminder[],
  templates: SmsTemplate[],
  timeZone = 'Africa/Algiers'
): BulkReviewItem[] {
  return targets.map((rem) => {
    const rawPhone = rem.owner_phone || rem.phone_normalized || '';
    const phoneData = formatAlgerianPhone(rawPhone);
    const dueDateKey = getReminderDueDateKey(rem, timeZone);

    return {
      id: rem.id,
      ownerName: rem.owner_name || 'Client',
      phone: rawPhone || phoneData.e164 || '—',
      carrier: phoneData.carrier,
      animalName: rem.animal_name || 'Animal',
      species: rem.species || '',
      vaccineName: rem.vaccine_name || '',
      reminderType: rem.reminder_type,
      dueDateKey,
      scheduledAt: rem.scheduled_at,
      preferredLanguage: rem.preferred_language || 'fr',
      message: renderReminderMessage(rem, templates),
    };
  });
}

export function normalizeBulkDispatchSummary(
  res: BulkDispatchApiResponse,
  requestedTargetsCount: number,
  completedAt = new Date().toISOString()
): BulkDispatchSummary {
  const isSimulatedMode = res.isSimulatedMode !== false;
  const simulated =
    typeof res.simulated === 'number'
      ? res.simulated
      : isSimulatedMode
      ? res.sent ?? 0
      : 0;
  const sent =
    typeof res.realSent === 'number'
      ? res.realSent
      : isSimulatedMode
      ? 0
      : res.sent ?? 0;
  const failed = typeof res.failed === 'number' ? res.failed : 0;
  const rawSkipped =
    typeof res.skipped === 'number'
      ? res.skipped
      : typeof res.skippedNoConsent === 'number'
      ? res.skippedNoConsent
      : Math.max(0, (res.total ?? requestedTargetsCount) - sent - simulated - failed);

  const total =
    typeof res.total === 'number' && res.total > 0
      ? res.total
      : Math.max(requestedTargetsCount, sent + simulated + rawSkipped + failed);

  return {
    total,
    sent,
    simulated,
    skipped: rawSkipped,
    failed,
    isSimulatedMode,
    providerConfigured: Boolean(res.providerConfigured),
    completedAt,
    results: Array.isArray(res.results) ? res.results : [],
  };
}
