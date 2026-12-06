CREATE SCHEMA IF NOT EXISTS "public";

CREATE TABLE "users" (
    "uuid" UUID NOT NULL,
    "username" VARCHAR(255) NOT NULL,
    "display_name" VARCHAR(255) NOT NULL,
    "avatar_path" VARCHAR(255),
    "presence" VARCHAR(16) NOT NULL DEFAULT 'OFFLINE',
    "status_text" VARCHAR(128),
    CONSTRAINT "users_pkey" PRIMARY KEY ("uuid"),
    CONSTRAINT "users_presence_check" CHECK ("presence" IN ('ONLINE', 'OFFLINE', 'AWAY', 'BUSY'))
);

CREATE TABLE "user_credentials" (
    "user_uuid" UUID NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    CONSTRAINT "user_credentials_pkey" PRIMARY KEY ("user_uuid")
);

CREATE TABLE "sessions" (
    "session_id" VARCHAR(255) NOT NULL,
    "user_uuid" UUID NOT NULL,
    "created_at" BIGINT NOT NULL,
    "expires_at" BIGINT NOT NULL,
    CONSTRAINT "sessions_pkey" PRIMARY KEY ("session_id"),
    CONSTRAINT "sessions_time_check" CHECK ("created_at" >= 0 AND "expires_at" > "created_at")
);

CREATE TABLE "chat_rooms" (
    "uuid" UUID NOT NULL,
    "owner_uuid" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "motd" VARCHAR(512) NOT NULL DEFAULT '',
    "avatar_path" VARCHAR(255),
    "created_at" BIGINT NOT NULL,
    "is_public" BOOLEAN NOT NULL,
    "invite_code" VARCHAR(255),
    CONSTRAINT "chat_rooms_pkey" PRIMARY KEY ("uuid"),
    CONSTRAINT "chat_rooms_created_at_check" CHECK ("created_at" >= 0)
);

CREATE TABLE "room_memberships" (
    "room_uuid" UUID NOT NULL,
    "user_uuid" UUID NOT NULL,
    "joined_at" BIGINT NOT NULL,
    "permission_bits" INTEGER NOT NULL,
    "status_bits" INTEGER NOT NULL,
    "is_in_room" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "room_memberships_pkey" PRIMARY KEY ("room_uuid", "user_uuid"),
    CONSTRAINT "room_memberships_joined_at_check" CHECK ("joined_at" >= 0),
    CONSTRAINT "room_memberships_permission_check" CHECK ("permission_bits" BETWEEN 0 AND 255),
    CONSTRAINT "room_memberships_status_check" CHECK ("status_bits" BETWEEN 0 AND 3),
    CONSTRAINT "room_memberships_banned_check" CHECK (("status_bits" & 2) = 0 OR NOT "is_in_room")
);

CREATE TABLE "chat_messages" (
    "chat_message_uuid" UUID NOT NULL,
    "sent_timestamp" BIGINT NOT NULL,
    "sender_uuid" UUID NOT NULL,
    "chat_room_uuid" UUID NOT NULL,
    "content" VARCHAR(4000) NOT NULL DEFAULT '',
    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("chat_message_uuid"),
    CONSTRAINT "chat_messages_sent_timestamp_check" CHECK ("sent_timestamp" >= 0)
);

CREATE TABLE "chat_message_attachments" (
    "chat_message_uuid" UUID NOT NULL,
    "attachment_order" INTEGER NOT NULL,
    "attachment_url" VARCHAR(255) NOT NULL,
    CONSTRAINT "chat_message_attachments_pkey" PRIMARY KEY ("chat_message_uuid", "attachment_order"),
    CONSTRAINT "chat_message_attachments_order_check" CHECK ("attachment_order" >= 0)
);

CREATE TABLE "attachment_assets" (
    "uuid" UUID NOT NULL,
    "file_path" VARCHAR(255) NOT NULL,
    "original_name" VARCHAR(255) NOT NULL,
    "size" BIGINT NOT NULL,
    CONSTRAINT "attachment_assets_pkey" PRIMARY KEY ("uuid"),
    CONSTRAINT "attachment_assets_size_check" CHECK ("size" > 0)
);

CREATE UNIQUE INDEX "users_username_key" ON "users"("username");
CREATE UNIQUE INDEX "chat_rooms_invite_code_key" ON "chat_rooms"("invite_code");
CREATE INDEX "sessions_user_expiry_idx" ON "sessions"("user_uuid", "expires_at");
CREATE INDEX "sessions_expiry_idx" ON "sessions"("expires_at");
CREATE INDEX "chat_rooms_public_listing_idx" ON "chat_rooms"("is_public", "created_at", "uuid");
CREATE INDEX "room_memberships_user_rooms_idx" ON "room_memberships"("user_uuid", "is_in_room", "room_uuid");
CREATE INDEX "room_memberships_room_members_idx" ON "room_memberships"("room_uuid", "is_in_room", "joined_at", "user_uuid");
CREATE INDEX "chat_messages_room_history_idx" ON "chat_messages"("chat_room_uuid", "sent_timestamp", "chat_message_uuid");

ALTER TABLE "user_credentials" ADD CONSTRAINT "user_credentials_user_uuid_fkey" FOREIGN KEY ("user_uuid") REFERENCES "users"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_uuid_fkey" FOREIGN KEY ("user_uuid") REFERENCES "users"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "chat_rooms" ADD CONSTRAINT "chat_rooms_owner_uuid_fkey" FOREIGN KEY ("owner_uuid") REFERENCES "users"("uuid") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "room_memberships" ADD CONSTRAINT "room_memberships_room_uuid_fkey" FOREIGN KEY ("room_uuid") REFERENCES "chat_rooms"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "room_memberships" ADD CONSTRAINT "room_memberships_user_uuid_fkey" FOREIGN KEY ("user_uuid") REFERENCES "users"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_sender_uuid_fkey" FOREIGN KEY ("sender_uuid") REFERENCES "users"("uuid") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_chat_room_uuid_fkey" FOREIGN KEY ("chat_room_uuid") REFERENCES "chat_rooms"("uuid") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "chat_message_attachments" ADD CONSTRAINT "chat_message_attachments_chat_message_uuid_fkey" FOREIGN KEY ("chat_message_uuid") REFERENCES "chat_messages"("chat_message_uuid") ON DELETE CASCADE ON UPDATE CASCADE;
