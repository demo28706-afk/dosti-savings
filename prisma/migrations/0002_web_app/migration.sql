-- Dosti Savings Web Application Additive Migration
-- SAFE: Preserves all 14 existing tables and all existing data. No DROP/TRUNCATE.

-- Additive auth columns on existing users table
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "username" VARCHAR(50),
  ADD COLUMN IF NOT EXISTS "password_hash" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "last_login_at" TIMESTAMPTZ(3);

CREATE UNIQUE INDEX IF NOT EXISTS "users_username_key" ON "users"("username");

-- Additive shared savings goal column on existing savings_settings table
ALTER TABLE "savings_settings"
  ADD COLUMN IF NOT EXISTS "savings_goal_amount" DECIMAL(14,2) CHECK ("savings_goal_amount" IS NULL OR "savings_goal_amount" > 0);

-- Secure opaque web session storage (stores SHA-256 hash of cookie token only)
CREATE TABLE IF NOT EXISTS "web_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "token_hash" VARCHAR(64) NOT NULL,
    "user_id" UUID NOT NULL,
    "user_agent" VARCHAR(255),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "web_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "web_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "web_sessions_token_hash_key" ON "web_sessions"("token_hash");
CREATE INDEX IF NOT EXISTS "web_sessions_user_id_expires_at_idx" ON "web_sessions"("user_id", "expires_at");
CREATE INDEX IF NOT EXISTS "web_sessions_expires_at_idx" ON "web_sessions"("expires_at");

-- In-app notifications for both friends
CREATE TABLE IF NOT EXISTS "web_notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "savings_group_id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "type" VARCHAR(50) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "entity_type" VARCHAR(40),
    "entity_id" VARCHAR(80),
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "web_notifications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "web_notifications_savings_group_id_fkey" FOREIGN KEY ("savings_group_id") REFERENCES "savings_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "web_notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "web_notifications_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "web_notifications_recipient_user_id_is_read_created_at_idx" ON "web_notifications"("recipient_user_id", "is_read", "created_at");
CREATE INDEX IF NOT EXISTS "web_notifications_savings_group_id_created_at_idx" ON "web_notifications"("savings_group_id", "created_at");

