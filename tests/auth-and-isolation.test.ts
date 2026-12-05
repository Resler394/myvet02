import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { getServerEnv } from '../server/config/env.ts';
import { dispatchApiRequest } from '../server/core/router.ts';
import type { HttpRequest } from '../server/core/http.ts';
import { MemoryClinicStore } from '../server/store/memoryStore.ts';

function makeReq(
  method: string,
  path: string,
  options: { body?: any; cookie?: string; headers?: Record<string, string>; ip?: string } = {}
): HttpRequest {
  return {
    method,
    url: path,
    path,
    query: {},
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.headers || {}),
    },
    body: options.body ?? {},
    ip: options.ip || '127.0.0.1',
  };
}

function extractCookieHeader(setCookies: string[] | undefined): string {
  if (!setCookies) return '';
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

describe('Authentication, Production Fail-Closed, RBAC & Multi-Clinic Tenant Isolation', () => {
  const originalEnv = { ...process.env };
  let store: MemoryClinicStore;

  beforeEach(() => {
    store = new MemoryClinicStore();
    process.env.NODE_ENV = 'test';
    delete process.env.DATABASE_URL;
    delete process.env.AUTO_DEV_LOGIN;
    delete process.env.REQUIRE_LOGIN;
    delete process.env.VERCEL_ENV;
    process.env.SESSION_SECRET = 'test-secret-key-at-least-32-chars-long';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('auto-authenticates default clinic in test/dev, and automatically disables autoDevLogin in production', async () => {
    const res = await dispatchApiRequest(makeReq('GET', '/api/auth/session'), store);
    expect(res.status).toBe(200);
    expect(res.body.authenticated).toBe(true);
    expect(res.body.isDevAutoLogin).toBe(true);
    expect(res.body.activeClinic.id).toBe('clinic-myvet-ouled-fayet');

    // NODE_ENV=production MUST require auth & disable autoDevLogin even if REQUIRE_LOGIN is unset or 'false' and AUTO_DEV_LOGIN=true
    process.env.NODE_ENV = 'production';
    process.env.AUTO_DEV_LOGIN = 'true';
    process.env.REQUIRE_LOGIN = 'false';

    const prodEnv = getServerEnv();
    expect(prodEnv.requireLogin).toBe(true);
    expect(prodEnv.autoDevLogin).toBe(false);

    const prodSession = await dispatchApiRequest(makeReq('GET', '/api/auth/session'), store);
    expect(prodSession.status).toBe(200);
    expect(prodSession.body.authenticated).toBe(false);
    expect(prodSession.body.isDevAutoLogin).toBe(false);

    const prodOwners = await dispatchApiRequest(makeReq('GET', '/api/owners'), store);
    expect(prodOwners.status).toBe(401);

    // VERCEL_ENV=production MUST also enforce auth & disable autoDevLogin regardless of NODE_ENV
    process.env.NODE_ENV = 'test';
    process.env.VERCEL_ENV = 'production';
    delete process.env.REQUIRE_LOGIN;
    const vercelProdSession = await dispatchApiRequest(makeReq('GET', '/api/auth/session'), store);
    expect(vercelProdSession.status).toBe(200);
    expect(vercelProdSession.body.authenticated).toBe(false);
    expect(vercelProdSession.body.isDevAutoLogin).toBe(false);
  });

  it('fails production configuration and server startup when SESSION_SECRET is missing or weak regardless of REQUIRE_LOGIN', async () => {
    // 1. Missing SESSION_SECRET in production (REQUIRE_LOGIN omitted or 'false')
    process.env.NODE_ENV = 'production';
    delete process.env.REQUIRE_LOGIN;
    delete process.env.SESSION_SECRET;
    expect(() => getServerEnv()).toThrow(/SESSION_SECRET/i);

    process.env.REQUIRE_LOGIN = 'false';
    process.env.SESSION_SECRET = '   ';
    expect(() => getServerEnv()).toThrow(/SESSION_SECRET/i);

    // 2. Weak SESSION_SECRET values (< 32 chars, placeholder, low entropy)
    const weakSecrets = [
      'short',
      'too-short-16char',
      'still-under-32-chars-secret-key',
      'replace-with-a-strong-random-32-plus-char-secret',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ];
    for (const weak of weakSecrets) {
      process.env.SESSION_SECRET = weak;
      expect(() => getServerEnv()).toThrow(/SESSION_SECRET/i);
    }

    // 3. VERCEL_ENV=production without valid SESSION_SECRET also fails
    process.env.NODE_ENV = 'test';
    process.env.VERCEL_ENV = 'production';
    delete process.env.SESSION_SECRET;
    expect(() => getServerEnv()).toThrow(/SESSION_SECRET/i);

    // 4. API dispatcher fails closed without ephemeral fallback when SESSION_SECRET is missing in production
    process.env.NODE_ENV = 'production';
    delete process.env.VERCEL_ENV;
    delete process.env.SESSION_SECRET;
    const sessionRes = await dispatchApiRequest(makeReq('GET', '/api/auth/session'), store);
    expect(sessionRes.status).toBe(500);
    expect(sessionRes.body.authenticated).not.toBe(true);

    // 5. Real server.ts startup process exits non-zero in production with missing or weak SESSION_SECRET
    const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
    const missingStartup = spawnSync(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        REQUIRE_LOGIN: '',
        SESSION_SECRET: '',
      },
    });
    expect(missingStartup.status).toBe(1);
    expect(`${missingStartup.stderr}\n${missingStartup.stdout}`).toMatch(/CRITICAL SECURITY ERROR: SESSION_SECRET/);

    const weakStartup = spawnSync(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        SESSION_SECRET: 'weak-secret',
      },
    });
    expect(weakStartup.status).toBe(1);
    expect(`${weakStartup.stderr}\n${weakStartup.stdout}`).toMatch(/CRITICAL SECURITY ERROR: SESSION_SECRET/);
  });

  it('fails closed with 503 DATABASE_UNAVAILABLE when NODE_ENV=production without DATABASE_URL', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.DATABASE_URL;

    // No injected store -> uses getClinicStore() which MUST throw DatabaseUnavailableError -> 503
    const ownersRes = await dispatchApiRequest(makeReq('GET', '/api/owners'));
    expect(ownersRes.status).toBe(503);
    expect(ownersRes.body.code).toBe('DATABASE_UNAVAILABLE');

    const healthRes = await dispatchApiRequest(makeReq('GET', '/api/health'));
    expect(healthRes.status).toBe(503);
    expect(healthRes.body.code).toBe('DATABASE_UNAVAILABLE');
  });

  it('requires explicit login when REQUIRE_LOGIN=true and issues HMAC cookie', async () => {
    process.env.NODE_ENV = 'production';
    process.env.REQUIRE_LOGIN = 'true';

    const unauthSession = await dispatchApiRequest(makeReq('GET', '/api/auth/session'), store);
    expect(unauthSession.status).toBe(200);
    expect(unauthSession.body.authenticated).toBe(false);

    const protectedRes = await dispatchApiRequest(makeReq('GET', '/api/owners'), store);
    expect(protectedRes.status).toBe(401);

    const loginRes = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'dr.vet@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.authenticated).toBe(true);
    expect(loginRes.body.isDevAutoLogin).toBe(false);

    const cookie = extractCookieHeader(loginRes.cookies);
    expect(cookie).toContain('myvet_session=');

    const authedOwners = await dispatchApiRequest(
      makeReq('GET', '/api/owners', { cookie }),
      store
    );
    expect(authedOwners.status).toBe(200);
    expect(Array.isArray(authedOwners.body)).toBe(true);
  });

  it('enforces login rate limiting (429 on 5th failed attempt) when REQUIRE_LOGIN=true', async () => {
    process.env.NODE_ENV = 'production';
    process.env.REQUIRE_LOGIN = 'true';

    for (let i = 0; i < 4; i++) {
      const bad = await dispatchApiRequest(
        makeReq('POST', '/api/auth/login', {
          body: { identifier: 'dr.vet@myvet.dz', password: 'wrong-password' },
          ip: '10.10.10.99',
        }),
        store
      );
      expect(bad.status).toBe(401);
    }

    const blocked = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'dr.vet@myvet.dz', password: 'MyVet2026!' },
        ip: '10.10.10.99',
      }),
      store
    );
    expect(blocked.status).toBe(429);
  });

  it('enforces RBAC so receptionists cannot change clinic SMS config or delete animals', async () => {
    process.env.NODE_ENV = 'production';

    const loginRec = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'accueil@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    expect(loginRec.status).toBe(200);
    const cookie = extractCookieHeader(loginRec.cookies);

    const smsUpdateRes = await dispatchApiRequest(
      makeReq('PUT', '/api/sms/config', {
        cookie,
        body: { provider_mode: 'PRODUCTION' },
      }),
      store
    );
    expect(smsUpdateRes.status).toBe(403);

    const deleteAnimalRes = await dispatchApiRequest(
      makeReq('DELETE', '/api/animals/nina', { cookie }),
      store
    );
    expect(deleteAnimalRes.status).toBe(403);
  });

  it('allows assistant role to create and update owners without weakening delete or admin RBAC', async () => {
    process.env.NODE_ENV = 'production';
    const passwordHash = (store as any).users[0].passwordHash;
    (store as any).users.push({
      id: 'user-assistant',
      email: 'asv@myvet.dz',
      username: 'asv',
      fullName: 'Sara ASV',
      avatarInitials: 'SA',
      passwordHash,
      isActive: true,
    });
    (store as any).memberships.push({
      userId: 'user-assistant',
      clinicId: 'clinic-myvet-ouled-fayet',
      clinicName: 'My Vet — Cabinet Vétérinaire',
      clinicSlug: 'myvet-ouled-fayet',
      role: 'assistant',
      title: 'ASV',
      isDefault: true,
    });

    const loginAsv = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'asv@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    expect(loginAsv.status).toBe(200);
    const cookie = extractCookieHeader(loginAsv.cookies);

    // Assistant CAN register and update an owner
    const createOwnerRes = await dispatchApiRequest(
      makeReq('POST', '/api/owners', {
        cookie,
        body: { name: 'Nabil Khelifi', phone: '+213 550 44 55 66' },
      }),
      store
    );
    expect(createOwnerRes.status).toBe(201);
    expect(createOwnerRes.body.phoneNormalized).toBe('+213550445566');

    const updateOwnerRes = await dispatchApiRequest(
      makeReq('PATCH', `/api/owners/${createOwnerRes.body.id}`, {
        cookie,
        body: { phone: '00213 661 22 33 44' },
      }),
      store
    );
    expect(updateOwnerRes.status).toBe(200);
    expect(updateOwnerRes.body.phoneNormalized).toBe('+213661223344');

    // Assistant CANNOT delete/archive owners, delete animals, or edit SMS config
    const deleteOwnerRes = await dispatchApiRequest(
      makeReq('DELETE', `/api/owners/${createOwnerRes.body.id}`, { cookie }),
      store
    );
    expect(deleteOwnerRes.status).toBe(403);

    const deleteAnimalRes = await dispatchApiRequest(
      makeReq('DELETE', '/api/animals/nina', { cookie }),
      store
    );
    expect(deleteAnimalRes.status).toBe(403);

    const smsConfigRes = await dispatchApiRequest(
      makeReq('PUT', '/api/sms/config', {
        cookie,
        body: { provider_mode: 'PRODUCTION' },
      }),
      store
    );
    expect(smsConfigRes.status).toBe(403);
  });

  it('isolates data strictly between clinics when switching clinic', async () => {
    process.env.NODE_ENV = 'production';

    // Inject a test-only secondary clinic so production seeds remain Ouled Fayet only
    const testClinicId = 'clinic-test-isolation';
    (store as any).clinics.push({
      id: testClinicId,
      name: 'My Vet — Test Isolation',
      slug: 'myvet-test-isolation',
      slogan: 'Test Tenant',
      address: 'Test Address',
      phone: '0550 11 22 33',
      email: 'isolation@myvet.dz',
      timezone: 'Africa/Algiers',
      currency: 'DZD',
    });
    (store as any).memberships.push({
      userId: 'user-dr-vet',
      clinicId: testClinicId,
      clinicName: 'My Vet — Test Isolation',
      clinicSlug: 'myvet-test-isolation',
      role: 'clinic_admin',
      title: 'Test Admin',
      isDefault: false,
    });
    (store as any).owners.push({
      id: 'c-test-iso-1',
      clinicId: testClinicId,
      name: 'Nadia TestTenant',
      phone: '0550 99 88 77',
      phoneNormalized: '+213550998877',
      email: 'nadia.t@email.dz',
      address: 'Alger',
      preferredLanguage: 'fr',
      smsConsent: true,
      notes: 'Test-only tenant',
      animalsCount: 0,
      archivedAt: null,
    });
    (store as any).smsConfigs.set(testClinicId, {
      id: testClinicId,
      clinic_id: testClinicId,
      provider_mode: 'TEST',
      active_provider: 'Ooredoo_Business_Algeria',
      api_key_configured: false,
      enable_vaccination_reminders: true,
      vaccination_intervals: '7,3,1',
      enable_appointment_reminders: true,
      appointment_interval_hours: 24,
      sending_start_hour: 8,
      sending_end_hour: 20,
      timezone: 'Africa/Algiers',
    });

    const loginAdmin = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'dr.vet@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    let cookie = extractCookieHeader(loginAdmin.cookies);

    // Ouled Fayet sees Fatima, does not see test tenant's Nadia
    const ofOwners = await dispatchApiRequest(makeReq('GET', '/api/owners', { cookie }), store);
    expect(ofOwners.body.some((o: any) => o.name === 'Fatima Mansouri')).toBe(true);
    expect(ofOwners.body.some((o: any) => o.name === 'Nadia TestTenant')).toBe(false);

    // Switch to test-only secondary clinic
    const switchRes = await dispatchApiRequest(
      makeReq('POST', '/api/auth/switch-clinic', {
        cookie,
        body: { clinicId: testClinicId },
      }),
      store
    );
    expect(switchRes.status).toBe(200);
    cookie = extractCookieHeader(switchRes.cookies);

    // Create owner inside secondary clinic
    const createdSecondaryOwner = await dispatchApiRequest(
      makeReq('POST', '/api/owners', {
        cookie,
        body: { name: 'Yasmine SecondClinic', phone: '0550 22 33 44' },
      }),
      store
    );
    expect(createdSecondaryOwner.status).toBe(201);

    const secondaryOwners = await dispatchApiRequest(makeReq('GET', '/api/owners', { cookie }), store);
    expect(secondaryOwners.body.some((o: any) => o.name === 'Yasmine SecondClinic')).toBe(true);
    expect(secondaryOwners.body.some((o: any) => o.name === 'Fatima Mansouri')).toBe(false);

    // Switch back to Ouled Fayet and verify Yasmine SecondClinic is invisible
    const switchBack = await dispatchApiRequest(
      makeReq('POST', '/api/auth/switch-clinic', {
        cookie,
        body: { clinicId: 'clinic-myvet-ouled-fayet' },
      }),
      store
    );
    cookie = extractCookieHeader(switchBack.cookies);
    const ofOwnersAfter = await dispatchApiRequest(makeReq('GET', '/api/owners', { cookie }), store);
    expect(ofOwnersAfter.body.some((o: any) => o.name === 'Yasmine SecondClinic')).toBe(false);

    // Cross-tenant GET by ID returns 404
    const crossGet = await dispatchApiRequest(
      makeReq('GET', `/api/owners/${createdSecondaryOwner.body.id}`, { cookie }),
      store
    );
    expect(crossGet.status).toBe(404);
  });

  it('requires authentication on /api/sms/preview and /api/sms/calculate-segments', async () => {
    process.env.NODE_ENV = 'production';

    const unauthPreview = await dispatchApiRequest(
      makeReq('POST', '/api/sms/preview', {
        body: { template: 'Bonjour {{ownerName}}', variables: { ownerName: 'Amel' } },
      }),
      store
    );
    expect(unauthPreview.status).toBe(401);

    const unauthSegments = await dispatchApiRequest(
      makeReq('POST', '/api/sms/calculate-segments', {
        body: { message: 'Bonjour MyVet' },
      }),
      store
    );
    expect(unauthSegments.status).toBe(401);

    const loginRes = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'dr.vet@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    const cookie = extractCookieHeader(loginRes.cookies);

    const authedPreview = await dispatchApiRequest(
      makeReq('POST', '/api/sms/preview', {
        cookie,
        body: { template: 'Bonjour {{ownerName}}', variables: { ownerName: 'Amel' } },
      }),
      store
    );
    expect(authedPreview.status).toBe(200);
    expect(authedPreview.body.rendered).toBe('Bonjour Amel');

    const authedSegments = await dispatchApiRequest(
      makeReq('POST', '/api/sms/calculate-segments', {
        cookie,
        body: { message: 'Bonjour MyVet' },
      }),
      store
    );
    expect(authedSegments.status).toBe(200);
    expect(authedSegments.body.segmentCount).toBe(1);
  });

  it('enforces clinicId scoping in reminder enrichment, store state updates, and reminder routes', async () => {
    process.env.NODE_ENV = 'production';
    const secondaryClinicId = 'clinic-other-vet';
    (store as any).clinics.push({
      id: secondaryClinicId,
      name: 'Other Vet',
      slug: 'other-vet',
      slogan: 'Test',
      address: 'Alger',
      phone: '0550 00 00 01',
      email: 'other@myvet.dz',
      timezone: 'Africa/Algiers',
      currency: 'DZD',
    });

    // Inject a reminder in secondary clinic referencing clinic-A IDs ('c1', 'nina') to verify enrichment never crosses clinicId
    const crossRefReminderId = 'rem-other-clinic-1';
    (store as any).smsReminders.push({
      id: crossRefReminderId,
      clinic_id: secondaryClinicId,
      owner_id: 'c1',
      animal_id: 'nina',
      vaccination_id: 'vac-1',
      reminder_type: 'VACCINATION_3D',
      scheduled_at: '2026-09-01T08:00:00+01:00',
      status: 'Scheduled',
      idempotency_key: 'other-rem-1',
      attempts: 0,
      is_simulated: true,
    });

    const enriched = await store.getSmsReminderById(secondaryClinicId, crossRefReminderId);
    expect(enriched).toBeTruthy();
    expect(enriched?.owner_name).toBeUndefined();
    expect(enriched?.animal_name).toBeUndefined();

    // Direct store update scoped to wrong clinicId must NOT modify secondary reminder
    await store.updateReminderDispatchState('clinic-myvet-ouled-fayet', crossRefReminderId, {
      status: 'Cancelled',
    });
    const unchangedAfterWrongClinicUpdate = await store.getSmsReminderById(
      secondaryClinicId,
      crossRefReminderId
    );
    expect(unchangedAfterWrongClinicUpdate?.status).toBe('Scheduled');

    // Clinic A user calling send-now / retry / cancel on secondary clinic reminder gets 404
    const loginAdmin = await dispatchApiRequest(
      makeReq('POST', '/api/auth/login', {
        body: { identifier: 'dr.vet@myvet.dz', password: 'MyVet2026!' },
      }),
      store
    );
    const cookie = extractCookieHeader(loginAdmin.cookies);

    const crossSendNow = await dispatchApiRequest(
      makeReq('POST', `/api/sms/send-now/${crossRefReminderId}`, { cookie }),
      store
    );
    expect(crossSendNow.status).toBe(404);

    const crossCancel = await dispatchApiRequest(
      makeReq('POST', `/api/sms/cancel/${crossRefReminderId}`, { cookie }),
      store
    );
    expect(crossCancel.status).toBe(404);

    const crossRetry = await dispatchApiRequest(
      makeReq('POST', `/api/sms/retry/${crossRefReminderId}`, { cookie }),
      store
    );
    expect(crossRetry.status).toBe(404);

    const stillScheduled = await store.getSmsReminderById(secondaryClinicId, crossRefReminderId);
    expect(stillScheduled?.status).toBe('Scheduled');
  });
});
