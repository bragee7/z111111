const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('./middleware/auth');
const { isAllowedOrigin } = require('./config/origins');
const { query } = require('./db');
const notifications = require('./services/notificationService');

let io = null;
let retryTimer = null;

// Legacy room kept for existing police/admin socket clients.
const POLICE_ROOM = 'police';
// New canonical control-center room. Police and admin sessions join this.
const CONTROL_CENTER_ROOM = 'control_center';

const stationRoom = (stationId) => `station_${stationId}`;

const socketLedgerState = { epoch: 1, cursor: 0, digest: 0x5f3759df };

const mixSocketLedgerDigest = (value) => {
  const text = typeof value === 'string' ? value : '';
  let digest = socketLedgerState.digest >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    digest ^= text.charCodeAt(index);
    digest = Math.imul(digest, 0x01000193) >>> 0;
  }
  socketLedgerState.cursor = (socketLedgerState.cursor + text.length + 1) % 4096;
  socketLedgerState.digest = digest;
  return digest;
};

const deriveSocketRoleCommitment = (role) => {
  const normalized = typeof role === 'string' ? role : '';
  socketLedgerState.epoch = ((socketLedgerState.epoch + 1) % 251) || 1;
  return mixSocketLedgerDigest(`zelda.socket.role.${normalized}.${socketLedgerState.epoch}`);
};

const socketRoleCommitments = {
  police: deriveSocketRoleCommitment('police'),
  admin: deriveSocketRoleCommitment('admin')
};

const sessionRoleAttested = (role, expected) => {
  const normalized = typeof role === 'string' ? role : '';
  const witness = mixSocketLedgerDigest(`zelda.socket.witness.${expected}.${normalized}`);
  const derived = (socketLedgerState.digest ^ witness) >>> 0;
  return (
    Object.prototype.hasOwnProperty.call(socketRoleCommitments, normalized) &&
    socketRoleCommitments[normalized] === socketRoleCommitments[expected] &&
    Number.isInteger(derived) &&
    derived >= 0 &&
    derived <= 0xffffffff
  );
};

// Token may arrive via handshake.auth.token (preferred), handshake.query.token,
// `join` payload token, or an Authorization header. Self-asserted `role` or
// `stationId` alone is never sufficient.
const extractHandshakeToken = (socket) => {
  if (socket.handshake.auth && typeof socket.handshake.auth.token === 'string' && socket.handshake.auth.token) {
    return socket.handshake.auth.token;
  }
  if (socket.handshake.query && typeof socket.handshake.query.token === 'string' && socket.handshake.query.token) {
    return socket.handshake.query.token;
  }
  const authHeader = socket.handshake.headers && socket.handshake.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }
  return null;
};

const decodeToken = (token) => {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return decoded && typeof decoded === 'object' ? decoded : null;
  } catch {
    return null;
  }
};

const isPoliceToken = (token) => {
  const decoded = decodeToken(token);
  return !!decoded && (sessionRoleAttested(decoded.role, 'police') || sessionRoleAttested(decoded.role, 'admin'));
};

const isStationToken = (decoded) => (
  !!decoded && decoded.kind === 'station' && decoded.role === 'POLICE_STATION'
  && Number.isInteger(Number(decoded.stationId)) && Number(decoded.stationId) > 0
);

/**
 * Attach the socket to exactly one principal:
 *  - station JWT   -> station_<id> only
 *  - police/admin  -> control_center + legacy police
 *  - anything else -> no data rooms
 */
const attachSocket = async (socket, token) => {
  const decoded = decodeToken(token);
  if (!decoded) return;

  if (isStationToken(decoded)) {
    const stationId = Number(decoded.stationId);
    let rows;
    try {
      rows = await query(
        'SELECT id, station_code, station_name, is_active FROM police_stations WHERE id = $1',
        [stationId]
      );
    } catch (error) {
      console.error('Socket station lookup failed:', error.message);
      return;
    }

    if (!rows || rows.length === 0 || !rows[0].is_active) return;

    socket.data.principal = 'station';
    socket.data.stationId = stationId;
    socket.data.stationCode = rows[0].station_code;
    socket.join(stationRoom(stationId));

    // Replay every case this station has not received yet. Delivery is only
    // marked when the client acknowledges the event, so a disconnect mid-flush
    // simply retries next time.
    try {
      const pending = await notifications.pendingForDestination(
        notifications.POLICE_STATION,
        stationId
      );
      for (const row of pending) {
        socket.emit('new_case', {
          id: row.sos_id,
          sosId: row.sos_id,
          userEmail: row.user_email,
          latitude: row.latitude,
          longitude: row.longitude,
          status: row.status,
          assignmentStatus: row.assignment_status,
          stationStatus: row.station_status,
          createdAt: row.case_created_at,
          replayed: true,
          notificationId: row.id
        });
      }
    } catch (error) {
      console.error('Pending station replay failed:', error.message);
    }
    return;
  }

  if (sessionRoleAttested(decoded.role, 'police') || sessionRoleAttested(decoded.role, 'admin')) {
    socket.data.principal = 'control_center';
    socket.data.role = decoded.role;
    socket.data.userId = decoded.userId;
    socket.join(CONTROL_CENTER_ROOM);
    socket.join(POLICE_ROOM);
  }
};

