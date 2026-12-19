-- Dosti Savings Initial PostgreSQL Schema Migration
-- Compatible with Supabase PostgreSQL 15+ and Prisma Migrate

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Enums
CREATE TYPE "GroupStatus" AS ENUM ('PENDING_CONFIRMATION', 'ACTIVE', 'PAUSED');
CREATE TYPE "MemberRole" AS ENUM ('FOUNDER', 'MEMBER');
CREATE TYPE "MemberStatus" AS ENUM ('PENDING_CONFIRMATION', 'ACTIVE', 'SUSPENDED');
CREATE TYPE "PaymentMethod" AS ENUM ('JAZZCASH', 'EASYPAISA', 'OTHER');
CREATE TYPE "ContributionType" AS ENUM ('DAILY', 'EXTRA');
CREATE TYPE "EntryKind" AS ENUM ('REGULAR', 'ADJUSTMENT');
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE "ApprovalDecision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "WebhookEventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');
CREATE TYPE "PreferredLanguage" AS ENUM ('EN', 'ROMAN_UR');

-- Users
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "phone_e164" VARCHAR(20) NOT NULL,
    "wa_id" VARCHAR(20) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "preferred_language" "PreferredLanguage" NOT NULL DEFAULT 'EN',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "users_phone_e164_key" ON "users"("phone_e164");
CREATE UNIQUE INDEX "users_wa_id_key" ON "users"("wa_id");

-- Savings Groups
CREATE TABLE "savings_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "timezone" VARCHAR(50) NOT NULL DEFAULT 'Asia/Karachi',
    "max_members" INTEGER NOT NULL DEFAULT 2 CHECK ("max_members" = 2),
    "status" "GroupStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "activated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "savings_groups_pkey" PRIMARY KEY ("id")
);

-- Group Members (Strictly 2 members: slot_number 1 or 2)
CREATE TABLE "group_members" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "savings_group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "MemberRole" NOT NULL DEFAULT 'MEMBER',
    "slot_number" INTEGER NOT NULL CHECK ("slot_number" IN (1, 2)),
    "status" "MemberStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "confirmed_at" TIMESTAMPTZ(3),
    "last_inbound_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "group_members_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "group_members_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "group_members_savings_group_id_user_id_key" ON "group_members"("savings_group_id", "user_id");
CREATE UNIQUE INDEX "group_members_savings_group_id_slot_number_key" ON "group_members"("savings_group_id", "slot_number");
CREATE INDEX "group_members_user_id_idx" ON "group_members"("user_id");

-- Savings Settings
CREATE TABLE "savings_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "savings_group_id" UUID NOT NULL,
    "daily_target_amount" DECIMAL(14,2) NOT NULL CHECK ("daily_target_amount" > 0),
    "equal_target_enforced" BOOLEAN NOT NULL DEFAULT true,
    "default_reminder_time" VARCHAR(5) NOT NULL DEFAULT '21:00',
    "reminders_enabled" BOOLEAN NOT NULL DEFAULT true,
    "target_effective_date" VARCHAR(10) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "savings_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "savings_settings_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "savings_settings_savings_group_id_key" ON "savings_settings"("savings_group_id");

