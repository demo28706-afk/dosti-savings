import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';

dotenv.config();

const REQUIRED_TABLES = [
  'users',
  'savings_groups',
  'group_members',
  'savings_settings',
  'target_change_requests',
  'target_change_approvals',
  'deposits',
  'deposit_approvals',
  'withdrawals',
  'withdrawal_approvals',
  'reminders',
  'audit_logs',
  'webhook_events',
  'conversation_sessions',
  'web_sessions',
  'web_notifications',
] as const;

function describeDatabaseHost(rawUrl: string | undefined): string {
  if (!rawUrl) return '<MISSING>';
  try {
    const parsed = new URL(rawUrl);
    const sslMode = parsed.searchParams.get('sslmode') ?? 'not-set';
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname} (sslmode=${sslMode})`;
  } catch {
    return '<INVALID_URL>';
  }
}

function isRemoteWithoutSsl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (isLocal) return false;
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    return sslMode !== 'require' && sslMode !== 'verify-full' && sslMode !== 'verify-ca';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const directUrl = process.env.DIRECT_URL?.trim();

  console.log('=== Dosti Savings Safe Database Check (Read-Only) ===');
  console.log(`DATABASE_URL : ${describeDatabaseHost(databaseUrl)}`);
  console.log(`DIRECT_URL   : ${describeDatabaseHost(directUrl)}`);

  if (!databaseUrl) {
    console.error('\nERROR: DATABASE_URL is not configured in .env or environment.');
    console.error('Copy .env.example to .env and fill in your Supabase PostgreSQL connection strings.');
    process.exit(1);
  }

  if (!directUrl) {
    console.warn('\nWARNING: DIRECT_URL is not set. Prisma migrations require DIRECT_URL (port 5432).');
  }

  if (isRemoteWithoutSsl(databaseUrl) || isRemoteWithoutSsl(directUrl)) {
    console.warn(
      'WARNING: Remote PostgreSQL URL is missing sslmode=require. Append ?sslmode=require (or &sslmode=require) for TLS encryption.'
    );
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });

  try {
    await prisma.$queryRaw`SELECT 1`;
    console.log('\nConnection   : OK (SELECT 1 succeeded)');

    const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `;

    const existing = new Set(rows.map((r) => r.table_name));
    const missing = REQUIRED_TABLES.filter((t) => !existing.has(t));

    console.log(`Tables found : ${REQUIRED_TABLES.length - missing.length}/${REQUIRED_TABLES.length}`);

    if (missing.length > 0) {
      console.error(`Missing      : ${missing.join(', ')}`);
      console.error('Run "npm run prisma:migrate" to apply migrations safely (no data deleted).');
      process.exitCode = 1;
    } else {
      console.log(`Schema check : ALL ${REQUIRED_TABLES.length} required tables exist.`);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unknown database error';
    // Redact anything resembling a password inside postgres://user:pass@host URIs
    const safeMsg = rawMsg
      .replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+(@)/gi, '$1***$2')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('Invalid `'))
      .join(' | ')
      .slice(0, 400);
    console.error('\nConnection   : FAILED —', safeMsg || 'Unknown database error');
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();

