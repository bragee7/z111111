/**
 * adminPoliceStations — ADMIN control for registered police-station accounts.
 *
 * Mounted before `/api/admin` so the specific prefix wins. Every response is
 * stripped of `password_hash`; credentials are only ever written, never read.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const { query, auditLog } = require('../db');
const { authMiddleware, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(authMiddleware);
router.use(requireAdmin);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;

const asText = (value) => (typeof value === 'string' ? value.trim() : '');
const isFiniteNumber = (value) => Number.isFinite(Number(value));

const parseCoord = (value, min, max) => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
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
  erssStationId: row.erss_station_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const stationSelect = `
  SELECT id, station_code, station_name, district, address, latitude, longitude,
         contact_number, email, is_active, erss_station_id, created_at, updated_at
    FROM police_stations
`;

/**
 * Validate a create/update payload.
 * `partial` skips absent fields for PUT; `requirePassword` only on create.
 */
const validatePayload = (body, { partial = false, requirePassword = false } = {}) => {
  const errors = [];
  const out = {};

  const setText = (field, required, max) => {
    if (!Object.prototype.hasOwnProperty.call(body, field)) return;
    const value = asText(body[field]);
    if (!value) {
      if (required) errors.push(`${field} is required`);
      return;
    }
    if (value.length > max) errors.push(`${field} must be at most ${max} characters`);
    out[field] = value;
  };

  setText('stationName', !partial, 160);
  setText('stationCode', !partial, 32);
  setText('district', !partial, 80);
  setText('address', !partial, 400);
  setText('contactNumber', false, 32);
  setText('erssStationId', false, 64);

  if (Object.prototype.hasOwnProperty.call(body, 'email')) {
    const email = asText(body.email).toLowerCase();
    if (!EMAIL_RE.test(email)) errors.push('email must be a valid address');
    else out.email = email;
  } else if (!partial) {
    errors.push('email is required');
  }

  const hasLat = Object.prototype.hasOwnProperty.call(body, 'latitude');
  const hasLng = Object.prototype.hasOwnProperty.call(body, 'longitude');
  if (hasLat !== hasLng && !partial) {
    errors.push('latitude and longitude must be provided together');
  }
  if (hasLat) {
    const lat = parseCoord(body.latitude, -90, 90);
    if (lat === null) errors.push('latitude must be between -90 and 90');
    else out.latitude = lat;
  }
  if (hasLng) {
    const lng = parseCoord(body.longitude, -180, 180);
    if (lng === null) errors.push('longitude must be between -180 and 180');
    else out.longitude = lng;
  }
  if (!partial && out.latitude === undefined) errors.push('latitude is required');
  if (!partial && out.longitude === undefined) errors.push('longitude is required');

  if (!partial) {
    if (!CODE_RE.test(out.stationCode || '')) {
      errors.push('stationCode must be 2-32 characters: letters, digits, underscore or hyphen');
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'password')) {
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8) errors.push('password must be at least 8 characters');
    else out.password = password;
  } else if (requirePassword) {
    errors.push('password is required');
  }

  if (Object.prototype.hasOwnProperty.call(body, 'isActive')) {
    out.isActive = body.isActive === true || body.isActive === 'true';
  }

  return { errors, values: out };
};

