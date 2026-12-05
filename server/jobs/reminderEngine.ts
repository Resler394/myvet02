import { analyzeSMSContent } from '../../shared/utils/smsSegmentation.ts';
import { normalizeAlgerianPhone } from '../../shared/utils/phone.ts';
import type { SmsConfig, SmsLog } from '../../shared/types/domain.ts';
import type { ClaimedReminder, ClinicStore } from '../store/index.ts';
import {
  clampToSendingWindow,
  isWithinSendingWindow,
  renderReminderMessage,
  resolveSmsProvider,
} from '../services/sms/index.ts';
import { generateId } from '../utils/crypto.ts';

const MAX_ATTEMPTS = 3;

export async function scheduleVaccinationReminders(
  store: ClinicStore,
  clinicId: string,
  vaccinationId: string,
  options: { now?: Date } = {}
): Promise<number> {
  const vac = await store.getVaccinationById(clinicId, vaccinationId);
  if (!vac) return 0;

  await store.cancelPendingRemindersForTarget(clinicId, { vaccinationId: vac.id });

  const config = await store.getSmsConfig(clinicId);
  if (!config.enable_vaccination_reminders) return 0;

  const owner = await store.getOwnerById(clinicId, vac.ownerId);
  if (!owner || owner.smsConsent === false) return 0;

  const intervals = config.vaccination_intervals
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 365);

  const uniqueDays = Array.from(new Set(intervals.length > 0 ? intervals : [7, 3, 1]));
  const dueAnchor = new Date(`${vac.nextDueDate}T08:00:00+01:00`);
  if (Number.isNaN(dueAnchor.getTime())) return 0;

  const now = options.now || new Date();
  const nowMs = now.getTime();

  const remindersToInsert = uniqueDays
    .map((daysBefore) => {
      const targetDate = new Date(dueAnchor.getTime() - daysBefore * 86_400_000);
      const clamped = clampToSendingWindow(
        targetDate,
        config.sending_start_hour,
        config.sending_end_hour,
        config.timezone
      );
      if (clamped.getTime() < nowMs) {
        return null;
      }
      return {
        id: generateId('rem'),
        ownerId: vac.ownerId,
        animalId: vac.animalId,
        vaccinationId: vac.id,
        reminderType: `VACCINATION_${daysBefore}D`,
        scheduledAt: clamped.toISOString(),
        idempotencyKey: `vac-${vac.id}-${daysBefore}d-${vac.nextDueDate}`,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (remindersToInsert.length === 0) {
    return 0;
  }

  return store.scheduleReminders(clinicId, remindersToInsert);
}

export async function syncAppointmentReminders(
  store: ClinicStore,
  clinicId: string,
  appointmentId: string
): Promise<number> {
  const apt = await store.getAppointmentById(clinicId, appointmentId);
  await store.cancelPendingRemindersForTarget(clinicId, { appointmentId });

  if (!apt) return 0;
  if (apt.status === 'Annulé' || apt.status === 'Terminé' || apt.status === 'Manqué') {
    return 0;
  }

  const config = await store.getSmsConfig(clinicId);
  if (!config.enable_appointment_reminders) return 0;

  const owner = await store.getOwnerById(clinicId, apt.clientId);
  if (!owner || owner.smsConsent === false) return 0;

  const aptDate = new Date(`${apt.date}T${apt.startTime}:00+01:00`);
  if (Number.isNaN(aptDate.getTime())) return 0;

  const leadHours = Math.max(1, config.appointment_interval_hours || 24);
  const target = new Date(aptDate.getTime() - leadHours * 3600_000);
  const clamped = clampToSendingWindow(
    target,
    config.sending_start_hour,
    config.sending_end_hour,
    config.timezone
  );

  return store.scheduleReminders(clinicId, [
    {
      id: generateId('rem'),
      ownerId: apt.clientId,
      animalId: apt.patientId,
      appointmentId: apt.id,
      reminderType: `APPOINTMENT_${leadHours}H`,
      scheduledAt: clamped.toISOString(),
      idempotencyKey: `apt-${apt.id}-${apt.date}-${apt.startTime}-${leadHours}h`,
    },
  ]);
}

export interface DispatchReminderResult {
  reminderId: string;
  outcome: 'sent' | 'deferred' | 'failed' | 'cancelled';
  status: string;
  isSimulated: boolean;
  message?: string;
  log?: SmsLog;
  reason?: string;
}

export async function dispatchSingleReminder(
  store: ClinicStore,
  job: ClaimedReminder,
  options: {
    now?: Date;
    customMessage?: string;
    retryableOnFailure?: boolean;
    config?: SmsConfig;
  } = {}
): Promise<DispatchReminderResult> {
  const now = options.now || new Date();
  const config = options.config || (await store.getSmsConfig(job.clinic_id));

  if (!job.sms_consent) {
    await store.updateReminderDispatchState(job.clinic_id, job.id, {
      status: 'Cancelled',
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
      lastError: 'Consentement SMS désactivé pour ce propriétaire',
    });
    return {
      reminderId: job.id,
      outcome: 'cancelled',
      status: 'Cancelled',
      isSimulated: false,
      reason: 'Consentement SMS désactivé pour ce propriétaire',
    };
  }

  const phoneInfo = normalizeAlgerianPhone(job.phone_normalized || job.owner_phone || '');
  if (!phoneInfo.isValid) {
    await store.updateReminderDispatchState(job.clinic_id, job.id, {
      status: 'Failed',
      attempts: (job.attempts || 0) + 1,
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
      failureType: 'PERMANENT',
      lastError: phoneInfo.error || 'Numéro invalide',
    });
    return {
      reminderId: job.id,
      outcome: 'failed',
      status: 'Failed',
      isSimulated: false,
      reason: phoneInfo.error || 'Numéro algérien invalide',
    };
  }

  const [templates, clinic] = await Promise.all([
    store.listSmsTemplates(job.clinic_id),
    store.getClinicById(job.clinic_id),
  ]);

  const message =
    options.customMessage && options.customMessage.trim().length >= 3
      ? options.customMessage.trim()
      : renderReminderMessage(job, templates, clinic);

  const seg = analyzeSMSContent(message);
  const provider = resolveSmsProvider(config);
  const attempts = (job.attempts || 0) + 1;

  const dispatch = await provider.sendSms({
    toE164: phoneInfo.e164,
    senderId: 'MyVet',
    message,
    recipientName: job.owner_name || 'Client',
    category: job.reminder_type,
    metadata: {
      reminderId: job.id,
      clinicId: job.clinic_id,
    },
  });

  const log = await store.createSmsLog(job.clinic_id, {
    reminder_id: job.id,
    recipient_name: job.owner_name || 'Client',
    recipient_phone: phoneInfo.e164,
    animal_name: job.animal_name || null,
    category: job.reminder_type,
    message_content: message,
    encoding: seg.encoding,
    segment_count: seg.segmentCount,
    status: dispatch.status,
    is_simulated: dispatch.isSimulated,
    provider_name: dispatch.providerName,
    provider_message_id: dispatch.providerMessageId,
    provider_response: JSON.stringify(dispatch.rawResponse),
  });

  if (dispatch.success) {
    await store.updateReminderDispatchState(job.clinic_id, job.id, {
      status: dispatch.status,
      attempts,
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
      providerId: dispatch.providerName,
      providerMessageId: dispatch.providerMessageId,
      isSimulated: dispatch.isSimulated,
      lastError: null,
      sentAt: now.toISOString(),
      deliveredAt: dispatch.status === 'Delivered' ? now.toISOString() : null,
    });
    return {
      reminderId: job.id,
      outcome: 'sent',
      status: dispatch.status,
      isSimulated: dispatch.isSimulated,
      message,
      log,
    };
  }

  if (options.retryableOnFailure && dispatch.failureType === 'RETRYABLE_TEMPORARY' && attempts < MAX_ATTEMPTS) {
    const backoffMs = attempts * 5 * 60_000;
    await store.updateReminderDispatchState(job.clinic_id, job.id, {
      status: 'Scheduled',
      attempts,
      scheduledAt: new Date(now.getTime() + backoffMs).toISOString(),
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
      failureType: 'RETRYABLE_TEMPORARY',
      isAmbiguous: Boolean(dispatch.isAmbiguous),
      lastError: dispatch.errorMessage || 'Erreur temporaire passerelle',
    });
    return {
      reminderId: job.id,
      outcome: 'deferred',
      status: 'RetryScheduled',
      isSimulated: dispatch.isSimulated,
      message,
      log,
      reason: dispatch.errorMessage,
    };
  }

  await store.updateReminderDispatchState(job.clinic_id, job.id, {
    status: 'Failed',
    attempts,
    lockedAt: null,
    leaseExpiresAt: null,
    workerId: null,
    providerId: dispatch.providerName,
    providerMessageId: dispatch.providerMessageId,
    isSimulated: dispatch.isSimulated,
    failureType: attempts >= MAX_ATTEMPTS ? 'MAX_ATTEMPTS' : dispatch.failureType || 'PERMANENT',
    isAmbiguous: Boolean(dispatch.isAmbiguous),
    lastError: dispatch.errorMessage || 'Échec d’envoi SMS',
  });

  return {
    reminderId: job.id,
    outcome: 'failed',
    status: 'Failed',
    isSimulated: dispatch.isSimulated,
    message,
    log,
    reason: dispatch.errorMessage || 'Échec d’envoi SMS',
  };
}

export interface ProcessRemindersResult {
  workerId: string;
  claimed: number;
  processed: number;
  sent: number;
  deferred: number;
  failed: number;
  cancelled: number;
  details: Array<{ reminderId: string; status: string; reason?: string }>;
}

export async function processDueReminders(
  store: ClinicStore,
  options: { clinicId?: string; limit?: number; now?: Date; bypassWindow?: boolean } = {}
): Promise<ProcessRemindersResult> {
  const now = options.now || new Date();
  const workerId = `worker-${generateId('w')}`;
  const limit = options.limit ?? 50;

  const claimed = await store.claimDueReminders(workerId, limit, now, options.clinicId);
  const result: ProcessRemindersResult = {
    workerId,
    claimed: claimed.length,
    processed: 0,
    sent: 0,
    deferred: 0,
    failed: 0,
    cancelled: 0,
    details: [],
  };

  for (const job of claimed) {
    result.processed++;
    const config = await store.getSmsConfig(job.clinic_id);

    // 1. Respect owner consent before sending window check
    if (!job.sms_consent) {
      const cancelledRes = await dispatchSingleReminder(store, job, { now, config });
      result.cancelled++;
      result.details.push({
        reminderId: job.id,
        status: cancelledRes.status,
        reason: 'No SMS consent',
      });
      continue;
    }

    // 2. Enforce Africa/Algiers legal sending window
    if (
      !options.bypassWindow &&
      !isWithinSendingWindow(now, config.sending_start_hour, config.sending_end_hour, config.timezone)
    ) {
      const nextWindow = clampToSendingWindow(
        now,
        config.sending_start_hour,
        config.sending_end_hour,
        config.timezone
      );
      await store.updateReminderDispatchState(job.clinic_id, job.id, {
        status: 'Scheduled',
        scheduledAt: nextWindow.toISOString(),
        lockedAt: null,
        leaseExpiresAt: null,
        workerId: null,
      });
      result.deferred++;
      result.details.push({
        reminderId: job.id,
        status: 'Deferred',
        reason: `Outside sending window (${config.sending_start_hour}h-${config.sending_end_hour}h ${config.timezone})`,
      });
      continue;
    }

    const dispatched = await dispatchSingleReminder(store, job, {
      now,
      retryableOnFailure: true,
      config,
    });

    if (dispatched.outcome === 'sent') result.sent++;
    else if (dispatched.outcome === 'deferred') result.deferred++;
    else if (dispatched.outcome === 'cancelled') result.cancelled++;
    else result.failed++;

    result.details.push({
      reminderId: job.id,
      status: dispatched.status,
      ...(dispatched.reason ? { reason: dispatched.reason } : {}),
    });
  }

  return result;
}
