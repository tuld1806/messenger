CREATE SCHEMA IF NOT EXISTS cloud_extensions;
CREATE TABLE cloud_extensions.uploads (
 id uuid PRIMARY KEY,
 scope varchar(80) NOT NULL CHECK (scope ~ '^[a-z0-9_-]{1,80}$'),
 owner_id uuid NOT NULL REFERENCES public.users(uuid) ON DELETE CASCADE,
 room_id uuid NOT NULL REFERENCES public.chat_rooms(uuid) ON DELETE CASCADE,
 staging_key varchar(255) NOT NULL UNIQUE,
 object_key varchar(255) NOT NULL UNIQUE,
 original_name varchar(255) NOT NULL,
 expected_size bigint NOT NULL CHECK (expected_size BETWEEN 1 AND 5242880),
 actual_size bigint CHECK (actual_size BETWEEN 1 AND 5242880),
 etag varchar(255),media_type varchar(255),
 state varchar(16) NOT NULL CHECK (state IN ('ISSUED','READY','ATTACHED','EXPIRED')),
 expires_at bigint NOT NULL,
 attached_message_id uuid REFERENCES public.chat_messages(chat_message_uuid) ON DELETE SET NULL,
 created_at bigint NOT NULL, completed_at bigint
);
CREATE INDEX uploads_expiry_idx ON cloud_extensions.uploads(scope,state,expires_at);
CREATE INDEX uploads_owner_room_idx ON cloud_extensions.uploads(scope,owner_id,room_id);