// ---------------------------------------------------------------------------
// GET /api/admin/police-stations
// ---------------------------------------------------------------------------
router.get('/', async (req, res) => {
  const search = asText(req.query.search);
  const active = asText(req.query.active).toLowerCase();

  try {
    const params = [];
    const where = [];

    if (search) {
      params.push(`%${search}%`);
      where.push(`(station_name ILIKE $${params.length} OR station_code ILIKE $${params.length} OR district ILIKE $${params.length} OR email ILIKE $${params.length})`);
    }
    if (active === 'true' || active === 'false') {
      params.push(active === 'true');
      where.push(`is_active = $${params.length}`);
    }

    const result = await query(
      `${stationSelect}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY is_active DESC, station_name ASC`,
      params
    );

    const counts = await query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE is_active)::int AS active,
         COUNT(*) FILTER (WHERE NOT is_active)::int AS inactive
       FROM police_stations`
    );

    return res.json({ stations: result.map(mapStation), counts: counts[0] });
  } catch (error) {
    console.error('Admin station list error:', error);
    return res.status(500).json({ error: 'Error fetching stations' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/admin/police-stations/:id
// ---------------------------------------------------------------------------
router.get('/:id', async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid station id' });

  try {
    const result = await query(`${stationSelect} WHERE id = $1`, [id]);
    if (!result[0]) return res.status(404).json({ error: 'Station not found' });
    return res.json({ station: mapStation(result[0]) });
  } catch (error) {
    console.error('Admin station detail error:', error);
    return res.status(500).json({ error: 'Error fetching station' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/admin/police-stations
// ---------------------------------------------------------------------------
router.post('/', async (req, res) => {
  const { errors, values } = validatePayload(req.body || {}, { requirePassword: true });
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });

  try {
    const passwordHash = await bcrypt.hash(values.password, 12);

    const result = await query(
      `INSERT INTO police_stations
         (station_code, station_name, district, address, latitude, longitude,
          contact_number, email, password_hash, is_active, erss_station_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10,true),$11)
       RETURNING id, station_code, station_name, district, address, latitude, longitude,
                 contact_number, email, is_active, erss_station_id, created_at, updated_at`,
      [
        values.stationCode.toUpperCase(),
        values.stationName,
        values.district,
        values.address,
        values.latitude,
        values.longitude,
        values.contactNumber || null,
        values.email,
        passwordHash,
        values.isActive,
        values.erssStationId || null,
      ]
    );

    auditLog(null, null, 'STATION_CREATED', `station=${result[0].id} code=${result[0].station_code}`).catch(() => {});
    return res.status(201).json({ message: 'Station created', station: mapStation(result[0]) });
  } catch (error) {
    if (error.code === '23505') {
      const field = /email/.test(error.detail || '') ? 'email' : 'station code';
      return res.status(409).json({ error: `A station with that ${field} already exists` });
    }
    console.error('Admin station create error:', error);
    return res.status(500).json({ error: 'Error creating station' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/admin/police-stations/:id
// ---------------------------------------------------------------------------
router.put('/:id', async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid station id' });

  const { errors, values } = validatePayload(req.body || {}, { partial: true });
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });

  const columns = {
    stationName: 'station_name',
    stationCode: 'station_code',
    district: 'district',
    address: 'address',
    latitude: 'latitude',
    longitude: 'longitude',
    contactNumber: 'contact_number',
    email: 'email',
    isActive: 'is_active',
    erssStationId: 'erss_station_id',
  };

  const sets = [];
  const params = [];
  Object.entries(columns).forEach(([key, column]) => {
    if (values[key] === undefined) return;
    params.push(key === 'stationCode' ? String(values[key]).toUpperCase() : values[key]);
    sets.push(`${column} = $${params.length}`);
  });

  if (values.password !== undefined) {
    params.push(await bcrypt.hash(values.password, 12));
    sets.push(`password_hash = $${params.length}`);
  }

  if (!sets.length) return res.status(400).json({ error: 'No fields to update' });

  params.push(id);
  sets.push('updated_at = now()');

  try {
    const result = await query(
      `UPDATE police_stations SET ${sets.join(', ')} WHERE id = $${params.length}
       RETURNING id, station_code, station_name, district, address, latitude, longitude,
                 contact_number, email, is_active, erss_station_id, created_at, updated_at`,
      params
    );
    if (!result[0]) return res.status(404).json({ error: 'Station not found' });

    auditLog(null, null, 'STATION_UPDATED', `station=${id}`).catch(() => {});
    return res.json({ message: 'Station updated', station: mapStation(result[0]) });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Station code or email already exists' });
    console.error('Admin station update error:', error);
    return res.status(500).json({ error: 'Error updating station' });
  }
});

// ---------------------------------------------------------------------------
// PUT /api/admin/police-stations/:id/status
// ---------------------------------------------------------------------------
router.put('/:id/status', async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid station id' });

  const raw = req.body && req.body.isActive;
  if (raw !== true && raw !== false && raw !== 'true' && raw !== 'false') {
    return res.status(400).json({ error: 'isActive must be true or false' });
  }
  const isActive = raw === true || raw === 'true';

  try {
    const result = await query(
      `UPDATE police_stations SET is_active = $1, updated_at = now() WHERE id = $2
       RETURNING id, station_code, station_name, district, address, latitude, longitude,
                 contact_number, email, is_active, erss_station_id, created_at, updated_at`,
      [isActive, id]
    );
    if (!result[0]) return res.status(404).json({ error: 'Station not found' });

    auditLog(null, null, isActive ? 'STATION_ACTIVATED' : 'STATION_DEACTIVATED', `station=${id}`).catch(() => {});
    return res.json({ message: isActive ? 'Station activated' : 'Station deactivated', station: mapStation(result[0]) });
  } catch (error) {
    console.error('Admin station status error:', error);
    return res.status(500).json({ error: 'Error updating station status' });
  }
});

// ---------------------------------------------------------------------------
// POST /api/admin/police-stations/:id/reset-password
// ---------------------------------------------------------------------------
router.post('/:id/reset-password', async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid station id' });

  const password = typeof (req.body && req.body.password) === 'string' ? req.body.password : '';
  if (password.length < 8) return res.status(400).json({ error: 'password must be at least 8 characters' });

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query(
      `UPDATE police_stations SET password_hash = $1, updated_at = now() WHERE id = $2 RETURNING id, station_code`,
      [passwordHash, id]
    );
    if (!result[0]) return res.status(404).json({ error: 'Station not found' });

    auditLog(null, null, 'STATION_PASSWORD_RESET', `station=${id}`).catch(() => {});
    return res.json({ message: 'Station password reset' });
  } catch (error) {
    console.error('Admin station password reset error:', error);
    return res.status(500).json({ error: 'Error resetting station password' });
  }
});

module.exports = router;
