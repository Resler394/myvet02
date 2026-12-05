import {
  smsBulkSendSchema,
  smsConfigUpdateSchema,
  smsTemplateSchema,
  smsTestSchema,
  smsWebhookSchema,
} from '../../shared/schemas/index.ts';
import { normalizeAlgerianPhone } from '../../shared/utils/phone.ts';
import { reminderMatchesDateFilter } from '../../shared/utils/reminderDate.ts';
import { analyzeSMSContent } from '../../shared/utils/smsSegmentation.ts';
import { dispatchSingleReminder } from '../jobs/reminderEngine.ts';
import { requireAuth } from '../middleware/auth.ts';
import {
  GenericHttpSmsAdapter,
  renderSmsTemplate,
  resolveSmsProvider,
} from '../services/sms/index.ts';
import { getServerEnv } from '../config/env.ts';
import type { ClinicStore } from '../store/index.ts';
import { generateId } from '../utils/crypto.ts';
import {
  type ApiJsonResponse,
  type HttpRequest,
  jsonError,
  jsonOk,
  parseBody,
} from '../core/http.ts';

const BULK_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export async function handleSmsRoute(
  req: HttpRequest,
  subPath: string,
  store: ClinicStore
): Promise<ApiJsonResponse | null> {
  const cookieHeader = req.headers.cookie as string | undefined;

  if ((subPath === '/sms/reminders' || subPath === '/sms/queue') && req.method === 'GET') {
    const auth = await requireAuth(cookieHeader, store);
    return jsonOk(await store.listSmsReminders(auth.clinicId));
  }

  if ((subPath === '/sms/history' || subPath === '/sms/logs') && req.method === 'GET') {
    const auth = await requireAuth(cookieHeader, store);
    return jsonOk(await store.listSmsLogs(auth.clinicId));
  }

  if (subPath === '/sms/config' && req.method === 'GET') {
    const auth = await requireAuth(cookieHeader, store);
    return jsonOk(await store.getSmsConfig(auth.clinicId));
  }

  if (subPath === '/sms/config' && (req.method === 'PUT' || req.method === 'PATCH')) {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin']);
    const updates = parseBody(smsConfigUpdateSchema, req.body);
    if (
      updates.sending_start_hour !== undefined &&
      updates.sending_end_hour !== undefined &&
      updates.sending_end_hour <= updates.sending_start_hour
    ) {
      return jsonError(400, "L'heure de fin d'envoi doit être postérieure à l'heure de début.");
    }
    const updated = await store.updateSmsConfig(auth.clinicId, updates);
    await store.writeAuditLog(auth.clinicId, {
      userId: auth.userId,
      userName: auth.userName,
      action: 'UPDATE_SMS_CONFIG',
      entityType: 'sms_config',
      entityId: auth.clinicId,
      details: updates,
    });
    return jsonOk(updated);
  }

  if (subPath === '/sms/templates' && req.method === 'GET') {
    const auth = await requireAuth(cookieHeader, store);
    return jsonOk(await store.listSmsTemplates(auth.clinicId));
  }

  if (subPath === '/sms/templates' && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian']);
    const input = parseBody(smsTemplateSchema, req.body);
    return jsonOk(await store.upsertSmsTemplate(auth.clinicId, input), 201);
  }

  const tplIdMatch = /^\/sms\/templates\/([^/]+)$/.exec(subPath);
  if (tplIdMatch && (req.method === 'PATCH' || req.method === 'PUT')) {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian']);
    const input = parseBody(smsTemplateSchema, { ...req.body, id: decodeURIComponent(tplIdMatch[1]) });
    return jsonOk(await store.upsertSmsTemplate(auth.clinicId, input));
  }

  if (subPath === '/sms/test' && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, [
      'super_admin',
      'clinic_admin',
      'veterinarian',
      'receptionist',
    ]);
    const input = parseBody(smsTestSchema, req.body);
    const phoneInfo = normalizeAlgerianPhone(input.phone);
    if (!phoneInfo.isValid) {
      return jsonError(400, phoneInfo.error || 'Numéro algérien invalide');
    }

    const config = await store.getSmsConfig(auth.clinicId);
    const provider = resolveSmsProvider(config);
    const seg = analyzeSMSContent(input.message);

    const dispatch = await provider.sendSms({
      toE164: phoneInfo.e164,
      senderId: 'MyVet',
      message: input.message,
      recipientName: input.recipientName,
      category: input.category,
    });

    const log = await store.createSmsLog(auth.clinicId, {
      reminder_id: null,
      recipient_name: input.recipientName,
      recipient_phone: phoneInfo.e164,
      animal_name: input.animalName,
      category: input.category,
      message_content: input.message,
      encoding: seg.encoding,
      segment_count: seg.segmentCount,
      status: dispatch.status,
      is_simulated: dispatch.isSimulated,
      provider_name: dispatch.providerName,
      provider_message_id: dispatch.providerMessageId,
      provider_response: JSON.stringify(dispatch.rawResponse),
    });

    return jsonOk({
      success: dispatch.success,
      isSimulated: dispatch.isSimulated,
      status: dispatch.status,
      providerMessageId: dispatch.providerMessageId,
      phone: phoneInfo,
      segmentation: seg,
      log,
    });
  }

  const retryMatch = /^\/sms\/retry\/([^/]+)$/.exec(subPath);
  if (retryMatch && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian']);
    const id = decodeURIComponent(retryMatch[1]);
    const rem = await store.getSmsReminderById(auth.clinicId, id);
    if (!rem) return jsonError(404, 'Rappel SMS introuvable');
    if (rem.status !== 'Failed' && rem.status !== 'Scheduled' && rem.status !== 'Unknown') {
      return jsonError(400, `Impossible de relancer un rappel au statut "${rem.status}".`);
    }
    await store.updateReminderDispatchState(auth.clinicId, id, {
      status: 'Scheduled',
      scheduledAt: new Date().toISOString(),
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
      lastError: null,
    });
    return jsonOk({ retried: true, reminderId: id });
  }

  const sendNowMatch = /^\/sms\/send-now\/([^/]+)$/.exec(subPath);
  if (sendNowMatch && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian', 'receptionist']);
    const id = decodeURIComponent(sendNowMatch[1]);
    const workerId = `manual-${generateId('w')}`;

    const claimed = await store.claimReminderById(auth.clinicId, id, workerId, ['Scheduled']);
    if (!claimed) {
      const current = await store.getSmsReminderById(auth.clinicId, id);
      if (!current) return jsonError(404, 'Rappel SMS introuvable');
      return jsonError(
        409,
        current.status === 'Processing'
          ? 'Ce rappel est déjà en cours d’envoi par une autre requête ou par le planificateur.'
          : `Ce rappel ne peut pas être envoyé car son statut actuel est "${current.status}".`
      );
    }

    if (!claimed.sms_consent) {
      await store.updateReminderDispatchState(auth.clinicId, claimed.id, {
        status: 'Scheduled',
        lockedAt: null,
        leaseExpiresAt: null,
        workerId: null,
      });
      return jsonError(400, 'Consentement SMS désactivé pour ce propriétaire');
    }

    const phoneInfo = normalizeAlgerianPhone(claimed.owner_phone || claimed.phone_normalized || '');
    if (!phoneInfo.isValid) {
      await store.updateReminderDispatchState(auth.clinicId, claimed.id, {
        status: 'Scheduled',
        lockedAt: null,
        leaseExpiresAt: null,
        workerId: null,
      });
      return jsonError(400, phoneInfo.error || 'Numéro algérien invalide pour ce rappel');
    }

    const config = await store.getSmsConfig(auth.clinicId);
    const customMsg =
      typeof req.body?.message === 'string' && req.body.message.trim().length >= 3
        ? req.body.message.trim()
        : undefined;

    try {
      const dispatched = await dispatchSingleReminder(store, claimed, {
        now: new Date(),
        customMessage: customMsg,
        retryableOnFailure: false,
        config,
      });

      return jsonOk({
        success: dispatched.outcome === 'sent',
        isSimulated: dispatched.isSimulated,
        status: dispatched.status,
        providerConfigured: config.api_key_configured,
        message: dispatched.message,
        error: dispatched.reason || null,
        log: dispatched.log,
      });
    } catch (err: any) {
      await store.updateReminderDispatchState(auth.clinicId, claimed.id, {
        status: 'Failed',
        attempts: (claimed.attempts || 0) + 1,
        lockedAt: null,
        leaseExpiresAt: null,
        workerId: null,
        failureType: 'UNEXPECTED_ERROR',
        lastError: err?.message || 'Erreur inattendue lors de l’envoi SMS',
      });
      throw err;
    }
  }

  if (subPath === '/sms/send-bulk' && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian', 'receptionist']);
    const input = parseBody(smsBulkSendSchema, req.body);

    const headerIdem = String(
      req.headers['idempotency-key'] || req.headers['x-idempotency-key'] || ''
    ).trim();
    const idempotencyKey = input.idempotencyKey?.trim() || headerIdem || undefined;

    if (idempotencyKey) {
      const idem = await store.acquireBulkIdempotency(
        auth.clinicId,
        idempotencyKey,
        BULK_IDEMPOTENCY_TTL_MS
      );
      if (idem.status === 'replay') {
        return jsonOk({
          ...idem.response,
          deduplicated: true,
          idempotencyKey,
        });
      }
      if (idem.status === 'in_progress') {
        return jsonError(
          409,
          'Cet envoi groupé est déjà en cours de traitement pour cette clé d’idempotence.',
          { idempotencyKey }
        );
      }
    }

    try {
      const config = await store.getSmsConfig(auth.clinicId);
      const timeZone = config.timezone || 'Africa/Algiers';
      const allReminders = await store.listSmsReminders(auth.clinicId);
      const reminderById = new Map(allReminders.map((r) => [r.id, r]));

      const requestedIds =
        input.reminderIds && input.reminderIds.length > 0
          ? Array.from(new Set(input.reminderIds))
          : null;

      const candidateIds = requestedIds
        ? requestedIds.filter((id) => {
            const r = reminderById.get(id);
            if (!r || r.status !== 'Scheduled') return false;
            if (input.date && !reminderMatchesDateFilter(r, input.date, timeZone)) return false;
            return true;
          })
        : allReminders
            .filter((r) => {
              if (r.status !== 'Scheduled') return false;
              if (input.date && !reminderMatchesDateFilter(r, input.date, timeZone)) return false;
              return true;
            })
            .map((r) => r.id);

      const workerId = `bulk-${generateId('w')}`;
      const claimedReminders = await store.claimRemindersByIds(
        auth.clinicId,
        candidateIds,
        workerId,
        ['Scheduled']
      );
      const claimedIdSet = new Set(claimedReminders.map((r) => r.id));

      let sent = 0;
      let simulated = 0;
      let realSent = 0;
      let skippedNoConsent = 0;
      let skippedNotClaimed = 0;
      let failed = 0;
      const results: Array<{
        reminderId: string;
        ownerName: string;
        animalName: string;
        phone: string;
        status: string;
        isSimulated: boolean;
        message?: string;
        reason?: string;
      }> = [];

      for (const claimed of claimedReminders) {
        try {
          const dispatched = await dispatchSingleReminder(store, claimed, {
            now: new Date(),
            retryableOnFailure: false,
            config,
          });

          if (dispatched.outcome === 'sent') {
            sent += 1;
            if (dispatched.isSimulated) simulated += 1;
            else realSent += 1;
          } else if (dispatched.outcome === 'cancelled') {
            skippedNoConsent += 1;
          } else {
            failed += 1;
          }

          results.push({
            reminderId: claimed.id,
            ownerName: claimed.owner_name || 'Client',
            animalName: claimed.animal_name || 'Animal',
            phone: claimed.phone_normalized || claimed.owner_phone || '',
            status: dispatched.status,
            isSimulated: dispatched.isSimulated,
            message: dispatched.message,
            ...(dispatched.reason ? { reason: dispatched.reason } : {}),
          });
        } catch (itemErr: any) {
          await store.updateReminderDispatchState(auth.clinicId, claimed.id, {
            status: 'Failed',
            attempts: (claimed.attempts || 0) + 1,
            lockedAt: null,
            leaseExpiresAt: null,
            workerId: null,
            failureType: 'UNEXPECTED_ERROR',
            lastError: itemErr?.message || 'Erreur inattendue lors de l’envoi groupé',
          });
          failed += 1;
          results.push({
            reminderId: claimed.id,
            ownerName: claimed.owner_name || 'Client',
            animalName: claimed.animal_name || 'Animal',
            phone: claimed.phone_normalized || claimed.owner_phone || '',
            status: 'Failed',
            isSimulated: false,
            reason: itemErr?.message || 'Erreur inattendue lors de l’envoi groupé',
          });
        }
      }

      const unclaimableIds = requestedIds
        ? requestedIds.filter((id) => !claimedIdSet.has(id))
        : candidateIds.filter((id) => !claimedIdSet.has(id));

      for (const skippedId of unclaimableIds) {
        const latest = await store.getSmsReminderById(auth.clinicId, skippedId);
        skippedNotClaimed += 1;
        results.push({
          reminderId: skippedId,
          ownerName: latest?.owner_name || 'Client',
          animalName: latest?.animal_name || 'Animal',
          phone: latest?.phone_normalized || latest?.owner_phone || '',
          status: 'Skipped',
          isSimulated: false,
          reason: !latest
            ? 'Rappel introuvable dans ce cabinet'
            : latest.status === 'Scheduled' && input.date && !reminderMatchesDateFilter(latest, input.date, timeZone)
            ? `Rappel non éligible pour la date ${input.date}`
            : `Déjà traité ou en cours d’envoi (statut : ${latest.status})`,
        });
      }

      const skipped = skippedNoConsent + skippedNotClaimed;
      const total = claimedReminders.length + unclaimableIds.length;

      await store.writeAuditLog(auth.clinicId, {
        userId: auth.userId,
        userName: auth.userName,
        action: 'BULK_SEND_SMS_REMINDERS',
        entityType: 'sms_reminder',
        details: {
          date: input.date || null,
          idempotencyKey: idempotencyKey || null,
          total,
          sent,
          simulated,
          realSent,
          skipped,
          skippedNoConsent,
          skippedNotClaimed,
          failed,
        },
      });

      const responsePayload = {
        date: input.date || null,
        total,
        sent,
        simulated,
        realSent,
        skipped,
        skippedNoConsent,
        skippedNotClaimed,
        failed,
        isSimulatedMode: config.provider_mode !== 'PRODUCTION',
        providerConfigured: config.api_key_configured,
        ...(idempotencyKey ? { idempotencyKey, deduplicated: false } : {}),
        results,
      };

      if (idempotencyKey) {
        await store.completeBulkIdempotency(
          auth.clinicId,
          idempotencyKey,
          responsePayload,
          BULK_IDEMPOTENCY_TTL_MS
        );
      }

      return jsonOk(responsePayload);
    } catch (err) {
      if (idempotencyKey) {
        await store.releaseBulkIdempotency(auth.clinicId, idempotencyKey).catch(() => {});
      }
      throw err;
    }
  }

  const cancelMatch = /^\/sms\/cancel\/([^/]+)$/.exec(subPath);
  if (cancelMatch && req.method === 'POST') {
    const auth = await requireAuth(cookieHeader, store, ['super_admin', 'clinic_admin', 'veterinarian']);
    const id = decodeURIComponent(cancelMatch[1]);
    const rem = await store.getSmsReminderById(auth.clinicId, id);
    if (!rem) return jsonError(404, 'Rappel SMS introuvable');
    await store.updateReminderDispatchState(auth.clinicId, id, {
      status: 'Cancelled',
      lockedAt: null,
      leaseExpiresAt: null,
      workerId: null,
    });
    return jsonOk({ cancelled: true, reminderId: id });
  }

  if (subPath === '/sms/webhook' && req.method === 'POST') {
    const env = getServerEnv();
    if (!env.smsWebhookSecret) {
      return jsonError(
        env.isProduction ? 503 : 401,
        'Webhook SMS rejeté : SMS_WEBHOOK_SECRET est requis pour vérifier la signature.'
      );
    }

    const sig = String(req.headers['x-sms-signature'] || req.headers['x-webhook-signature'] || '').trim();
    const adapter = new GenericHttpSmsAdapter({
      apiUrl: env.smsApiUrl || '',
      apiKey: env.smsApiKey || '',
      senderId: env.smsSenderId,
      webhookSecret: env.smsWebhookSecret,
    });
    const raw = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!sig || !adapter.verifyWebhookSignature(raw, sig)) {
      return jsonError(401, 'Signature webhook SMS invalide');
    }

    const evt = parseBody(smsWebhookSchema, req.body);
    const updated = await store.updateSmsStatusByProviderMessageId(
      evt.providerMessageId,
      evt.status,
      evt.errorDetail,
      evt.rawPayload
    );
    return jsonOk({ acknowledged: true, updated });
  }

  if (subPath === '/sms/calculate-segments' && req.method === 'POST') {
    await requireAuth(cookieHeader, store);
    const text = String(req.body?.message || req.body?.text || '');
    return jsonOk(analyzeSMSContent(text));
  }

  if (subPath === '/sms/preview' && req.method === 'POST') {
    await requireAuth(cookieHeader, store);
    const template = String(req.body?.template || '');
    const variables = (req.body?.variables || {}) as Record<string, string>;
    const rendered = renderSmsTemplate(template, variables);
    return jsonOk({
      rendered,
      segmentation: analyzeSMSContent(rendered),
    });
  }

  return null;
}