-- Target Change Requests
CREATE TABLE "target_change_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_code" VARCHAR(40) NOT NULL,
    "savings_group_id" UUID NOT NULL,
    "proposed_by_member_id" UUID NOT NULL,
    "previous_amount" DECIMAL(14,2) NOT NULL CHECK ("previous_amount" > 0),
    "proposed_amount" DECIMAL(14,2) NOT NULL CHECK ("proposed_amount" > 0),
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "effective_date_pkt" VARCHAR(10),
    "note" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),
    CONSTRAINT "target_change_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "target_change_requests_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "target_change_requests_proposed_by_member_id_fkey" FOREIGN KEY ("proposed_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "target_change_requests_request_code_key" ON "target_change_requests"("request_code");
CREATE INDEX "target_change_requests_savings_group_id_status_idx" ON "target_change_requests"("savings_group_id", "status");

-- Target Change Approvals
CREATE TABLE "target_change_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "target_change_request_id" UUID NOT NULL,
    "approver_member_id" UUID NOT NULL,
    "decision" "ApprovalDecision" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(300),
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "target_change_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "target_change_approvals_target_change_request_id_fkey" FOREIGN KEY ("target_change_request_id") REFERENCES "target_change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "target_change_approvals_approver_member_id_fkey" FOREIGN KEY ("approver_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "target_change_approvals_target_change_request_id_approver_m_key" ON "target_change_approvals"("target_change_request_id", "approver_member_id");

-- Deposits
CREATE TABLE "deposits" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "transaction_code" VARCHAR(40) NOT NULL,
    "savings_group_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL CHECK ("amount" > 0),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "payment_method" "PaymentMethod" NOT NULL,
    "contribution_type" "ContributionType" NOT NULL,
    "entry_kind" "EntryKind" NOT NULL DEFAULT 'REGULAR',
    "original_transaction_code" VARCHAR(40),
    "transaction_reference" VARCHAR(120),
    "receipt_storage_key" VARCHAR(255),
    "receipt_mime_type" VARCHAR(60),
    "note" VARCHAR(400),
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "recorded_date_pkt" VARCHAR(10) NOT NULL,
    "webhook_event_id" VARCHAR(128),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMPTZ(3),
    "rejected_at" TIMESTAMPTZ(3),
    CONSTRAINT "deposits_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deposits_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "deposits_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "deposits_transaction_code_key" ON "deposits"("transaction_code");
CREATE UNIQUE INDEX "deposits_webhook_event_id_key" ON "deposits"("webhook_event_id");
CREATE INDEX "deposits_savings_group_id_status_created_at_idx" ON "deposits"("savings_group_id", "status", "created_at");
CREATE INDEX "deposits_savings_group_id_recorded_date_pkt_status_idx" ON "deposits"("savings_group_id", "recorded_date_pkt", "status");
CREATE INDEX "deposits_member_id_contribution_type_status_idx" ON "deposits"("member_id", "contribution_type", "status");

-- Deposit Approvals
CREATE TABLE "deposit_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "deposit_id" UUID NOT NULL,
    "approver_member_id" UUID NOT NULL,
    "decision" "ApprovalDecision" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(300),
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "deposit_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "deposit_approvals_deposit_id_fkey" FOREIGN KEY ("deposit_id") REFERENCES "deposits"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "deposit_approvals_approver_member_id_fkey" FOREIGN KEY ("approver_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "deposit_approvals_deposit_id_approver_member_id_key" ON "deposit_approvals"("deposit_id", "approver_member_id");
CREATE INDEX "deposit_approvals_approver_member_id_decision_idx" ON "deposit_approvals"("approver_member_id", "decision");

-- Withdrawals
CREATE TABLE "withdrawals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "transaction_code" VARCHAR(40) NOT NULL,
    "savings_group_id" UUID NOT NULL,
    "requested_by_member_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL CHECK ("amount" > 0),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'PKR',
    "payment_method" "PaymentMethod" NOT NULL,
    "entry_kind" "EntryKind" NOT NULL DEFAULT 'REGULAR',
    "original_transaction_code" VARCHAR(40),
    "reason" VARCHAR(400),
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "recorded_date_pkt" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_at" TIMESTAMPTZ(3),
    "rejected_at" TIMESTAMPTZ(3),
    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "withdrawals_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "withdrawals_requested_by_member_id_fkey" FOREIGN KEY ("requested_by_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "withdrawals_transaction_code_key" ON "withdrawals"("transaction_code");
CREATE INDEX "withdrawals_savings_group_id_status_created_at_idx" ON "withdrawals"("savings_group_id", "status", "created_at");
CREATE INDEX "withdrawals_requested_by_member_id_status_idx" ON "withdrawals"("requested_by_member_id", "status");

-- Withdrawal Approvals
CREATE TABLE "withdrawal_approvals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "withdrawal_id" UUID NOT NULL,
    "approver_member_id" UUID NOT NULL,
    "decision" "ApprovalDecision" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(300),
    "decided_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "withdrawal_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "withdrawal_approvals_withdrawal_id_fkey" FOREIGN KEY ("withdrawal_id") REFERENCES "withdrawals"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "withdrawal_approvals_approver_member_id_fkey" FOREIGN KEY ("approver_member_id") REFERENCES "group_members"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "withdrawal_approvals_withdrawal_id_approver_member_id_key" ON "withdrawal_approvals"("withdrawal_id", "approver_member_id");
CREATE INDEX "withdrawal_approvals_approver_member_id_decision_idx" ON "withdrawal_approvals"("approver_member_id", "decision");

-- Reminders
CREATE TABLE "reminders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "savings_group_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "reminder_time" VARCHAR(5) NOT NULL DEFAULT '21:00',
    "timezone" VARCHAR(50) NOT NULL DEFAULT 'Asia/Karachi',
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_sent_date_pkt" VARCHAR(10),
    "last_sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reminders_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "reminders_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "group_members"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "reminders_savings_group_id_member_id_key" ON "reminders"("savings_group_id", "member_id");
CREATE INDEX "reminders_is_enabled_reminder_time_idx" ON "reminders"("is_enabled", "reminder_time");

-- Audit Logs (append-only)
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "savings_group_id" UUID,
    "actor_user_id" UUID,
    "actor_wa_id" VARCHAR(30),
    "action" VARCHAR(80) NOT NULL,
    "entity_type" VARCHAR(60) NOT NULL,
    "entity_id" VARCHAR(80),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_logs_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "audit_logs_savings_group_id_created_at_idx" ON "audit_logs"("savings_group_id", "created_at");
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");

-- Webhook Events (deduplication & audit)
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "provider" VARCHAR(30) NOT NULL DEFAULT 'META_WHATSAPP',
    "provider_event_id" VARCHAR(180) NOT NULL,
    "sender_wa_id" VARCHAR(30),
    "message_type" VARCHAR(40),
    "payload" JSONB NOT NULL,
    "status" "WebhookEventStatus" NOT NULL DEFAULT 'RECEIVED',
    "error_message" VARCHAR(500),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider_event_id");
CREATE INDEX "webhook_events_status_received_at_idx" ON "webhook_events"("status", "received_at");

-- Conversation Sessions (persistent multi-step WhatsApp state)
CREATE TABLE "conversation_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "savings_group_id" UUID NOT NULL,
    "flow" VARCHAR(50) NOT NULL,
    "step" VARCHAR(50) NOT NULL,
    "data" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "conversation_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversation_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "conversation_sessions_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "conversation_sessions_user_id_savings_group_id_key" ON "conversation_sessions"("user_id", "savings_group_id");
CREATE INDEX "conversation_sessions_expires_at_idx" ON "conversation_sessions"("expires_at");

