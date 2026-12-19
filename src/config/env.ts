import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((value) => value === 'true' || value === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DIRECT_URL: z.string().optional(),

  WHATSAPP_API_VERSION: z.string().default('v21.0'),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_BUSINESS_ACCOUNT_ID: z.string().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().default('dev-verify-token'),
  WHATSAPP_APP_SECRET: z.string().default(''),

  REMINDER_TEMPLATE_NAME: z.string().default(''),
  REMINDER_TEMPLATE_LANG: z.string().default('en_US'),

  FRIEND_1_NAME: z.string().default('Friend 1'),
  FRIEND_1_PHONE: z.string().default(''),
  FRIEND_2_NAME: z.string().default('Friend 2'),
  FRIEND_2_PHONE: z.string().default(''),
  DEFAULT_DAILY_TARGET_PKR: z.coerce.number().positive().default(200),
  DEFAULT_REMINDER_TIME: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'DEFAULT_REMINDER_TIME must be HH:MM (24-hour)')
    .default('21:00'),
  GROUP_NAME: z.string().default('Dosti Savings'),

  SUPABASE_URL: z.string().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().default(''),
  SUPABASE_RECEIPTS_BUCKET: z.string().default('dosti-receipts'),
  RECEIPT_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),

  ADMIN_API_KEY: z.string().default(''),

  ENABLE_SCHEDULER: booleanString.default('true'),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  CONVERSATION_TTL_MINUTES: z.coerce.number().int().min(5).max(180).default(30),
  WEB_SESSION_DAYS: z.coerce.number().int().min(1).max(30).default(7),
});

export type AppEnv = z.infer<typeof envSchema>;

function isRealValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !/(YOUR_|REPLACE_WITH_|dev-verify-token)/i.test(trimmed);
}

let cachedEnv: AppEnv | null = null;

export function loadEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): AppEnv {
  const merged = { ...process.env, ...overrides };
  const parsed = envSchema.safeParse(merged);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  // WhatsApp credentials are OPTIONAL for the web application.
  // Only enforce strict WhatsApp secret validation if the user partially configured WhatsApp.
  if (parsed.data.NODE_ENV === 'production') {
    const whatsappStarted =
      isRealValue(parsed.data.WHATSAPP_ACCESS_TOKEN) ||
      isRealValue(parsed.data.WHATSAPP_PHONE_NUMBER_ID);

    if (whatsappStarted) {
      const missing: string[] = [];
      if (!isRealValue(parsed.data.WHATSAPP_APP_SECRET)) missing.push('WHATSAPP_APP_SECRET');
      if (!isRealValue(parsed.data.WHATSAPP_ACCESS_TOKEN)) missing.push('WHATSAPP_ACCESS_TOKEN');
      if (!isRealValue(parsed.data.WHATSAPP_PHONE_NUMBER_ID)) missing.push('WHATSAPP_PHONE_NUMBER_ID');
      if (!isRealValue(parsed.data.WHATSAPP_VERIFY_TOKEN) || parsed.data.WHATSAPP_VERIFY_TOKEN.length < 8) {
        missing.push('WHATSAPP_VERIFY_TOKEN (min 8 chars, must not be default/placeholder)');
      }
      if (missing.length > 0) {
        throw new Error(`Incomplete WhatsApp production configuration: ${missing.join(', ')}`);
      }
    }
  }

  cachedEnv = parsed.data;
  return parsed.data;
}

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    return loadEnv();
  }
  return cachedEnv;
}

export function isWhatsAppConfigured(env: AppEnv): boolean {
  return isRealValue(env.WHATSAPP_ACCESS_TOKEN) && isRealValue(env.WHATSAPP_PHONE_NUMBER_ID);
}

export function isSupabaseStorageConfigured(env: AppEnv): boolean {
  return (
    isRealValue(env.SUPABASE_URL) &&
    isRealValue(env.SUPABASE_SERVICE_ROLE_KEY) &&
    Boolean(env.SUPABASE_RECEIPTS_BUCKET.trim())
  );
}

