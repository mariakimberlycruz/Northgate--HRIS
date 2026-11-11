-- Block 5: notification service (BRS C5). In-app notices, email deliveries, per-user settings and preferences,
-- per-tenant branding and template overrides. Delivery itself runs through the outbox (migration 0002).

CREATE TABLE notification (
  id                 uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenant (id),
  user_id            uuid NOT NULL,
  category           text NOT NULL CHECK (category IN ('workflow')),
  template_key       text NOT NULL,
  title              text NOT NULL,
  body               text NOT NULL,
  -- ids a client needs to open the thing the notice is about; never sensitive values
  data               jsonb NOT NULL DEFAULT '{}',
  urgent             boolean NOT NULL DEFAULT false,
  -- the outbox message that produced it: makes routing idempotent under at-least-once delivery
  source_message_id  uuid,
  read_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_by         uuid,
  deleted_at         timestamptz,
  version            integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX notification_source_uq ON notification (tenant_id, source_message_id, user_id) WHERE source_message_id IS NOT NULL;
CREATE INDEX notification_user_idx ON notification (tenant_id, user_id, id DESC);
CREATE INDEX notification_unread_idx ON notification (tenant_id, user_id) WHERE read_at IS NULL AND deleted_at IS NULL;

-- One row per email to send (a single notice, or a digest of several). The row is the source of truth for status;
-- the outbox message only drives the attempt.
CREATE TABLE notification_delivery (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenant (id),
  user_id          uuid NOT NULL,
  notification_id  uuid,
  kind             text NOT NULL DEFAULT 'single' CHECK (kind IN ('single', 'digest')),
  channel          text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'sent', 'failed', 'skipped', 'digest_pending', 'digested')),
  deliver_after    timestamptz NOT NULL,
  sent_at          timestamptz,
  attempts         integer NOT NULL DEFAULT 0,
  last_error       text,
  -- for items folded into a digest: the digest delivery that carries them
  digest_id        uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_by       uuid,
  deleted_at       timestamptz,
  version          integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, notification_id) REFERENCES notification (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'single' AND notification_id IS NOT NULL) OR (kind = 'digest' AND notification_id IS NULL))
);
CREATE INDEX notification_delivery_user_idx ON notification_delivery (tenant_id, user_id, status);
CREATE INDEX notification_delivery_digest_idx ON notification_delivery (tenant_id, user_id, deliver_after) WHERE status = 'digest_pending';

CREATE TABLE notification_settings (
  id           uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenant (id),
  user_id      uuid NOT NULL,
  quiet_start  text CHECK (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_end    text CHECK (quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone     text NOT NULL DEFAULT 'Asia/Manila',
  digest       text NOT NULL DEFAULT 'off' CHECK (digest IN ('off', 'daily')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_by   uuid,
  deleted_at   timestamptz,
  version      integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  CHECK ((quiet_start IS NULL) = (quiet_end IS NULL)),
  CHECK (quiet_start IS NULL OR quiet_start <> quiet_end)
);

CREATE TABLE notification_preference (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  user_id     uuid NOT NULL,
  category    text NOT NULL CHECK (category IN ('workflow')),
  channel     text NOT NULL CHECK (channel IN ('email')),
  enabled     boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  deleted_at  timestamptz,
  version     integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id),
  UNIQUE (tenant_id, user_id, category, channel)
);

CREATE TABLE tenant_branding (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES tenant (id),
  display_name   text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
  primary_color  text NOT NULL DEFAULT '#1F4E79' CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  footer_text    text CHECK (footer_text IS NULL OR length(footer_text) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_by     uuid,
  deleted_at     timestamptz,
  version        integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);

-- A tenant's own wording for a built-in template. Absent row = the built-in text.
CREATE TABLE notification_template (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenant (id),
  key         text NOT NULL,
  subject     text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 5000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_by  uuid,
  deleted_at  timestamptz,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification', 'notification_delivery', 'notification_settings', 'notification_preference', 'tenant_branding', 'notification_template'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO northgate_app USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON notification, notification_delivery, notification_settings, notification_preference,
  tenant_branding, notification_template TO northgate_app;
