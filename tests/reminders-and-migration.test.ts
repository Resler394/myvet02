import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import { dispatchApiRequest } from '../server/core/router.ts';
import type { HttpRequest } from '../server/core/http.ts';
import { processDueReminders } from '../server/jobs/reminderEngine.ts';
import { MemoryClinicStore } from '../server/store/memoryStore.ts';

function req(method: string, path: string, body?: any, headers: Record<string, string> = {}): HttpRequest {
  return {
    method,
    url: path,
    path,
    query: {},
    headers,
    body: body ?? {},
    ip: '127.0.0.1',
  };
}

describe('SMS Reminder Engine, Queue Controls & Non-Destructive LocalStorage Migration', () => {
  const originalEnv = { ...process.env };
  let store: MemoryClinicStore;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-01T09:00:00+01:00'));
    process.env.NODE_ENV = 'test';
    delete process.env.AUTO_DEV_LOGIN;
    delete process.env.SMS_WEBHOOK_SECRET;
    process.env.SESSION_SECRET = 'test-secret-key-at-least-32-chars-long';
    store = new MemoryClinicStore();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...originalEnv };
  });

  it('schedules J-7/3/1 reminders on vaccination creation and prevents duplicate dispatch on rerun', async () => {
    const vacRes = await dispatchApiRequest(
      req('POST', '/api/vaccinations', {
        animalId: 'rocky',
        vaccineName: 'CHPPi-L',
        administeredDate: '2026-08-01',
        nextDueDate: '2026-08-15',
        veterinarian: 'Dr. Martin',
      }),
      store
    );
    expect(vacRes.status).toBe(201);
    expect(vacRes.body.scheduledReminders).toBe(3);

    const queueRes = await dispatchApiRequest(req('GET', '/api/sms/reminders'), store);
    const rockyReminders = queueRes.body.filter((r: any) => r.vaccination_id === vacRes.body.id);
    expect(rockyReminders.length).toBe(3);

    // Run reminder processor after all 3 dates (within sending window 10:00 Algiers time = 09:00 UTC)
    const daytimeNow = new Date('2026-08-15T10:00:00+01:00');
    const firstRun = await processDueReminders(store, {
      clinicId: 'clinic-myvet-ouled-fayet',
      now: daytimeNow,
    });
    expect(firstRun.sent).toBeGreaterThanOrEqual(3);

    // Second run must NOT resend already sent reminders
    const secondRun = await processDueReminders(store, {
      clinicId: 'clinic-myvet-ouled-fayet',
      now: daytimeNow,
    });
    expect(secondRun.sent).toBe(0);
  });

  it('defers due reminders outside legal sending window (08h-20h Africa/Algiers) unless bypassWindow is set', async () => {
    // Schedule an immediate appointment reminder
    const aptRes = await dispatchApiRequest(
      req('POST', '/api/appointments', {
        patientId: 'felix',
        date: '2026-08-16',
        startTime: '11:00',
        endTime: '11:30',
        type: 'Consultation',
        reason: 'Contrôle',
        veterinarian: 'Dr. Martin',
      }),
      store
    );
    expect(aptRes.status).toBe(201);

    // Process at 02:30 AM Algiers time (outside 08:00-20:00 window)
    const nightTime = new Date('2026-08-15T23:30:00+01:00');
    const deferredRun = await processDueReminders(store, {
      clinicId: 'clinic-myvet-ouled-fayet',
      now: nightTime,
      bypassWindow: false,
    });
    expect(deferredRun.deferred).toBeGreaterThanOrEqual(1);
    expect(deferredRun.sent).toBe(0);
  });

  it('supports manual send-now, cancel, signed/unsigned webhook, and simulated test SMS endpoint', async () => {
    const vacRes = await dispatchApiRequest(
      req('POST', '/api/vaccinations', {
        animalId: 'maya',
        vaccineName: 'Antirabique',
        administeredDate: '2026-08-01',
        nextDueDate: '2026-09-20',
      }),
      store
    );
    expect(vacRes.status).toBe(201);

    const queue = await dispatchApiRequest(req('GET', '/api/sms/reminders'), store);
    const createdRems = queue.body.filter((r: any) => r.vaccination_id === vacRes.body.id);
    expect(createdRems.length).toBe(3);

    // Send first reminder immediately
    const sendNowRes = await dispatchApiRequest(
      req('POST', `/api/sms/send-now/${createdRems[0].id}`),
      store
    );
    expect(sendNowRes.status).toBe(200);
    expect(sendNowRes.body.success).toBe(true);
    expect(sendNowRes.body.isSimulated).toBe(true);
    expect(sendNowRes.body.status).toBe('Sent');

    // Simulate signed delivery webhook callback updating Sent -> Delivered
    process.env.SMS_WEBHOOK_SECRET = 'test-webhook-secret';
    const webhookBody = {
      providerMessageId: sendNowRes.body.log.provider_message_id,
      status: 'Delivered',
    };
    const sig = crypto
      .createHmac('sha256', process.env.SMS_WEBHOOK_SECRET)
      .update(JSON.stringify(webhookBody))
      .digest('hex');

    const unsignedRes = await dispatchApiRequest(
      req('POST', '/api/sms/webhook', webhookBody),
      store
    );
    expect(unsignedRes.status).toBe(401);

    const webhookRes = await dispatchApiRequest(
      req('POST', '/api/sms/webhook', webhookBody, { 'x-sms-signature': sig }),
      store
    );
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.body.updated).toBe(true);

    // Cancel second reminder
    const cancelRes = await dispatchApiRequest(
      req('POST', `/api/sms/cancel/${createdRems[1].id}`),
      store
    );
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.cancelled).toBe(true);

    // Verify Test SMS endpoint normalizes Algerian phone and logs simulation
    const testSms = await dispatchApiRequest(
      req('POST', '/api/sms/test', {
        phone: '0555 99 88 77',
        recipientName: 'Client Test',
        message: 'Cabinet My Vet: Test SMS DZD',
      }),
      store
    );
    expect(testSms.status).toBe(200);
    expect(testSms.body.phone.e164).toBe('+213555998877');
    expect(testSms.body.isSimulated).toBe(true);
  });

  it('previews localStorage migration with dryRun and stays idempotent on repeated real imports', async () => {
    const legacyPayload = {
      dryRun: true,
      clients: [
        { id: 'leg-c1', name: 'Nabil Bencherif', phone: '0550 77 66 55', email: 'nabil@dz.com', address: 'Alger' },
      ],
      patients: [
        { id: 'leg-p1', name: 'Rex', species: 'Chien', breed: 'Malinois', gender: 'Mâle', ownerId: 'leg-c1' },
      ],
      invoices: [
        { id: 'leg-i1', number: 'FAC-LEG-01', clientName: 'Nabil Bencherif', patientName: 'Rex', date: '2026-08-01', amount: 4000, status: 'Payée', paymentMethod: 'Espèces' },
      ],
    };

    const dryRunRes = await dispatchApiRequest(req('POST', '/api/system/migrate', legacyPayload), store);
    expect(dryRunRes.status).toBe(200);
    expect(dryRunRes.body.dryRun).toBe(true);
    expect(dryRunRes.body.summary.importedOwners).toBe(1);
    expect(dryRunRes.body.summary.importedInvoices).toBe(1);

    // Dry run must NOT have written the client
    const ownersBefore = await dispatchApiRequest(req('GET', '/api/owners'), store);
    expect(ownersBefore.body.some((o: any) => o.name === 'Nabil Bencherif')).toBe(false);

    // Real import
    const importRes = await dispatchApiRequest(
      req('POST', '/api/system/migrate', { ...legacyPayload, dryRun: false }),
      store
    );
    expect(importRes.status).toBe(200);
    expect(importRes.body.alreadyImported).toBe(false);
    expect(importRes.body.summary.importedOwners).toBe(1);
    expect(importRes.body.summary.importedAnimals).toBe(1);
    expect(importRes.body.summary.importedInvoices).toBe(1);

    const ownersAfter = await dispatchApiRequest(req('GET', '/api/owners'), store);
    expect(ownersAfter.body.some((o: any) => o.name === 'Nabil Bencherif')).toBe(true);

    // Second identical import is safely deduplicated
    const replayRes = await dispatchApiRequest(
      req('POST', '/api/system/migrate', { ...legacyPayload, dryRun: false }),
      store
    );
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.alreadyImported).toBe(true);
  });

  it('links multiple animals to the same owner with birthDate, vaccineName, vaccinationDate, and 3 scheduled reminders', async () => {
    const ownerRes = await dispatchApiRequest(
      req('POST', '/api/owners', {
        name: 'Amel Brahimi',
        phone: '0661 45 78 90',
        smsConsent: true,
      }),
      store
    );
    expect(ownerRes.status).toBe(201);
    const ownerId = ownerRes.body.id;

    // First animal with vaccination date & vaccine type
    const firstAnimal = await dispatchApiRequest(
      req('POST', '/api/animals', {
        name: 'Milo',
        species: 'Chat',
        breed: 'Européen',
        gender: 'Mâle',
        birthDate: '2024-03-14',
        ownerId,
        vaccineName: 'Typhus-Coryza',
        vaccinationDate: '2026-09-25',
      }),
      store
    );
    expect(firstAnimal.status).toBe(201);
    expect(firstAnimal.body.ownerId).toBe(ownerId);
    expect(firstAnimal.body.birthDate).toBe('2024-03-14');
    expect(firstAnimal.body.nextVisit).toBe('2026-09-25 (Typhus-Coryza)');
    expect(firstAnimal.body.scheduledReminders).toBe(3);

    // Second animal linked to the same owner (using assistant role)
    process.env.NODE_ENV = 'production';
    const passwordHash = (store as any).users[0].passwordHash;
    (store as any).users.push({
      id: 'user-asv-2',
      email: 'asv2@myvet.dz',
      username: 'asv2',
      fullName: 'Lina ASV',
      avatarInitials: 'LA',
      passwordHash,
      isActive: true,
    });
    (store as any).memberships.push({
      userId: 'user-asv-2',
      clinicId: 'clinic-myvet-ouled-fayet',
      clinicName: 'My Vet — Cabinet Vétérinaire',
      clinicSlug: 'myvet-ouled-fayet',
      role: 'assistant',
      title: 'ASV',
      isDefault: true,
    });
    const loginRes = await dispatchApiRequest(
      req('POST', '/api/auth/login', {
        identifier: 'asv2@myvet.dz',
        password: 'MyVet2026!',
      }),
      store
    );
    const asvCookie = (loginRes.cookies || []).map((c) => c.split(';')[0]).join('; ');

    const secondAnimal = await dispatchApiRequest(
      req(
        'POST',
        '/api/animals',
        {
          name: 'Rexy',
          species: 'Chien',
          breed: 'Berger',
          gender: 'Femelle',
          birthDate: '2023-11-02',
          ownerId,
          vaccineName: 'CHPPi-L',
          vaccinationDate: '2026-09-25',
        },
        { cookie: asvCookie }
      ),
      store
    );
    expect(secondAnimal.status).toBe(201);
    expect(secondAnimal.body.ownerId).toBe(ownerId);
    expect(secondAnimal.body.scheduledReminders).toBe(3);

    // Both animals appear linked to Amel Brahimi and have vaccination records + reminders
    const animalsRes = await dispatchApiRequest(
      req('GET', '/api/animals', undefined, { cookie: asvCookie }),
      store
    );
    expect(animalsRes.status).toBe(200);
    const linked = animalsRes.body.filter((a: any) => a.ownerId === ownerId);
    expect(linked.map((a: any) => a.name).sort()).toEqual(['Milo', 'Rexy']);

    const vacsRes = await dispatchApiRequest(
      req('GET', '/api/vaccinations', undefined, { cookie: asvCookie }),
      store
    );
    expect(vacsRes.status).toBe(200);
    const miloVac = vacsRes.body.find((v: any) => v.animalId === firstAnimal.body.id);
    expect(miloVac).toBeTruthy();
    expect(miloVac.vaccineName).toBe('Typhus-Coryza');
    expect(miloVac.nextDueDate).toBe('2026-09-25');
  });

  it('send-now uses clinic SMS template with owner, animal, vaccine, and due date', async () => {
    const ownerRes = await dispatchApiRequest(
      req('POST', '/api/owners', {
        name: 'Yacine Haddad',
        phone: '0551 22 33 44',
        smsConsent: true,
      }),
      store
    );
    const animalRes = await dispatchApiRequest(
      req('POST', '/api/animals', {
        name: 'Biscuit',
        species: 'Chat',
        birthDate: '2025-02-10',
        ownerId: ownerRes.body.id,
        vaccineName: 'Leucose',
        vaccinationDate: '2026-10-10',
      }),
      store
    );
    expect(animalRes.status).toBe(201);

    const queue = await dispatchApiRequest(req('GET', '/api/sms/reminders'), store);
    const rem = queue.body.find((r: any) => r.animal_id === animalRes.body.id);
    expect(rem).toBeTruthy();
    expect(rem.vaccine_name).toBe('Leucose');
    expect(rem.due_date).toBe('2026-10-10');

    const sendRes = await dispatchApiRequest(req('POST', `/api/sms/send-now/${rem.id}`), store);
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.success).toBe(true);
    expect(sendRes.body.isSimulated).toBe(true);
    expect(sendRes.body.message).toContain('Yacine Haddad');
    expect(sendRes.body.message).toContain('Biscuit');
    expect(sendRes.body.message).toContain('Leucose');
    expect(sendRes.body.message).toContain('2026-10-10');
  });

  it('send-bulk sends all Scheduled reminders for selected date individually and reports simulated vs unconfigured production honestly', async () => {
    const owner1 = await dispatchApiRequest(
      req('POST', '/api/owners', { name: 'Rania Ziani', phone: '0552 11 22 33', smsConsent: true }),
      store
    );
    const owner2 = await dispatchApiRequest(
      req('POST', '/api/owners', { name: 'Sofiane Taleb', phone: '0770 44 55 66', smsConsent: true }),
      store
    );
    const ownerNoConsent = await dispatchApiRequest(
      req('POST', '/api/owners', { name: 'Sans Accord', phone: '0662 77 88 99', smsConsent: false }),
      store
    );

    const a1 = await dispatchApiRequest(
      req('POST', '/api/animals', {
        name: 'Kiki',
        species: 'Chat',
        birthDate: '2024-01-01',
        ownerId: owner1.body.id,
        vaccineName: 'Typhus',
        vaccinationDate: '2026-11-10', // schedules 2026-11-03, 2026-11-07, 2026-11-09
      }),
      store
    );
    const a2 = await dispatchApiRequest(
      req('POST', '/api/animals', {
        name: 'Rocky Jr',
        species: 'Chien',
        birthDate: '2023-06-01',
        ownerId: owner2.body.id,
        vaccineName: 'Antirabique',
        vaccinationDate: '2026-11-10', // also schedules 2026-11-09 (J-1)
      }),
      store
    );
    const a3 = await dispatchApiRequest(
      req('POST', '/api/animals', {
        name: 'Mimi',
        species: 'Chat',
        birthDate: '2024-05-05',
        ownerId: ownerNoConsent.body.id,
        vaccineName: 'Coryza',
        vaccinationDate: '2026-11-10',
      }),
      store
    );
    expect(a1.body.scheduledReminders).toBe(3);
    expect(a2.body.scheduledReminders).toBe(3);
    expect(a3.body.scheduledReminders).toBe(0);

    // Send all reminders due on 2026-11-09 (1 for Kiki, 1 for Rocky Jr)
    const bulkRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { date: '2026-11-09' }),
      store
    );
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.date).toBe('2026-11-09');
    expect(bulkRes.body.total).toBe(2);
    expect(bulkRes.body.sent).toBe(2);
    expect(bulkRes.body.simulated).toBe(2);
    expect(bulkRes.body.realSent).toBe(0);
    expect(bulkRes.body.isSimulatedMode).toBe(true);

    const kikiResult = bulkRes.body.results.find((r: any) => r.animalName === 'Kiki');
    const rockyResult = bulkRes.body.results.find((r: any) => r.animalName === 'Rocky Jr');
    expect(kikiResult.ownerName).toBe('Rania Ziani');
    expect(kikiResult.phone).toBe('+213552112233');
    expect(kikiResult.message).toContain('Typhus');
    expect(rockyResult.ownerName).toBe('Sofiane Taleb');
    expect(rockyResult.phone).toBe('+213770445566');
    expect(rockyResult.message).toContain('Antirabique');

    // Reminders for other dates (e.g. 2026-11-07) remain Scheduled
    const queueAfter = await dispatchApiRequest(req('GET', '/api/sms/reminders'), store);
    const remainingNov7 = queueAfter.body.filter(
      (r: any) =>
        (r.animal_id === a1.body.id || r.animal_id === a2.body.id) &&
        r.status === 'Scheduled' &&
        String(r.scheduled_at).startsWith('2026-11-07')
    );
    expect(remainingNov7.length).toBe(2);

    // Now test PRODUCTION mode without SMS_API_URL / SMS_API_KEY configured -> must NOT claim real SMS
    delete process.env.SMS_API_URL;
    delete process.env.SMS_API_KEY;
    await dispatchApiRequest(
      req('PUT', '/api/sms/config', { provider_mode: 'PRODUCTION' }),
      store
    );

    const prodBulkRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { date: '2026-11-07' }),
      store
    );
    expect(prodBulkRes.status).toBe(200);
    expect(prodBulkRes.body.isSimulatedMode).toBe(false);
    expect(prodBulkRes.body.providerConfigured).toBe(false);
    expect(prodBulkRes.body.sent).toBe(0);
    expect(prodBulkRes.body.realSent).toBe(0);
    expect(prodBulkRes.body.failed).toBe(2);
  });

  it('rejects /api/sms/webhook when SMS_WEBHOOK_SECRET is missing in both test and production', async () => {
    delete process.env.SMS_WEBHOOK_SECRET;
    const payload = {
      providerMessageId: 'SIM-INIT-001',
      status: 'Delivered',
    };

    // Non-production without secret -> 401
    process.env.NODE_ENV = 'test';
    const testMissingSecret = await dispatchApiRequest(
      req('POST', '/api/sms/webhook', payload, { 'x-sms-signature': 'forged' }),
      store
    );
    expect(testMissingSecret.status).toBe(401);

    // Production without secret -> 503 and status untouched
    process.env.NODE_ENV = 'production';
    const prodMissingSecret = await dispatchApiRequest(
      req('POST', '/api/sms/webhook', payload, { 'x-sms-signature': 'forged' }),
      store
    );
    expect(prodMissingSecret.status).toBe(503);

    const rem = await store.getSmsReminderById('clinic-myvet-ouled-fayet', 'rem-vac-1-7d');
    expect(rem?.status).toBe('Sent');
  });

  it('prevents duplicate dispatches across two concurrent send-now requests', async () => {
    const reminderId = 'rem-vac-1-3d'; // seeded Scheduled reminder for Fatima / Nina
    const logsBefore = (await store.listSmsLogs('clinic-myvet-ouled-fayet')).filter(
      (l) => l.reminder_id === reminderId
    ).length;
    expect(logsBefore).toBe(0);

    const [r1, r2] = await Promise.all([
      dispatchApiRequest(req('POST', `/api/sms/send-now/${reminderId}`), store),
      dispatchApiRequest(req('POST', `/api/sms/send-now/${reminderId}`), store),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);

    const logsAfter = (await store.listSmsLogs('clinic-myvet-ouled-fayet')).filter(
      (l) => l.reminder_id === reminderId
    );
    expect(logsAfter.length).toBe(1);
  });

  it('prevents duplicate dispatches across two concurrent send-bulk requests', async () => {
    const [b1, b2] = await Promise.all([
      dispatchApiRequest(
        req('POST', '/api/sms/send-bulk', { reminderIds: ['rem-vac-1-3d', 'rem-vac-1-1d'] }),
        store
      ),
      dispatchApiRequest(
        req('POST', '/api/sms/send-bulk', { reminderIds: ['rem-vac-1-3d', 'rem-vac-1-1d'] }),
        store
      ),
    ]);

    expect(b1.status).toBe(200);
    expect(b2.status).toBe(200);
    expect(b1.body.sent + b2.body.sent).toBe(2);
    expect(b1.body.skipped + b2.body.skipped).toBe(2);

    const logsForBoth = (await store.listSmsLogs('clinic-myvet-ouled-fayet')).filter(
      (l) => l.reminder_id === 'rem-vac-1-3d' || l.reminder_id === 'rem-vac-1-1d'
    );
    expect(logsForBoth.length).toBe(2);
  });

  it('prevents manual send-now from racing with cron claiming in both directions', async () => {
    // Inject a due reminder at 08:30 while clock is 09:00
    (store as any).smsReminders.push({
      id: 'rem-race-cron-1',
      clinic_id: 'clinic-myvet-ouled-fayet',
      owner_id: 'c1',
      animal_id: 'nina',
      vaccination_id: 'vac-1',
      reminder_type: 'VACCINATION_1D',
      scheduled_at: '2026-08-01T08:30:00+01:00',
      status: 'Scheduled',
      idempotency_key: 'race-cron-1',
      attempts: 0,
      is_simulated: true,
    });

    // Race concurrently: manual send-now vs processDueReminders
    const [manualRes, cronRes] = await Promise.all([
      dispatchApiRequest(req('POST', '/api/sms/send-now/rem-race-cron-1'), store),
      processDueReminders(store, {
        clinicId: 'clinic-myvet-ouled-fayet',
        now: new Date('2026-08-01T09:00:00+01:00'),
      }),
    ]);

    const raceLogs = (await store.listSmsLogs('clinic-myvet-ouled-fayet')).filter(
      (l) => l.reminder_id === 'rem-race-cron-1'
    );
    expect(raceLogs.length).toBe(1);
    expect((manualRes.status === 200 ? 1 : 0) + cronRes.sent).toBe(1);

    // Explicit cron lock first -> send-now returns 409
    (store as any).smsReminders.push({
      id: 'rem-race-cron-2',
      clinic_id: 'clinic-myvet-ouled-fayet',
      owner_id: 'c1',
      animal_id: 'nina',
      vaccination_id: 'vac-1',
      reminder_type: 'VACCINATION_1D',
      scheduled_at: '2026-08-01T08:30:00+01:00',
      status: 'Scheduled',
      idempotency_key: 'race-cron-2',
      attempts: 0,
      is_simulated: true,
    });
    const cronClaimed = await store.claimDueReminders(
      'cron-worker-test',
      10,
      new Date('2026-08-01T09:00:00+01:00'),
      'clinic-myvet-ouled-fayet'
    );
    expect(cronClaimed.some((r) => r.id === 'rem-race-cron-2')).toBe(true);

    const blockedManual = await dispatchApiRequest(
      req('POST', '/api/sms/send-now/rem-race-cron-2'),
      store
    );
    expect(blockedManual.status).toBe(409);

    // Explicit manual lock first -> cron claimDueReminders skips it
    (store as any).smsReminders.push({
      id: 'rem-race-manual-3',
      clinic_id: 'clinic-myvet-ouled-fayet',
      owner_id: 'c1',
      animal_id: 'nina',
      vaccination_id: 'vac-1',
      reminder_type: 'VACCINATION_1D',
      scheduled_at: '2026-08-01T08:30:00+01:00',
      status: 'Scheduled',
      idempotency_key: 'race-manual-3',
      attempts: 0,
      is_simulated: true,
    });
    const manualClaimed = await store.claimReminderById(
      'clinic-myvet-ouled-fayet',
      'rem-race-manual-3',
      'manual-worker-test',
      ['Scheduled'],
      new Date('2026-08-01T09:00:00+01:00')
    );
    expect(manualClaimed?.id).toBe('rem-race-manual-3');

    const cronAfterManual = await store.claimDueReminders(
      'cron-worker-test-2',
      10,
      new Date('2026-08-01T09:01:00+01:00'),
      'clinic-myvet-ouled-fayet'
    );
    expect(cronAfterManual.some((r) => r.id === 'rem-race-manual-3')).toBe(false);
  });

  it('deduplicates repeated POST /api/sms/send-bulk requests with the same clinic-scoped idempotency key', async () => {
    const idemKey = 'bulk-key-ouled-fayet-001';
    const first = await dispatchApiRequest(
      req(
        'POST',
        '/api/sms/send-bulk',
        { reminderIds: ['rem-vac-1-3d'], idempotencyKey: idemKey },
      ),
      store
    );
    expect(first.status).toBe(200);
    expect(first.body.sent).toBe(1);
    expect(first.body.deduplicated).toBe(false);

    // Even if another Scheduled reminder exists, replaying the same key returns cached response without sending
    const replay = await dispatchApiRequest(
      req(
        'POST',
        '/api/sms/send-bulk',
        { reminderIds: ['rem-vac-1-3d', 'rem-vac-1-1d'] },
        { 'idempotency-key': idemKey }
      ),
      store
    );
    expect(replay.status).toBe(200);
    expect(replay.body.deduplicated).toBe(true);
    expect(replay.body.sent).toBe(1);
    expect(replay.body.results.map((r: any) => r.reminderId)).toEqual(['rem-vac-1-3d']);

    const secondRem = await store.getSmsReminderById('clinic-myvet-ouled-fayet', 'rem-vac-1-1d');
    expect(secondRem?.status).toBe('Scheduled');

    // Different clinic using the same idempotencyKey is NOT blocked by clinic A's key
    const otherClinicIdem = await store.acquireBulkIdempotency('clinic-other', idemKey);
    expect(otherClinicIdem.status).toBe('acquired');

    // Expired idempotency key can be re-acquired after TTL expires
    vi.setSystemTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
    const afterExpiry = await store.acquireBulkIdempotency('clinic-myvet-ouled-fayet', idemKey);
    expect(afterExpiry.status).toBe('acquired');
  });

  it('rejects non-Scheduled statuses (Sent, Delivered, Cancelled, Processing) and handles partial bulk claims', async () => {
    (store as any).smsReminders.push(
      {
        id: 'rem-status-delivered',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c1',
        animal_id: 'nina',
        reminder_type: 'VACCINATION_3D',
        scheduled_at: '2026-08-18T08:00:00+01:00',
        status: 'Delivered',
        idempotency_key: 'st-del',
        attempts: 1,
        is_simulated: true,
      },
      {
        id: 'rem-status-cancelled',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c1',
        animal_id: 'nina',
        reminder_type: 'VACCINATION_3D',
        scheduled_at: '2026-08-18T08:00:00+01:00',
        status: 'Cancelled',
        idempotency_key: 'st-can',
        attempts: 0,
        is_simulated: true,
      },
      {
        id: 'rem-status-processing',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c1',
        animal_id: 'nina',
        reminder_type: 'VACCINATION_3D',
        scheduled_at: '2026-08-18T08:00:00+01:00',
        status: 'Processing',
        idempotency_key: 'st-proc',
        attempts: 0,
        is_simulated: true,
      }
    );

    const logsBefore = (await store.listSmsLogs('clinic-myvet-ouled-fayet')).length;

    // Sent ('rem-vac-1-7d'), Delivered, Cancelled, Processing must all return 409 on send-now
    for (const badId of [
      'rem-vac-1-7d',
      'rem-status-delivered',
      'rem-status-cancelled',
      'rem-status-processing',
    ]) {
      const res = await dispatchApiRequest(req('POST', `/api/sms/send-now/${badId}`), store);
      expect(res.status).toBe(409);
    }

    expect((await store.listSmsLogs('clinic-myvet-ouled-fayet')).length).toBe(logsBefore);

    // Partial bulk claim: 1 Scheduled + 4 non-Scheduled/missing
    const partialBulk = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', {
        reminderIds: [
          'rem-vac-1-3d',
          'rem-vac-1-7d',
          'rem-status-delivered',
          'rem-status-cancelled',
          'rem-status-processing',
          'rem-does-not-exist',
        ],
      }),
      store
    );
    expect(partialBulk.status).toBe(200);
    expect(partialBulk.body.total).toBe(6);
    expect(partialBulk.body.sent).toBe(1);
    expect(partialBulk.body.skipped).toBe(5);
    expect(partialBulk.body.failed).toBe(0);
    expect(partialBulk.body.results.find((r: any) => r.reminderId === 'rem-vac-1-3d')?.status).toBe('Sent');
    expect(partialBulk.body.results.find((r: any) => r.reminderId === 'rem-status-processing')?.status).toBe('Skipped');
    expect(partialBulk.body.results.find((r: any) => r.reminderId === 'rem-does-not-exist')?.status).toBe('Skipped');
  });

  it('blocks cross-clinic claimReminderById, claimRemindersByIds, and bulk/manual dispatch attempts', async () => {
    const otherClinic = 'clinic-secondary-vet';
    (store as any).smsReminders.push({
      id: 'rem-other-clinic-claim',
      clinic_id: otherClinic,
      owner_id: 'c1',
      animal_id: 'nina',
      reminder_type: 'VACCINATION_3D',
      scheduled_at: '2026-08-18T08:00:00+01:00',
      status: 'Scheduled',
      idempotency_key: 'other-claim-1',
      attempts: 0,
      is_simulated: true,
    });

    const singleClaim = await store.claimReminderById(
      'clinic-myvet-ouled-fayet',
      'rem-other-clinic-claim',
      'worker-1'
    );
    expect(singleClaim).toBeNull();

    const multiClaim = await store.claimRemindersByIds(
      'clinic-myvet-ouled-fayet',
      ['rem-other-clinic-claim'],
      'worker-1'
    );
    expect(multiClaim).toEqual([]);

    const crossBulk = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { reminderIds: ['rem-other-clinic-claim'] }),
      store
    );
    expect(crossBulk.status).toBe(200);
    expect(crossBulk.body.sent).toBe(0);
    expect(crossBulk.body.skipped).toBe(1);

    const untouched = await store.getSmsReminderById(otherClinic, 'rem-other-clinic-claim');
    expect(untouched?.status).toBe('Scheduled');
  });

  it('aligns backend { date } filtering with UI precedence: due_date -> appointment_date -> scheduled_at', async () => {
    // Clear seeded Scheduled reminders to isolate date filtering assertions
    (store as any).smsReminders = [];

    // 1) Has due_date (vac-due = 2026-09-20) and scheduled_at (2026-09-13)
    (store as any).vaccinations.push({
      id: 'vac-df-1',
      clinicId: 'clinic-myvet-ouled-fayet',
      animalId: 'nina',
      ownerId: 'c1',
      vaccineName: 'Typhus',
      administeredDate: '2026-08-01',
      nextDueDate: '2026-09-20',
      veterinarian: 'Dr. Martin',
      status: 'Effectué',
    });
    // 2) Has appointment_date (2026-09-18) and scheduled_at (2026-09-17), no due_date
    (store as any).appointments.push({
      id: 'apt-df-2',
      clinicId: 'clinic-myvet-ouled-fayet',
      patientId: 'rocky',
      patientName: 'Rocky',
      clientId: 'c2',
      clientName: 'Karim Dubois',
      date: '2026-09-18',
      startTime: '10:00',
      endTime: '10:30',
      type: 'Contrôle',
      reason: 'Suivi',
      veterinarian: 'Dr. Martin',
      status: 'Confirmé',
    });

    (store as any).smsReminders.push(
      {
        id: 'rem-df-vac',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c1',
        animal_id: 'nina',
        vaccination_id: 'vac-df-1',
        // Deliberately also attach appointment_id to verify due_date takes precedence over appointment_date
        appointment_id: 'apt-df-2',
        reminder_type: 'VACCINATION_7D',
        scheduled_at: '2026-09-13T08:00:00+01:00',
        status: 'Scheduled',
        idempotency_key: 'df-1',
        attempts: 0,
        is_simulated: true,
      },
      {
        id: 'rem-df-apt',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c2',
        animal_id: 'rocky',
        appointment_id: 'apt-df-2',
        reminder_type: 'APPOINTMENT_24H',
        scheduled_at: '2026-09-17T10:00:00+01:00',
        status: 'Scheduled',
        idempotency_key: 'df-2',
        attempts: 0,
        is_simulated: true,
      },
      {
        id: 'rem-df-sched-only',
        clinic_id: 'clinic-myvet-ouled-fayet',
        owner_id: 'c3',
        animal_id: 'felix',
        reminder_type: 'POST_OP',
        scheduled_at: '2026-09-22T09:00:00+01:00',
        status: 'Scheduled',
        idempotency_key: 'df-3',
        attempts: 0,
        is_simulated: true,
      }
    );

    // Filter by appointment_date 2026-09-18: matches ONLY rem-df-apt (NOT rem-df-vac, whose due_date 2026-09-20 shadows appointment_date)
    const aptDateRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { date: '2026-09-18' }),
      store
    );
    expect(aptDateRes.status).toBe(200);
    expect(aptDateRes.body.sent).toBe(1);
    expect(aptDateRes.body.results.map((r: any) => r.reminderId)).toEqual(['rem-df-apt']);

    // Filter by due_date 2026-09-20: matches rem-df-vac
    const dueDateRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { date: '2026-09-20' }),
      store
    );
    expect(dueDateRes.status).toBe(200);
    expect(dueDateRes.body.sent).toBe(1);
    expect(dueDateRes.body.results.map((r: any) => r.reminderId)).toEqual(['rem-df-vac']);

    // Filter by scheduled_at fallback 2026-09-22 when due_date & appointment_date are missing
    const schedOnlyRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', { date: '2026-09-22' }),
      store
    );
    expect(schedOnlyRes.status).toBe(200);
    expect(schedOnlyRes.body.sent).toBe(1);
    expect(schedOnlyRes.body.results.map((r: any) => r.reminderId)).toEqual(['rem-df-sched-only']);
  });

  it('does not create J-7 or J-3 reminders in the past when vaccination due date is fewer than 7 days away', async () => {
    // Current faked time is 2026-08-01T09:00:00+01:00
    // 1) Due date 5 days away (2026-08-06): J-7 (2026-07-30) is past; J-3 (2026-08-03) and J-1 (2026-08-05) are future -> 2 reminders
    const vac5Days = await dispatchApiRequest(
      req('POST', '/api/vaccinations', {
        animalId: 'rocky',
        vaccineName: 'CHPPi-L',
        administeredDate: '2026-08-01',
        nextDueDate: '2026-08-06',
      }),
      store
    );
    expect(vac5Days.status).toBe(201);
    expect(vac5Days.body.scheduledReminders).toBe(2);

    const queue = await dispatchApiRequest(req('GET', '/api/sms/reminders'), store);
    const fiveDayRems = queue.body.filter((r: any) => r.vaccination_id === vac5Days.body.id);
    expect(fiveDayRems.map((r: any) => r.reminder_type).sort()).toEqual([
      'VACCINATION_1D',
      'VACCINATION_3D',
    ]);
    for (const r of fiveDayRems) {
      expect(new Date(r.scheduled_at).getTime()).toBeGreaterThanOrEqual(Date.now());
    }

    // 2) Due date 2 days away (2026-08-03): J-7 and J-3 are past; only J-1 (2026-08-02) is future -> 1 reminder
    const vac2Days = await dispatchApiRequest(
      req('POST', '/api/vaccinations', {
        animalId: 'felix',
        vaccineName: 'Coryza',
        administeredDate: '2026-08-01',
        nextDueDate: '2026-08-03',
      }),
      store
    );
    expect(vac2Days.status).toBe(201);
    expect(vac2Days.body.scheduledReminders).toBe(1);
    const twoDayRems = (await dispatchApiRequest(req('GET', '/api/sms/reminders'), store)).body.filter(
      (r: any) => r.vaccination_id === vac2Days.body.id
    );
    expect(twoDayRems.map((r: any) => r.reminder_type)).toEqual(['VACCINATION_1D']);

    // 3) Due date today (2026-08-01 at 08:00 < now 09:00): all intervals are past -> 0 reminders
    const vacToday = await dispatchApiRequest(
      req('POST', '/api/vaccinations', {
        animalId: 'maya',
        vaccineName: 'Rage',
        administeredDate: '2025-08-01',
        nextDueDate: '2026-08-01',
      }),
      store
    );
    expect(vacToday.status).toBe(201);
    expect(vacToday.body.scheduledReminders).toBe(0);
  });

  it('transitions failed manual dispatches safely to Failed with lock cleared and blocks duplicate in-flight idempotency keys', async () => {
    delete process.env.SMS_API_URL;
    delete process.env.SMS_API_KEY;
    await dispatchApiRequest(
      req('PUT', '/api/sms/config', { provider_mode: 'PRODUCTION' }),
      store
    );

    // Failed send-now transitions cleanly to Failed (lock cleared, not re-claimed without explicit retry)
    const failRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-now/rem-vac-1-3d'),
      store
    );
    expect(failRes.status).toBe(200);
    expect(failRes.body.success).toBe(false);
    expect(failRes.body.status).toBe('Failed');

    const failedRem = await store.getSmsReminderById('clinic-myvet-ouled-fayet', 'rem-vac-1-3d');
    expect(failedRem?.status).toBe('Failed');
    const rawRem = (store as any).smsReminders.find((r: any) => r.id === 'rem-vac-1-3d');
    expect(rawRem.locked_at).toBeNull();
    expect(rawRem.lease_expires_at).toBeNull();
    expect(rawRem.worker_id).toBeNull();

    // Subsequent send-now on Failed reminder is rejected (409) until explicit /api/sms/retry/:id
    const secondTry = await dispatchApiRequest(
      req('POST', '/api/sms/send-now/rem-vac-1-3d'),
      store
    );
    expect(secondTry.status).toBe(409);

    // Concurrent send-bulk with same idempotencyKey while first is in-flight -> second returns 409 or replay, never sends twice
    const inFlightAcquire = await store.acquireBulkIdempotency(
      'clinic-myvet-ouled-fayet',
      'inflight-idem-key'
    );
    expect(inFlightAcquire.status).toBe('acquired');

    const duplicateInFlightRes = await dispatchApiRequest(
      req('POST', '/api/sms/send-bulk', {
        reminderIds: ['rem-vac-1-1d'],
        idempotencyKey: 'inflight-idem-key',
      }),
      store
    );
    expect(duplicateInFlightRes.status).toBe(409);

    const untouched = await store.getSmsReminderById('clinic-myvet-ouled-fayet', 'rem-vac-1-1d');
    expect(untouched?.status).toBe('Scheduled');
  });
});
