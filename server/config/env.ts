import crypto from 'node:crypto';

export const MIN_PRODUCTION_SESSION_SECRET_LENGTH = 32;
const PLACEHOLDER_SESSION_SECRET = 'replace-with-a-strong-random-32-plus-char-secret';

export interface ServerEnv {
  nodeEnv: 'development' | 'production' | 'test';
  isProduction: boolean;
  isVercel: boolean;
  port: number;
  databaseUrl: string | undefined;
  sessionSecret: string;
  cronSecret: string | undefined;
  appUrl: string;
  requireLogin: boolean;
  autoDevLogin: boolean;
  enableDevScheduler: boolean;
  smsProviderMode: 'TEST' | 'PRODUCTION';
  smsApiUrl: string | undefined;
  smsApiKey: string | undefined;
  smsSenderId: string;
  smsWebhookSecret: string | undefined;
}

// Ephemeral fallback ONLY for local non-production dev/test when SESSION_SECRET is unset
let ephemeralDevSecret: string | null = null;
function getEphemeralDevSecret(): string {
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevSecret;
}

export function getServerEnv(): ServerEnv {
  const nodeEnvRaw = process.env.NODE_ENV || 'development';
  const nodeEnv =
    nodeEnvRaw === 'production'
      ? 'production'
      : nodeEnvRaw === 'test'
      ? 'test'
      : 'development';
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const isProduction = nodeEnv === 'production' || process.env.VERCEL_ENV === 'production';

  // Production ALWAYS requires explicit authentication regardless of REQUIRE_LOGIN env var
  const requireLogin = isProduction || process.env.REQUIRE_LOGIN === 'true';

  const rawSessionSecret = process.env.SESSION_SECRET?.trim() || '';
  if (isProduction) {
    if (!rawSessionSecret) {
      throw new Error(
        `CRITICAL SECURITY ERROR: SESSION_SECRET must be set in production (minimum ${MIN_PRODUCTION_SESSION_SECRET_LENGTH} characters).`
      );
    }
    if (
      rawSessionSecret.length < MIN_PRODUCTION_SESSION_SECRET_LENGTH ||
      rawSessionSecret === PLACEHOLDER_SESSION_SECRET ||
      new Set(rawSessionSecret).size < 8
    ) {
      throw new Error(
        `CRITICAL SECURITY ERROR: SESSION_SECRET is too weak in production (must be a non-placeholder secret of at least ${MIN_PRODUCTION_SESSION_SECRET_LENGTH} characters).`
      );
    }
  }

  const sessionSecret = isProduction
    ? rawSessionSecret
    : rawSessionSecret || getEphemeralDevSecret();

  const autoDevLogin =
    !isProduction && !requireLogin && process.env.AUTO_DEV_LOGIN !== 'false';

  const smsModeRaw = (process.env.SMS_PROVIDER_MODE || 'TEST').toUpperCase();
  const smsProviderMode: 'TEST' | 'PRODUCTION' =
    smsModeRaw === 'PRODUCTION' ? 'PRODUCTION' : 'TEST';

  return {
    nodeEnv,
    isProduction,
    isVercel,
    port: parseInt(process.env.PORT || '3000', 10),
    databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
    sessionSecret,
    cronSecret: process.env.CRON_SECRET?.trim() || undefined,
    appUrl: process.env.APP_URL || 'http://localhost:3000',
    requireLogin,
    autoDevLogin,
    enableDevScheduler: !isVercel && process.env.ENABLE_DEV_SCHEDULER === 'true',
    smsProviderMode,
    smsApiUrl: process.env.SMS_API_URL?.trim() || undefined,
    smsApiKey: process.env.SMS_API_KEY?.trim() || undefined,
    smsSenderId: process.env.SMS_SENDER_ID?.trim() || 'MyVet',
    smsWebhookSecret: process.env.SMS_WEBHOOK_SECRET?.trim() || undefined,
  };
}
