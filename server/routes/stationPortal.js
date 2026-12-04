/**
 * stationPortal — authenticated dashboard API for a single registered police station.
 *
 * Every route below `/login` is scoped by the station id inside the signed JWT.
 * The station id is never read from the body, query or params: a station can
 * only ever see and change cases whose `assigned_station_id` equals its own.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const { query, auditLog } = require('../db');
const { stationAuth, signStationToken, STATION_TOKEN_TTL } = require('../middleware/stationAuth');
const storage = require('../storage');
const notifications = require('../services/notificationService');
const {
  emitCaseAcknowledged,
  emitCaseStatusChanged,
} = require('../socket');

const router = express.Router();

const STATION_STATUSES = ['NEW', 'ACKNOWLEDGED', 'OFFICER_ASSIGNED', 'RESPONDING', 'RESOLVED', 'CLOSED'];
const ACTIVE_STATION_STATUSES = ['ACKNOWLEDGED', 'OFFICER_ASSIGNED', 'RESPONDING'];
const CLOSED_STATION_STATUSES = ['RESOLVED', 'CLOSED'];
const CLOSURE_REASONS = ['False Alarm', 'Victim Safe', 'Police Intervention', 'Emergency Resolved', 'Duplicate Case', 'Other'];
const DEFAULT_CLOSURE_REASON = 'Emergency Resolved';

const asText = (value) => (typeof value === 'string' ? value.trim() : '');

const parseLimit = (value, fallback = 100) => {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, 200);
};

const mapStation = (row) => ({
  id: row.id,
  stationId: row.id,
  stationCode: row.station_code,
  stationName: row.station_name,
  district: row.district,
  address: row.address,
  latitude: row.latitude === null ? null : Number(row.latitude),
  longitude: row.longitude === null ? null : Number(row.longitude),
  contactNumber: row.contact_number,
  email: row.email,
  isActive: row.is_active,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapCase = async (row) => {
  const evidence = {
    videoUrl: await storage.resolveUrl(row.video_url),
    audioUrl: await storage.resolveUrl(row.audio_url),
  };

  return {
    id: row.id,
    sosId: row.id,
    userId: row.user_id,
    userName: row.user_name || null,
    userEmail: row.user_email,
    userPhone: row.user_phone || null,
    locationLink: row.location_link,
    latitude: row.latitude,
    longitude: row.longitude,
    status: row.status,
    stationStatus: row.station_status,
    assignmentStatus: row.assignment_status,
    assignedStationId: row.assigned_station_id,
    assignedDistanceM: row.assigned_distance_m,
    assignedAt: row.assigned_at,
    stationAcknowledgedAt: row.station_acknowledged_at,
    lastLocationAt: row.last_location_at,
    notes: row.notes,
    priority: row.priority,
    caseType: row.case_type,
    triggerType: row.trigger_type,
    evidenceStatus: row.evidence_status,
    videoUrl: evidence.videoUrl,
    audioUrl: evidence.audioUrl,
    videoSha256: row.video_sha256,
    audioSha256: row.audio_sha256,
    capturedAt: row.captured_at,
    receivedAt: row.received_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closureReason: row.closure_reason,
  };
};

const caseSelect = `
  SELECT c.*, u.name AS user_name, u.phone AS user_phone
    FROM sos_cases c
    LEFT JOIN users u ON u.id = c.user_id
`;

const loadAssignedCase = async (sosId, stationId) => {
  const result = await query(
    `${caseSelect} WHERE c.id = $1 AND c.assigned_station_id = $2`,
    [sosId, stationId]
  );
  return result[0] || null;
};

// ---------------------------------------------------------------------------
// POST /api/police-stations/login — public station credential exchange
// ---------------------------------------------------------------------------
router.post('/login', async (req, res) => {
  const email = asText(req.body && req.body.email).toLowerCase();
  const password = typeof (req.body && req.body.password) === 'string' ? req.body.password : '';

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const result = await query(
      `SELECT id, station_code, station_name, district, address, latitude, longitude,
              contact_number, email, password_hash, is_active, created_at, updated_at
         FROM police_stations
        WHERE lower(email) = $1
        LIMIT 1`,
      [email]
    );
    const station = result[0];

    // Same response for unknown email and wrong password: no account enumeration.
    if (!station) {
      return res.status(401).json({ error: 'Invalid station credentials' });
    }
    if (!station.is_active) {
      return res.status(403).json({ error: 'This station account is inactive' });
    }

    const match = await bcrypt.compare(password, station.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid station credentials' });
    }

    const token = signStationToken(station);

    auditLog(null, null, 'STATION_LOGIN', `station=${station.id} code=${station.station_code}`).catch(() => {});

    return res.json({
      token,
      expiresIn: STATION_TOKEN_TTL,
      station: mapStation(station),
    });
  } catch (error) {
    console.error('Station login error:', error);
    return res.status(503).json({ error: 'Station authentication unavailable' });
  }
});

// Everything below requires a valid, active station principal. The middleware
// is attached per-route so this router can sit in front of the public directory
// router without authenticating `/list`, `/nearby`, etc.

// ---------------------------------------------------------------------------
// GET /api/police-stations/profile
// ---------------------------------------------------------------------------
router.get('/profile', stationAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, station_code, station_name, district, address, latitude, longitude,
              contact_number, email, is_active, created_at, updated_at
         FROM police_stations WHERE id = $1`,
      [req.station.id]
    );
    if (!result[0]) return res.status(404).json({ error: 'Station not found' });
    return res.json({ station: mapStation(result[0]) });
  } catch (error) {
    console.error('Station profile error:', error);
    return res.status(500).json({ error: 'Error fetching station profile' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/police-stations/cases?status=...&limit=...
// Backend-enforced scope: assigned_station_id = JWT station id.
// ---------------------------------------------------------------------------
router.get('/cases', stationAuth, async (req, res) => {
  const limit = parseLimit(req.query.limit);
  const status = asText(req.query.status).toUpperCase();
  const wantsStatus = STATION_STATUSES.includes(status);

  try {
    const params = [req.station.id];
    let filter = '';
    if (wantsStatus) {
      params.push(status);
      filter = ` AND c.station_status = $${params.length}`;
    }
    params.push(limit);

    const result = await query(
      `${caseSelect}
        WHERE c.assigned_station_id = $1${filter}
        ORDER BY c.created_at DESC
        LIMIT $${params.length}`,
      params
    );

    const countsResult = await query(
      `SELECT station_status, COUNT(*)::int AS count
         FROM sos_cases
        WHERE assigned_station_id = $1
        GROUP BY station_status`,
      [req.station.id]
    );

    const counts = STATION_STATUSES.reduce((acc, key) => ({ ...acc, [key]: 0 }), {});
    countsResult.forEach((row) => {
      if (counts[row.station_status] !== undefined) counts[row.station_status] = row.count;
    });
    counts.ALL = Object.values(counts).reduce((sum, n) => sum + n, 0);

    if (result.length) {
      // A station that polls over REST has received these cases just as truly
      // as one that got the socket event; record that before answering.
      await notifications
        .markDeliveredBatch(result.map((row) => row.id), notifications.POLICE_STATION, req.station.id)
        .catch(() => {});
    }

    const cases = await Promise.all(result.map(mapCase));
    return res.json({ cases, counts });
  } catch (error) {
    console.error('Station cases error:', error);
    return res.status(500).json({ error: 'Error fetching station cases' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/police-stations/cases/:sosId
// ---------------------------------------------------------------------------
router.get('/cases/:sosId', stationAuth, async (req, res) => {
  const sosId = Number.parseInt(req.params.sosId, 10);
  if (!Number.isInteger(sosId)) return res.status(400).json({ error: 'Invalid SOS id' });

  try {
    const row = await loadAssignedCase(sosId, req.station.id);
    if (!row) return res.status(404).json({ error: 'Case not found for this station' });

    // REST read counts as delivery, same as the socket event.
    await notifications
      .markDeliveredBatch([sosId], notifications.POLICE_STATION, req.station.id)
      .catch(() => {});

    const notificationRows = await notifications.listForCase(sosId);
    return res.json({
      case: await mapCase(row),
      notifications: notificationRows.filter(
        (n) => n.destination_type === 'POLICE_STATION' && Number(n.destination_id) === req.station.id
      ),
    });
  } catch (error) {
    console.error('Station case detail error:', error);
    return res.status(500).json({ error: 'Error fetching case' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/police-stations/cases/:sosId/acknowledge
// ---------------------------------------------------------------------------
router.put('/cases/:sosId/acknowledge', stationAuth, async (req, res) => {
  const sosId = Number.parseInt(req.params.sosId, 10);
  if (!Number.isInteger(sosId)) return res.status(400).json({ error: 'Invalid SOS id' });

  try {
    const existing = await loadAssignedCase(sosId, req.station.id);
    if (!existing) return res.status(404).json({ error: 'Case not found for this station' });

    const result = await query(
      `UPDATE sos_cases
          SET station_status = CASE WHEN station_status = 'NEW' THEN 'ACKNOWLEDGED' ELSE station_status END,
              station_acknowledged_at = COALESCE(station_acknowledged_at, now()),
              first_response_at = COALESCE(first_response_at, now()),
              status = CASE WHEN status = 'Pending' THEN 'In Progress' ELSE status END,
              updated_at = now()
        WHERE id = $1 AND assigned_station_id = $2
        RETURNING *`,
      [sosId, req.station.id]
    );

    await notifications.acknowledge(
      sosId,
      notifications.POLICE_STATION,
      req.station.id,
      `station:${req.station.id}`
    );

    const row = await loadAssignedCase(sosId, req.station.id);
    const mapped = await mapCase(row);
    emitCaseAcknowledged(mapped, { stationId: req.station.id });
    auditLog(null, sosId, 'STATION_CASE_ACKNOWLEDGED', `station=${req.station.id} code=${req.station.stationCode}`).catch(() => {});

    return res.json({ message: 'Case acknowledged', case: mapped, updated: result.rowCount });
  } catch (error) {
    console.error('Station acknowledge error:', error);
    return res.status(500).json({ error: 'Error acknowledging case' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/police-stations/cases/:sosId/status
// ---------------------------------------------------------------------------
router.put('/cases/:sosId/status', stationAuth, async (req, res) => {
  const sosId = Number.parseInt(req.params.sosId, 10);
  if (!Number.isInteger(sosId)) return res.status(400).json({ error: 'Invalid SOS id' });

  const stationStatus = asText(req.body && req.body.stationStatus).toUpperCase();
  if (!STATION_STATUSES.includes(stationStatus)) {
    return res.status(400).json({ error: `stationStatus must be one of: ${STATION_STATUSES.join(', ')}` });
  }

  const closureReasonInput = asText(req.body && req.body.closureReason);
  const isClosing = CLOSED_STATION_STATUSES.includes(stationStatus);
  if (isClosing && closureReasonInput && !CLOSURE_REASONS.includes(closureReasonInput)) {
    return res.status(400).json({ error: 'Invalid closure reason' });
  }
  const closureReason = isClosing ? (closureReasonInput || DEFAULT_CLOSURE_REASON) : null;

  try {
    const existing = await loadAssignedCase(sosId, req.station.id);
    if (!existing) return res.status(404).json({ error: 'Case not found for this station' });

    if (existing.station_status === 'CLOSED' && stationStatus !== 'CLOSED') {
      return res.status(409).json({ error: 'Closed cases cannot be reopened by the station' });
    }

    const caseStatus = isClosing
      ? 'Resolved'
      : ACTIVE_STATION_STATUSES.includes(stationStatus)
        ? 'In Progress'
        : existing.status;

    const result = await query(
      `UPDATE sos_cases
          SET station_status = $1,
              status = $2,
              closure_reason = CASE WHEN $3::text IS NULL THEN closure_reason ELSE $3 END,
              station_acknowledged_at = CASE
                WHEN $1 IN ('ACKNOWLEDGED','OFFICER_ASSIGNED','RESPONDING','RESOLVED','CLOSED')
                THEN COALESCE(station_acknowledged_at, now())
                ELSE station_acknowledged_at
              END,
              first_response_at = COALESCE(first_response_at, now()),
              updated_at = now()
        WHERE id = $4 AND assigned_station_id = $5
        RETURNING *`,
      [stationStatus, caseStatus, closureReason, sosId, req.station.id]
    );

    if (isClosing) {
      await notifications.markDelivered(sosId, notifications.POLICE_STATION, req.station.id).catch(() => {});
    }

    const row = await loadAssignedCase(sosId, req.station.id);
    const mapped = await mapCase(row);
    emitCaseStatusChanged(mapped, { stationId: req.station.id });
    auditLog(
      null,
      sosId,
      isClosing ? 'STATION_CASE_CLOSED' : 'STATION_CASE_STATUS_CHANGED',
      `station=${req.station.id} status=${stationStatus}${closureReason ? ` reason=${closureReason}` : ''}`
    ).catch(() => {});

    return res.json({ message: 'Case status updated', case: mapped, updated: result.rowCount });
  } catch (error) {
    console.error('Station status error:', error);
    return res.status(500).json({ error: 'Error updating case status' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/police-stations/cases/:sosId/notifications
// ---------------------------------------------------------------------------
router.get('/cases/:sosId/notifications', stationAuth, async (req, res) => {
  const sosId = Number.parseInt(req.params.sosId, 10);
  if (!Number.isInteger(sosId)) return res.status(400).json({ error: 'Invalid SOS id' });

  try {
    const existing = await loadAssignedCase(sosId, req.station.id);
    if (!existing) return res.status(404).json({ error: 'Case not found for this station' });

    const rows = await notifications.listForCase(sosId);
    return res.json({
      notifications: rows.filter(
        (n) => n.destination_type !== 'POLICE_STATION' || Number(n.destination_id) === req.station.id
      ),
    });
  } catch (error) {
    console.error('Station notifications error:', error);
    return res.status(500).json({ error: 'Error fetching notifications' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/police-stations/cases/:sosId/timeline
// ---------------------------------------------------------------------------
router.get('/cases/:sosId/timeline', stationAuth, async (req, res) => {
  const sosId = Number.parseInt(req.params.sosId, 10);
  if (!Number.isInteger(sosId)) return res.status(400).json({ error: 'Invalid SOS id' });

  try {
    const existing = await loadAssignedCase(sosId, req.station.id);
    if (!existing) return res.status(404).json({ error: 'Case not found for this station' });

    const result = await query(
      `SELECT action, details, created_at
         FROM audit_log
        WHERE case_id = $1
        ORDER BY created_at DESC`,
      [sosId]
    );
    return res.json({ timeline: result });
  } catch (error) {
    console.error('Station timeline error:', error);
    return res.status(500).json({ error: 'Error fetching case timeline' });
  }
});

module.exports = router;
module.exports.mapCase = mapCase;
module.exports.mapStation = mapStation;
