-- Dual-destination SOS: registered police stations + per-destination notification ledger.
-- Safe to run more than once. Apply before deploying the matching API code:
--   psql "$DATABASE_URL" -f server/sql/migrations/2026-12-04_dual_destination_sos.sql
--
-- Design notes:
-- * police_stations is a separate login principal from users. A station token can
--   never be used against user routes and a user token can never read station cases.
-- * sos_cases keeps its existing status column for backward compatibility. The
--   station-facing lifecycle lives in station_status.
-- * sos_notifications is the delivery/acknowledgement ledger. Delivery is written
--   only when a destination actually receives the event (socket ack or REST read),
--   never merely because an emit was attempted.

CREATE TABLE IF NOT EXISTS police_stations (
  id SERIAL PRIMARY KEY,
  station_code TEXT NOT NULL UNIQUE,
  station_name TEXT NOT NULL,
  district TEXT NOT NULL,
  address TEXT,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  contact_number TEXT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  erss_station_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_police_stations_active ON police_stations(is_active);
CREATE INDEX IF NOT EXISTS idx_police_stations_district ON police_stations(district);

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;

ALTER TABLE sos_cases
  ADD COLUMN IF NOT EXISTS assigned_station_id INTEGER REFERENCES police_stations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assignment_status TEXT NOT NULL DEFAULT 'unassigned',
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS assigned_distance_m INTEGER,
  ADD COLUMN IF NOT EXISTS station_status TEXT NOT NULL DEFAULT 'NEW',
  ADD COLUMN IF NOT EXISTS station_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_location_at TIMESTAMPTZ;

-- Guard the enumerations without assuming the table was empty when this ran.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sos_cases_assignment_status_check'
  ) THEN
    ALTER TABLE sos_cases
      ADD CONSTRAINT sos_cases_assignment_status_check
      CHECK (assignment_status IN ('assigned', 'unassigned'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'sos_cases_station_status_check'
  ) THEN
    ALTER TABLE sos_cases
      ADD CONSTRAINT sos_cases_station_status_check
      CHECK (station_status IN ('NEW', 'ACKNOWLEDGED', 'OFFICER_ASSIGNED', 'RESPONDING', 'RESOLVED', 'CLOSED'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sos_notifications (
  id SERIAL PRIMARY KEY,
  sos_id INTEGER NOT NULL REFERENCES sos_cases(id) ON DELETE CASCADE,
  destination_type TEXT NOT NULL CHECK (destination_type IN ('CONTROL_CENTER', 'POLICE_STATION')),
  -- 0 is the canonical destination id for the control center, so the unique
  -- constraint below is enough to stop duplicate rows on retries.
  destination_id INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (delivery_status IN ('PENDING', 'DELIVERED', 'FAILED')),
  delivered_at TIMESTAMPTZ,
  acknowledged_by TEXT,
  acknowledged_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sos_id, destination_type, destination_id)
);

CREATE INDEX IF NOT EXISTS idx_sos_notifications_sos ON sos_notifications(sos_id);
CREATE INDEX IF NOT EXISTS idx_sos_notifications_dest
  ON sos_notifications(destination_type, destination_id, delivery_status);
CREATE INDEX IF NOT EXISTS idx_sos_cases_assigned_station ON sos_cases(assigned_station_id);
CREATE INDEX IF NOT EXISTS idx_sos_cases_assignment_status ON sos_cases(assignment_status);
CREATE INDEX IF NOT EXISTS idx_sos_cases_station_status ON sos_cases(station_status);

-- Existing rows predate station assignment. Leave them visibly unassigned rather
-- than inventing a station.
UPDATE sos_cases
SET assignment_status = 'unassigned'
WHERE assignment_status IS NULL;
