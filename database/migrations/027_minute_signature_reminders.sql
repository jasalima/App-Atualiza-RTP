-- Recurring reminders to the participants who have not yet signed an ata.
-- Server routes are the only access path (RLS on, no grants to the Data API role).

-- One configuration per project. interval_days counts from the sending of the ata (or from the
-- previous reminder); max_reminders 0 means "until it is signed".
CREATE TABLE minute_reminder_settings (
  project_id uuid PRIMARY KEY REFERENCES projects(id),
  enabled boolean NOT NULL DEFAULT false,
  interval_days int NOT NULL DEFAULT 2 CHECK (interval_days BETWEEN 1 AND 30),
  max_reminders int NOT NULL DEFAULT 0 CHECK (max_reminders BETWEEN 0 AND 30),
  business_days_only boolean NOT NULL DEFAULT true,
  send_email boolean NOT NULL DEFAULT false,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Atas whose reminders the coordination paused (the signature request stays open).
CREATE TABLE signature_reminder_mutes (
  request_id uuid PRIMARY KEY REFERENCES signature_requests(id) ON DELETE CASCADE,
  muted_by text NOT NULL,
  muted_at timestamptz NOT NULL DEFAULT now()
);

-- One consolidated reminder per person, per project, per day (São Paulo calendar): the unique
-- key keeps a repeated or overlapping run from messaging anyone twice. signer_ids are the
-- pending signature slots the message listed; they restart each slot's interval.
CREATE TABLE signature_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  recipient_key text NOT NULL,
  recipient_name text NOT NULL,
  day date NOT NULL,
  request_ids uuid[] NOT NULL,
  signer_ids uuid[] NOT NULL,
  channels text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('sending','sent','skipped','failed')),
  detail text,
  trigger text NOT NULL CHECK (trigger IN ('schedule','manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, recipient_key, day)
);
CREATE INDEX signature_reminders_signers ON signature_reminders USING gin(signer_ids);
CREATE INDEX signature_reminders_project ON signature_reminders(project_id, created_at DESC);

ALTER TABLE minute_reminder_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE signature_reminder_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE signature_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON minute_reminder_settings, signature_reminder_mutes, signature_reminders FROM authenticated;
