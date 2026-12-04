/**
 * stationAuth — authentication for the police-station portal.
 *
 * Station sessions are a separate principal from user sessions. The token
 * carries kind: 'station' and role: 'POLICE_STATION'; authMiddleware rejects it
 * and stationAuth rejects user tokens. The station row is re-read on every
 * request so a deactivated station loses access immediately, not when its
 * 12-hour token happens to expire.
 */

const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');

const JWT_SECRET = config.jwt.secret;
const STATION_TOKEN_TTL = '12h';

function signStationToken(station) {
  return jwt.sign(
    {
      kind: 'station',
      stationId: station.id,
      stationCode: station.station_code,
      role: 'POLICE_STATION'
    },
    JWT_SECRET,
    { expiresIn: STATION_TOKEN_TTL }
  );
}

function extractToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

async function stationAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  if (payload.kind !== 'station' || payload.role !== 'POLICE_STATION') {
    return res.status(403).json({ error: 'Station credentials required' });
  }

  try {
    const rows = await query(
      `SELECT id, station_code, station_name, district, address,
              latitude, longitude, contact_number, email, is_active
         FROM police_stations
        WHERE id = $1`,
      [payload.stationId]
    );

    if (!rows || rows.length === 0 || !rows[0].is_active) {
      return res.status(403).json({ error: 'Station is inactive or no longer exists' });
    }

    req.station = {
      id: rows[0].id,
      stationCode: rows[0].station_code,
      stationName: rows[0].station_name,
      district: rows[0].district,
      address: rows[0].address,
      latitude: Number(rows[0].latitude),
      longitude: Number(rows[0].longitude),
      contactNumber: rows[0].contact_number,
      email: rows[0].email
    };
    return next();
  } catch (error) {
    console.error('Station auth lookup failed:', error.message);
    return res.status(503).json({ error: 'Station authentication temporarily unavailable' });
  }
}

module.exports = { stationAuth, signStationToken, STATION_TOKEN_TTL };
