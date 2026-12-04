import { io } from 'socket.io-client';

/**
 * One socket per browser tab, bound to whichever principal is signed in.
 * The token is sent in the handshake; the server derives the room from it and
 * never trusts a client-supplied station id. Reconnection is automatic, which
 * is what makes the pending-notification replay path work.
 */
let socket = null;
let boundToken = null;

export const connectSocket = (token) => {
  if (!token) return null;
  if (socket && boundToken === token) {
    if (!socket.connected) socket.connect();
    return socket;
  }
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  boundToken = token;
  socket = io({
    path: '/socket.io',
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 15000,
    randomizationFactor: 0.4,
  });
  return socket;
};

export const getSocket = () => socket;

export const disconnectSocket = () => {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  boundToken = null;
};

/** Confirm the case actually reached this destination (delivery ledger). */
export const acknowledgeCaseReceived = (sosId) => {
  if (!socket || !sosId) return;
  socket.emit('case:received', { sosId: Number(sosId) });
};

export default { connectSocket, getSocket, disconnectSocket, acknowledgeCaseReceived };
