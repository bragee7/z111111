import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { stationAPI } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { connectSocket, disconnectSocket, acknowledgeCaseReceived } from '../services/socket';
import { useEmergencyAlert } from '../hooks/useEmergencyAlert';
import MapView from '../components/MapView';

const STATION_STATUSES = ['NEW', 'ACKNOWLEDGED', 'OFFICER_ASSIGNED', 'RESPONDING', 'RESOLVED', 'CLOSED'];

const STATUS_STYLE = {
  NEW: 'bg-red-900 text-red-200',
  ACKNOWLEDGED: 'bg-amber-900 text-amber-200',
  OFFICER_ASSIGNED: 'bg-blue-900 text-blue-200',
  RESPONDING: 'bg-indigo-900 text-indigo-200',
  RESOLVED: 'bg-green-900 text-green-200',
  CLOSED: 'bg-gray-700 text-gray-300',
};

const formatDate = (timestamp) => {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const distanceLabel = (metres) => {
  if (metres === null || metres === undefined) return null;
  const value = Number(metres);
  if (!Number.isFinite(value)) return null;
  return value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${Math.round(value)} m`;
};

const StationDashboard = () => {
  const { user, logout } = useAuth();
  const [cases, setCases] = useState([]);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const knownIdsRef = useRef(null);
  const {
    alertActive: newAlert,
    audioReady,
    triggerAlert,
    dismissAlert,
    ensureAudio,
  } = useEmergencyAlert(10000);

  const fetchCases = useCallback(async () => {
    try {
      const response = await stationAPI.getCases(statusFilter ? { status: statusFilter } : {});
      const nextCases = response.data.cases || [];
      const nextIds = new Set(nextCases.map((item) => item.id));
      const knownIds = knownIdsRef.current;
      if (knownIds && nextCases.some((item) => !knownIds.has(item.id))) triggerAlert();
      knownIdsRef.current = nextIds;

      setCases(nextCases);
      setCounts(response.data.counts || {});
      setLastUpdated(new Date());
      setError('');
      setLoading(false);
    } catch (err) {
      setError('Failed to load station cases. Retrying automatically...');
      setLoading(false);
      if (err.response?.status === 401 || err.response?.status === 403) logout();
    }
  }, [statusFilter, triggerAlert, logout]);

  useEffect(() => {
    setLoading(true);
    knownIdsRef.current = null;
    fetchCases();
    const interval = setInterval(fetchCases, 15000);
    return () => clearInterval(interval);
  }, [fetchCases]);

  // Live channel. The station id is inside the JWT; this client never sends it.
  useEffect(() => {
    const token = localStorage.getItem('token');
    const socket = connectSocket(token);
    if (!socket) return undefined;

    const refresh = () => fetchCases();
    const onNewCase = (payload) => {
      acknowledgeCaseReceived(payload?.sosId || payload?.id);
      refresh();
    };

    socket.on('new_case', onNewCase);
    socket.on('case_updated', refresh);
    socket.on('case_acknowledged', refresh);
    socket.on('case_status_changed', refresh);
    socket.on('location_updated', refresh);
    socket.on('sos_assignment_updated', refresh);

    return () => {
      socket.off('new_case', onNewCase);
      socket.off('case_updated', refresh);
      socket.off('case_acknowledged', refresh);
      socket.off('case_status_changed', refresh);
      socket.off('location_updated', refresh);
      socket.off('sos_assignment_updated', refresh);
      disconnectSocket();
    };
  }, [fetchCases]);

  const acknowledge = async (caseItem) => {
    setBusyId(caseItem.id);
    try {
      await stationAPI.acknowledgeCase(caseItem.id);
      acknowledgeCaseReceived(caseItem.id);
      await fetchCases();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to acknowledge case');
    } finally {
      setBusyId(null);
    }
  };

  const advanceStatus = async (caseItem, stationStatus) => {
    setBusyId(caseItem.id);
    try {
      await stationAPI.updateCaseStatus(caseItem.id, { stationStatus });
      await fetchCases();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update case status');
    } finally {
      setBusyId(null);
    }
  };

  const mapMarkers = cases
    .filter((item) => item.latitude && item.longitude)
    .map((item) => ({
      lat: Number(item.latitude),
      lng: Number(item.longitude),
      popupHtml: `<b>${item.stationStatus || 'NEW'} case</b><br/>${item.userEmail || 'Unknown reporter'}<br/>${formatDate(item.capturedAt || item.createdAt)}<br/><span style="color:#9ca3af;font-size:11px">${distanceLabel(item.assignedDistanceM) || ''}</span>`,
    }));

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-police-blue"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 p-6">
      <div className="max-w-7xl mx-auto">
        <div className={`mb-8 p-6 rounded-2xl ${newAlert ? 'alert-flash' : 'bg-gradient-to-r from-blue-900 to-indigo-900'}`}>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-blue-200 text-xs uppercase tracking-widest mb-1">
                {user?.stationCode || 'STATION'} · {user?.district || 'District'}
              </p>
              <h1 className="text-3xl font-bold text-white mb-1">{user?.stationName || 'Police Station'}</h1>
              <p className="text-blue-200 text-sm">
                Cases assigned to this station only
                {lastUpdated ? ` · live check ${lastUpdated.toLocaleTimeString()}` : ''}
              </p>
              {!audioReady && (
                <button
                  type="button"
                  onClick={ensureAudio}
                  className="mt-3 bg-white/15 hover:bg-white/25 text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors"
                >
                  🔔 Enable alarm sound
                </button>
              )}
            </div>
            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-4xl font-bold text-white">{counts.NEW ?? 0}</div>
                <div className="text-blue-200 text-sm">New Cases</div>
              </div>
            </div>
          </div>
        </div>

        {newAlert && (
          <button
            type="button"
            onClick={dismissAlert}
            className="w-full bg-red-600 text-white px-6 py-4 rounded-xl mb-6 animate-bounce text-center text-xl font-bold"
          >
            🚨 NEW CASE ASSIGNED TO YOUR STATION 🚨
            <span className="block text-sm font-normal mt-1">Tap to dismiss</span>
          </button>
        )}

        {error && (
          <div className="bg-red-900 border border-red-700 text-red-200 px-6 py-4 rounded-lg mb-6 flex items-center justify-between">
            <span>{error}</span>
            <button onClick={fetchCases} className="underline">Retry</button>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          {[
            ['NEW', 'New'],
            ['ACKNOWLEDGED', 'Acknowledged'],
            ['RESPONDING', 'Responding'],
            ['RESOLVED', 'Resolved'],
          ].map(([key, label]) => (
            <div key={key} className="bg-gray-800 rounded-xl p-4">
              <div className="text-2xl font-bold text-white">{counts[key] ?? 0}</div>
              <div className="text-gray-400 text-sm">{label}</div>
            </div>
          ))}
        </div>

        <div className="bg-gray-800 rounded-xl mb-6 overflow-hidden">
          <div className="p-6 border-b border-gray-700 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl font-bold text-white">Assigned Cases</h2>
              <p className="text-gray-400 text-sm mt-1">Live location and status for this station</p>
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-gray-700 text-white px-3 py-2 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All statuses</option>
              {STATION_STATUSES.map((status) => (
                <option key={status} value={status}>{status}</option>
              ))}
            </select>
          </div>

          {cases.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-gray-400 text-lg">No cases assigned to this station</p>
              <p className="text-gray-500 text-sm mt-2">This dashboard only shows SOS cases whose nearest registered station is yours.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-700">
              {cases.map((caseItem) => {
                const status = caseItem.stationStatus || 'NEW';
                const acked = Boolean(caseItem.stationAcknowledgedAt);
                const disabled = busyId === caseItem.id;
                return (
                  <div key={caseItem.id} className="p-6 hover:bg-gray-750 transition-colors">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-3">
                          <span className={`px-3 py-1 rounded-full text-xs font-bold ${STATUS_STYLE[status] || STATUS_STYLE.NEW}`}>
                            {status}
                          </span>
                          <Link to={`/station/cases/${caseItem.id}`} className="text-white font-semibold text-lg hover:text-blue-300">
                            Case #{caseItem.id}
                          </Link>
                          {!acked && (
                            <span className="text-[11px] font-semibold bg-red-900 text-red-200 px-2 py-1 rounded-full animate-pulse">
                              NEEDS ACK
                            </span>
                          )}
                        </div>
                        <p className="text-gray-400 text-sm mt-2">
                          {caseItem.userEmail || 'Unknown reporter'}
                          {caseItem.userPhone ? ` · ${caseItem.userPhone}` : ''}
                        </p>
                        <p className="text-gray-500 text-xs mt-1">
                          Received {formatDate(caseItem.createdAt)}
                          {caseItem.lastLocationAt ? ` · location ${formatDate(caseItem.lastLocationAt)}` : ''}
                        </p>
                        <p className="text-gray-400 text-xs mt-1">
                          {caseItem.latitude}, {caseItem.longitude}
                          {distanceLabel(caseItem.assignedDistanceM) ? ` · ${distanceLabel(caseItem.assignedDistanceM)} from station` : ''}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!acked && (
                          <button
                            type="button"
                            onClick={() => acknowledge(caseItem)}
                            disabled={disabled}
                            className="bg-amber-600 hover:bg-amber-700 disabled:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors"
                          >
                            {disabled ? 'Working…' : 'Acknowledge'}
                          </button>
                        )}
                        {status === 'ACKNOWLEDGED' && (
                          <button
                            type="button"
                            onClick={() => advanceStatus(caseItem, 'RESPONDING')}
                            disabled={disabled}
                            className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors"
                          >
                            Responding
                          </button>
                        )}
                        {status === 'RESPONDING' && (
                          <button
                            type="button"
                            onClick={() => advanceStatus(caseItem, 'RESOLVED')}
                            disabled={disabled}
                            className="bg-green-600 hover:bg-green-700 disabled:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors"
                          >
                            Resolve
                          </button>
                        )}
                        <Link
                          to={`/station/cases/${caseItem.id}`}
                          className="bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors"
                        >
                          Open
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="bg-gray-800 rounded-xl overflow-hidden">
          <div className="p-6 border-b border-gray-700">
            <h2 className="text-xl font-bold text-white">Case Locations</h2>
          </div>
          <div className="p-4">
            <MapView markers={mapMarkers} height="h-80" emptyText="No location data for assigned cases" />
          </div>
        </div>
      </div>
    </div>
  );
};

export default StationDashboard;
