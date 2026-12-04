/**
 * registeredStationService — nearest *registered* police station.
 *
 * This is deliberately separate from policeStationService.js (the OSM/Overpass
 * lookup used for the public directory). Only rows in police_stations with
 * is_active = true can receive an SOS, because only they have a login and a
 * dashboard. No coordinates are hardcoded and no cache is used: a station that
 * was deactivated one second ago must not receive the next alert.
 */

const EARTH_RADIUS_KM = 6371;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** True only for real numeric coordinates inside the legal lat/lng ranges. */
function isValidCoordinate(lat, lng) {
  return isFiniteNumber(lat)
    && isFiniteNumber(lng)
    && lat >= -90 && lat <= 90
    && lng >= -180 && lng <= 180;
}

/** Parse strings from the mobile client without accepting "" or "12abc". */
function parseCoordinate(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function toRadians(degrees) {
  return (degrees * Math.PI) / 180;
}

/** Great-circle distance in kilometres (Haversine, R = 6371 km). */
function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function mapStation(row) {
  return {
    id: row.id,
    stationId: row.id,
    stationCode: row.station_code,
    stationName: row.station_name,
    district: row.district,
    address: row.address,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    contactNumber: row.contact_number,
    email: row.email,
    isActive: row.is_active
  };
}

/**
 * Pure selection step: nearest row by Haversine, ties by lowest id.
 * Exported so the deterministic behaviour can be unit-tested without a DB.
 */
function selectNearestStation(rows, lat, lng) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  let best = null;
  for (const row of rows) {
    const stationLat = Number(row.latitude);
    const stationLng = Number(row.longitude);
    if (!isValidCoordinate(stationLat, stationLng)) continue;

    const distanceKm = haversineKm(lat, lng, stationLat, stationLng);
    if (
      best === null
      || distanceKm < best.distanceKm
      || (distanceKm === best.distanceKm && row.id < best.row.id)
    ) {
      best = { row, distanceKm };
    }
  }

  if (!best) return null;
  return {
    station: mapStation(best.row),
    distance_m: Math.round(best.distanceKm * 1000)
  };
}

/**
 * Choose the nearest active station for a coordinate pair.
 *
 * Returns one of:
 *   { status: 'assigned', station, distance_m }
 *   { status: 'unassigned', reason: 'invalid_coordinates' }
 *   { status: 'unassigned', reason: 'no_active_stations' }
 *   { status: 'unassigned', reason: 'lookup_failed', error }
 *
 * Ties are broken by the lowest station id, so the result is deterministic even
 * when two stations share a coordinate.
 */
async function findNearestRegisteredStation(rawLat, rawLng) {
  const lat = parseCoordinate(rawLat);
  const lng = parseCoordinate(rawLng);

  if (!isValidCoordinate(lat, lng)) {
    return { status: 'unassigned', reason: 'invalid_coordinates' };
  }

  let rows;
  try {
    // Lazy require keeps the pure helpers loadable without a DB driver.
    const { query } = require('../db');
    rows = await query(
      `SELECT id, station_code, station_name, district, address,
              latitude, longitude, contact_number, email, is_active
         FROM police_stations
        WHERE is_active = true`
    );
  } catch (error) {
    console.error('Nearest registered station lookup failed:', error.message);
    return { status: 'unassigned', reason: 'lookup_failed', error };
  }

  if (!rows || rows.length === 0) {
    return { status: 'unassigned', reason: 'no_active_stations' };
  }

  const selection = selectNearestStation(rows, lat, lng);
  if (!selection) {
    return { status: 'unassigned', reason: 'no_active_stations' };
  }

  return {
    status: 'assigned',
    station: selection.station,
    distance_m: selection.distance_m
  };
}

module.exports = {
  EARTH_RADIUS_KM,
  isValidCoordinate,
  parseCoordinate,
  haversineKm,
  selectNearestStation,
  findNearestRegisteredStation
};
