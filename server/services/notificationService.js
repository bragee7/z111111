/**
 * notificationService — per-destination delivery and acknowledgement ledger.
 *
 * Two independent facts are tracked for every SOS:
 *   delivery_status  — did the destination actually receive the case?
 *   acknowledged_at  — did a human at that destination accept responsibility?
 *
 * A socket emit alone is not delivery. markDelivered() is called only after a
 * client acknowledges the event over Socket.IO or reads the case over REST.
 * That is what lets the control center truthfully show "station notified: YES".
 */

const { query } = require('../db');

const CONTROL_CENTER = 'CONTROL_CENTER';
const POLICE_STATION = 'POLICE_STATION';
const CONTROL_CENTER_ID = 0;

function normalizeDestination(type, id) {
  if (type === CONTROL_CENTER) return { type, id: CONTROL_CENTER_ID };
  return { type, id: Number(id) };
}

/**
 * Create both ledger rows for a case. Idempotent: a retry hits the unique
 * constraint and returns the existing rows instead of duplicating them.
 */
async function ensureNotifications(sosId, stationId) {
  const rows = [];

  const control = await query(
    `INSERT INTO sos_notifications (sos_id, destination_type, destination_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (sos_id, destination_type, destination_id) DO UPDATE
       SET updated_at = now()
     RETURNING *`,
    [sosId, CONTROL_CENTER, CONTROL_CENTER_ID]
  );
  if (control[0]) rows.push(control[0]);

  if (Number.isInteger(Number(stationId)) && Number(stationId) > 0) {
    const station = await query(
      `INSERT INTO sos_notifications (sos_id, destination_type, destination_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (sos_id, destination_type, destination_id) DO UPDATE
         SET updated_at = now()
       RETURNING *`,
      [sosId, POLICE_STATION, Number(stationId)]
    );
    if (station[0]) rows.push(station[0]);
  }

  return rows;
}

/** Record that a destination actually received the case. */
async function markDelivered(sosId, destinationType, destinationId) {
  const dest = normalizeDestination(destinationType, destinationId);
  const rows = await query(
    `UPDATE sos_notifications
        SET delivery_status = 'DELIVERED',
            delivered_at = COALESCE(delivered_at, now()),
            attempts = attempts + 1,
            last_attempt_at = now(),
            last_error = NULL,
            updated_at = now()
      WHERE sos_id = $1
        AND destination_type = $2
        AND destination_id = $3
      RETURNING *`,
    [sosId, dest.type, dest.id]
  );
  return rows[0] || null;
}

/**
 * Mark a batch of cases delivered to one destination, used when a client reads
 * them over REST instead of receiving the socket event. The `delivery_status`
 * guard keeps a polling dashboard from rewriting the same row every cycle, so
 * `attempts` stays a count of real attempts rather than page loads.
 */
async function markDeliveredBatch(sosIds, destinationType, destinationId) {
  const ids = (Array.isArray(sosIds) ? sosIds : [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return [];

  const dest = normalizeDestination(destinationType, destinationId);
  return query(
    `UPDATE sos_notifications
        SET delivery_status = 'DELIVERED',
            delivered_at = COALESCE(delivered_at, now()),
            attempts = attempts + 1,
            last_attempt_at = now(),
            last_error = NULL,
            updated_at = now()
      WHERE sos_id = ANY($1::int[])
        AND destination_type = $2
        AND destination_id = $3
        AND delivery_status <> 'DELIVERED'
      RETURNING *`,
    [ids, dest.type, dest.id]
  );
}

/** Record a failed delivery attempt without losing PENDING state. */
async function markFailed(sosId, destinationType, destinationId, error) {
  const dest = normalizeDestination(destinationType, destinationId);
  const rows = await query(
    `UPDATE sos_notifications
        SET delivery_status = CASE
              WHEN delivery_status = 'DELIVERED' THEN 'DELIVERED'
              ELSE 'PENDING'
            END,
            attempts = attempts + 1,
            last_attempt_at = now(),
            last_error = $4,
            updated_at = now()
      WHERE sos_id = $1
        AND destination_type = $2
        AND destination_id = $3
      RETURNING *`,
    [sosId, dest.type, dest.id, String(error || 'delivery failed').slice(0, 500)]
  );
  return rows[0] || null;
}

/**
 * Acknowledge at one destination. An acknowledgement implies the case reached
 * that destination, so delivery is promoted to DELIVERED at the same time.
 * The other destination's row is untouched.
 */
async function acknowledge(sosId, destinationType, destinationId, acknowledgedBy) {
  const dest = normalizeDestination(destinationType, destinationId);
  const rows = await query(
    `UPDATE sos_notifications
        SET delivery_status = 'DELIVERED',
            delivered_at = COALESCE(delivered_at, now()),
            acknowledged_by = $4,
            acknowledged_at = COALESCE(acknowledged_at, now()),
            updated_at = now()
      WHERE sos_id = $1
        AND destination_type = $2
        AND destination_id = $3
      RETURNING *`,
    [sosId, dest.type, dest.id, String(acknowledgedBy || '').slice(0, 200)]
  );
  return rows[0] || null;
}

async function listForCase(sosId) {
  return query(
    `SELECT * FROM sos_notifications
      WHERE sos_id = $1
      ORDER BY destination_type, destination_id`,
    [sosId]
  );
}

/**
 * Undelivered rows for a destination, used when a station reconnects.
 * FAILED is included so a transient emit failure is replayed, not stranded;
 * the retry sweep caps attempts so a permanently dead station cannot loop.
 */
async function pendingForDestination(destinationType, destinationId) {
  const dest = normalizeDestination(destinationType, destinationId);
  return query(
    `SELECT n.*, c.user_email, u.name AS user_name, u.phone AS user_phone,
            c.latitude, c.longitude, c.status, c.notes, c.trigger_type,
            c.assignment_status, c.station_status, c.created_at AS case_created_at
       FROM sos_notifications n
       JOIN sos_cases c ON c.id = n.sos_id
       LEFT JOIN users u ON u.id = c.user_id
      WHERE n.destination_type = $1
        AND n.destination_id = $2
        AND n.delivery_status <> 'DELIVERED'
        AND n.attempts < 5
      ORDER BY n.created_at ASC
      LIMIT 100`,
    [dest.type, dest.id]
  );
}

module.exports = {
  CONTROL_CENTER,
  POLICE_STATION,
  CONTROL_CENTER_ID,
  ensureNotifications,
  markDelivered,
  markDeliveredBatch,
  markFailed,
  acknowledge,
  listForCase,
  pendingForDestination
};