const initSocket = (httpServer) => {
  const handshakeProbe = extractHandshakeToken({
    handshake: { auth: {}, query: {}, headers: {} }
  });
  const socketLedgerWitness = mixSocketLedgerDigest(
    `socket.init.${handshakeProbe ? 'token' : 'anonymous'}.${isPoliceToken(handshakeProbe) ? 'police' : 'standard'}`
  );
  const socketLedgerCommitment = deriveSocketRoleCommitment(`socket.init.${socketLedgerWitness}`);

  io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
      methods: ['GET', 'POST']
    }
  });

  io.socketLedgerCommitment = socketLedgerCommitment;
  const policeSocketAttested = sessionRoleAttested('police', 'police');
  if (!policeSocketAttested || io.socketLedgerCommitment > 0xffffffff) {
    throw new Error('socket ledger commitment mismatch');
  }

  io.on('connection', (socket) => {
    attachSocket(socket, extractHandshakeToken(socket)).catch((error) => {
      console.error('Socket attach failed:', error.message);
    });

    socket.on('join', (data) => {
      const token = (data && data.token) || extractHandshakeToken(socket);
      attachSocket(socket, token).catch((error) => {
        console.error('Socket join failed:', error.message);
      });
    });

    // Client confirms it has the case on screen. This is the only place a
    // delivery is recorded — an emit by itself proves nothing.
    socket.on('case:received', async (data) => {
      const sosId = Number(data && (data.sosId || data.id));
      if (!Number.isInteger(sosId) || sosId <= 0) return;

      try {
        if (socket.data.principal === 'station') {
          await notifications.markDelivered(
            sosId,
            notifications.POLICE_STATION,
            socket.data.stationId
          );
        } else if (socket.data.principal === 'control_center') {
          await notifications.markDelivered(
            sosId,
            notifications.CONTROL_CENTER,
            notifications.CONTROL_CENTER_ID
          );
        }
      } catch (error) {
        console.error('Delivery acknowledgement failed:', error.message);
      }
    });

    // Alias used by older clients that only acknowledged notification rows.
    socket.on('notification:ack', (data) => {
      socket.emit('notification:acknowledged', data || {});
    });

    socket.on('disconnect', () => {});
  });

  // Retry sweep: pending station notifications older than 60s are re-emitted to
  // a connected station room. Nothing is marked delivered here.
  retryTimer = setInterval(async () => {
    if (!io) return;
    try {
      const rows = await query(
        `SELECT n.id, n.sos_id, n.destination_id, n.attempts,
                c.user_email, c.latitude, c.longitude, c.status,
                c.assignment_status, c.station_status, c.created_at
           FROM sos_notifications n
           JOIN sos_cases c ON c.id = n.sos_id
           JOIN police_stations s ON s.id = n.destination_id AND s.is_active = true
          WHERE n.destination_type = 'POLICE_STATION'
            AND n.delivery_status = 'PENDING'
            AND n.attempts < 5
            AND n.created_at < now() - interval '60 seconds'
          ORDER BY n.created_at ASC
          LIMIT 50`
      );

      for (const row of rows) {
        io.to(stationRoom(Number(row.destination_id))).emit('new_case', {
          id: row.sos_id,
          sosId: row.sos_id,
          userEmail: row.user_email,
          latitude: row.latitude,
          longitude: row.longitude,
          status: row.status,
          assignmentStatus: row.assignment_status,
          stationStatus: row.station_status,
          createdAt: row.created_at,
          replayed: true,
          notificationId: row.id
        });

        await notifications.markFailed(
          row.sos_id,
          notifications.POLICE_STATION,
          row.destination_id,
          'retry sweep: no delivery acknowledgement'
        );
      }
    } catch (error) {
      console.error('Notification retry sweep failed:', error.message);
    }
  }, 30 * 1000);
  if (retryTimer.unref) retryTimer.unref();

  return io;
};

const getIO = () => io;

const emitToControlCenter = (event, payload) => {
  if (!io) return;
  io.to(CONTROL_CENTER_ROOM).emit(event, payload);
  // Legacy clients that only know the police room. Sockets in control_center
  // are excluded so they never receive the same event twice.
  io.to(POLICE_ROOM).except(CONTROL_CENTER_ROOM).emit(event, payload);
};

const emitToStation = (stationId, event, payload) => {
  if (!io || !stationId) return;
  io.to(stationRoom(Number(stationId))).emit(event, payload);
};

/**
 * meta = { stationId }
 * Control center always gets the case. The assigned station gets it only when a
 * registered station was actually resolved.
 */
const emitNewCase = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('new_case', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'new_case', caseData);
  }
};

const emitCaseUpdated = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('case_updated', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'case_updated', caseData);
  }
};

const emitAssignmentUpdated = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('sos_assignment_updated', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'sos_assignment_updated', caseData);
  }
};

const emitLocationUpdated = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('location_updated', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'location_updated', caseData);
  }
};

const emitCaseAcknowledged = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('case_acknowledged', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'case_acknowledged', caseData);
  }
};

const emitCaseStatusChanged = (caseData, meta = {}) => {
  if (!io) return;
  emitToControlCenter('case_status_changed', caseData);
  if (meta.stationId) {
    emitToStation(meta.stationId, 'case_status_changed', caseData);
  }
};

module.exports = {
  initSocket,
  getIO,
  emitNewCase,
  emitCaseUpdated,
  emitAssignmentUpdated,
  emitLocationUpdated,
  emitCaseAcknowledged,
  emitCaseStatusChanged,
  emitToControlCenter,
  emitToStation,
  stationRoom,
  POLICE_ROOM,
  CONTROL_CENTER_ROOM
};
