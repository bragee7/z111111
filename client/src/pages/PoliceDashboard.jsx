import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { sosAPI } from '../services/api';
import { useAuth } from '../context/AuthContext';
import MapView, { policeStationIcon } from '../components/MapView';
import { useEmergencyAlert } from '../hooks/useEmergencyAlert';
import { connectSocket, disconnectSocket, acknowledgeCaseReceived } from '../services/socket';

const PoliceDashboard = () => {
  const { user } = useAuth();
  const [cases, setCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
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
      const response = await sosAPI.getCases();
      const nextCases = response.data.cases || [];
      const nextIds = new Set(nextCases.map((item) => item.id));
      const knownIds = knownIdsRef.current;
      const hasNewPending = knownIds
        && nextCases.some((item) => item.status === 'Pending' && !knownIds.has(item.id));

      knownIdsRef.current = nextIds;
      if (hasNewPending) triggerAlert();

      setCases(nextCases);
      setLastUpdated(new Date());
      setLoading(false);
      setError('');
    } catch (err) {
      setError('Failed to fetch cases. Retrying automatically...');
      setLoading(false);
    }
  }, [triggerAlert]);

  useEffect(() => {
    fetchCases();
    const interval = setInterval(fetchCases, 10000);
    return () => clearInterval(interval);
  }, [fetchCases]);

  // Control-center live channel. Polling above stays as the fallback when the
  // socket cannot connect.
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

  const formatDate = (timestamp) => {
    const date = new Date(timestamp);
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const delayMinutes = (caseItem) => {
    const captured = new Date(caseItem.capturedAt || caseItem.timestamp).getTime();
    const received = new Date(caseItem.receivedAt || caseItem.createdAt || caseItem.timestamp).getTime();
    if (!Number.isFinite(captured) || !Number.isFinite(received)) return 0;
    return Math.max(0, Math.round((received - captured) / 60000));
  };

  const evidenceLabel = (status) => {
    if (status === 'pending') return 'EVIDENCE UPLOADING';
    if (status === 'partial') return 'EVIDENCE PARTIAL';
    if (status === 'failed') return 'EVIDENCE FAILED';
    if (status === 'missing') return 'EVIDENCE MISSING';
    return null;
  };

  const pendingCases = cases.filter(c => c.status === 'Pending');
  const resolvedCases = cases.filter(c => c.status === 'Resolved');

  const mapMarkers = (() => {
    const victim = cases
      .filter(c => c.latitude && c.longitude)
      .map(c => ({
        lat: Number(c.latitude),
        lng: Number(c.longitude),
        popupHtml: `<b>${c.status} Case</b><br/>From: ${c.userEmail || 'Unknown User'}<br/>${formatDate(c.capturedAt || c.timestamp)}${c.syncSource === 'offline_sync' ? ' · offline sync' : ''}${c.locationLink ? `<br/><a href="${c.locationLink}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa">View Location</a>` : ''}`,
      }));
    const stations = cases
      .filter(c => c.nearestPoliceStationLat && c.nearestPoliceStationLng)
      .map(c => ({
        lat: Number(c.nearestPoliceStationLat),
        lng: Number(c.nearestPoliceStationLng),
        icon: policeStationIcon,
        popupHtml: `<b>Nearest Station</b><br/>${c.nearestPoliceStationName || 'Police station'}<br/><span style="color:#9ca3af;font-size:11px">for case ${c.id.slice(0, 8)}${c.nearestPoliceStationDistanceM ? ' \u00B7 ' + (c.nearestPoliceStationDistanceM >= 1000 ? (c.nearestPoliceStationDistanceM/1000).toFixed(1) + ' km' : c.nearestPoliceStationDistanceM + ' m') : ''}</span>`,
      }));
    return [...victim, ...stations];
  })();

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
        <div className={`mb-8 p-6 rounded-2xl ${newAlert ? 'alert-flash' : 'bg-gradient-to-r from-red-900 to-red-800'}`}>
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-4xl font-bold text-white mb-2">Police Control Center</h1>
              <p className="text-gray-300">Welcome, Officer {user?.name}</p>
              <p className="text-gray-400 text-xs mt-2">
                Live updates every 10s
                {lastUpdated ? ` · last checked ${lastUpdated.toLocaleTimeString()}` : ''}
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
            <div className="text-right">
              <div className="text-5xl font-bold text-white">{pendingCases.length}</div>
              <div className="text-gray-300">Active Alerts</div>
            </div>
          </div>
        </div>

        {newAlert && (
          <button
            type="button"
            onClick={dismissAlert}
            className="w-full bg-red-600 text-white px-6 py-4 rounded-xl mb-6 animate-bounce text-center text-xl font-bold"
          >
            🚨 NEW EMERGENCY ALERT RECEIVED! 🚨
            <span className="block text-sm font-normal mt-1">Tap to dismiss</span>
          </button>
        )}

        {error && (
          <div className="bg-red-900 border border-red-700 text-red-200 px-6 py-4 rounded-lg mb-6">
            {error}
            <button onClick={fetchCases} className="ml-4 underline">Retry</button>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
          <div className="bg-gradient-to-br from-red-900 to-red-800 rounded-xl p-6">
            <div className="flex items-center space-x-4">
              <div className="w-12 h-12 bg-red-600 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              </div>
              <div>
                <div className="text-3xl font-bold text-white">{pendingCases.length}</div>
                <div className="text-gray-300">Pending Cases</div>
              </div>
            </div>
          </div>

          <div className="bg-gradient-to-br from-green-900 to-green-800 rounded-xl p-6">
            <div className="flex items-center space-x-4">
              <div className="w-12 h-12 bg-green-600 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <div>
                <div className="text-3xl font-bold text-white">{resolvedCases.length}</div>
                <div className="text-gray-300">Resolved Cases</div>
              </div>
            </div>
          </div>

          <div className="bg-gradient-to-br from-blue-900 to-blue-800 rounded-xl p-6">
            <div className="flex items-center space-x-4">
              <div className="w-12 h-12 bg-blue-600 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
              </div>
              <div>
                <div className="text-3xl font-bold text-white">{cases.length}</div>
                <div className="text-gray-300">Total Cases</div>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-gray-800 rounded-xl mb-8 overflow-hidden">
          <div className="p-6 border-b border-gray-700">
            <h2 className="text-2xl font-bold text-white">Live Emergency Map</h2>
            <p className="text-gray-400 text-sm mt-1">Real-time location of reported emergencies</p>
          </div>
          <div className="p-4">
            <MapView markers={mapMarkers} height="h-96" emptyText="No location data available for cases" />
          </div>
        </div>

        <div className="bg-gray-800 rounded-xl overflow-hidden">
          <div className="p-6 border-b border-gray-700">
            <h2 className="text-2xl font-bold text-white">Emergency Cases</h2>
          </div>

          {cases.length === 0 ? (
            <div className="p-12 text-center">
              <svg className="w-16 h-16 text-gray-600 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <p className="text-gray-400 text-lg">No emergency cases reported</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-700">
              {cases.map((caseItem) => (
                <Link 
                  key={caseItem.id} 
                  to={`/case/${caseItem.id}`}
                  className="case-card block p-6 hover:bg-gray-700 transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-4">
                      <div className={`w-3 h-3 rounded-full ${
                        caseItem.status === 'Pending' ? 'bg-red-500 animate-pulse' : 'bg-green-500'
                      }`}></div>
                      <div>
                        <h3 className="text-white font-semibold text-lg">
                          Emergency Alert
                        </h3>
                        <p className="text-gray-400 text-sm">
                          From: {caseItem.userEmail || 'Unknown User'}
                        </p>
                        <p className="text-gray-500 text-xs mt-1">
                          Reported: {formatDate(caseItem.capturedAt || caseItem.timestamp)}
                        </p>
                        <p className="text-gray-500 text-xs">
                          Received: {formatDate(caseItem.receivedAt || caseItem.createdAt || caseItem.timestamp)}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          {caseItem.syncSource === 'offline_sync' && (
                            <span className="text-[11px] font-semibold bg-amber-900 text-amber-200 px-2 py-1 rounded-full">
                              OFFLINE SYNC
                            </span>
                          )}
                          {delayMinutes(caseItem) >= 1 && (
                            <span className="text-[11px] bg-gray-700 text-gray-300 px-2 py-1 rounded-full">
                              Delayed {delayMinutes(caseItem)}m
                            </span>
                          )}
                          {caseItem.isTest && (
                            <span className="text-[11px] font-semibold bg-purple-900 text-purple-200 px-2 py-1 rounded-full">
                              TEST
                            </span>
                          )}
                          {evidenceLabel(caseItem.evidenceStatus) && (
                            <span className={`text-[11px] font-semibold px-2 py-1 rounded-full ${
                              caseItem.evidenceStatus === 'pending'
                                ? 'bg-blue-900 text-blue-200'
                                : 'bg-red-900 text-red-200'
                            }`}>
                              {evidenceLabel(caseItem.evidenceStatus)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center space-x-4">
                      <span className={`px-4 py-2 rounded-full text-sm font-semibold ${
                        caseItem.status === 'Pending' 
                          ? 'bg-red-900 text-red-200' 
                          : 'bg-green-900 text-green-200'
                      }`}>
                        {caseItem.status}
                      </span>
                      <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </div>
                  </div>
                  
                  {caseItem.locationLink && (
                    <div className="mt-3 flex items-center space-x-2">
                      <svg className="w-4 h-4 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      <a 
                        href={caseItem.locationLink} 
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="text-blue-400 hover:text-blue-300 text-sm underline flex items-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <svg className="w-4 h-4 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                        View Location on Google Maps
                      </a>
                      {caseItem.status === 'Pending' && caseItem.updatedAt !== caseItem.createdAt && (
                        <span className="text-green-400 text-xs flex items-center ml-2">
                          <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse mr-1"></span>
                          LIVE
                        </span>
                      )}
                      {caseItem.closureReason && (
                        <span className="text-xs bg-gray-700 text-gray-300 px-3 py-1 rounded-full ml-2">
                          Closed: {caseItem.closureReason}
                        </span>
                      )}
                    </div>
                  )}
                  {caseItem.nearestPoliceStationName && (
                    <div className="mt-2 flex items-center space-x-2 text-xs text-blue-300">
                      <span>🏛 {caseItem.nearestPoliceStationName}{caseItem.nearestPoliceStationDistanceM != null ? ` \u00B7 ${caseItem.nearestPoliceStationDistanceM >= 1000 ? (caseItem.nearestPoliceStationDistanceM/1000).toFixed(1) + ' km' : caseItem.nearestPoliceStationDistanceM + ' m'} away` : ''}</span>
                    </div>
                  )}

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                    {caseItem.assignmentStatus === 'assigned' && caseItem.assignedStationName ? (
                      <>
                        <span className="bg-blue-950 text-blue-200 px-2 py-1 rounded-full font-semibold">
                          🏛 {caseItem.assignedStationName}
                          {caseItem.assignedStationCode ? ` (${caseItem.assignedStationCode})` : ''}
                          {caseItem.assignedDistanceM != null
                            ? ` · ${caseItem.assignedDistanceM >= 1000
                              ? `${(caseItem.assignedDistanceM / 1000).toFixed(1)} km`
                              : `${caseItem.assignedDistanceM} m`}`
                            : ''}
                        </span>
                        <span className="bg-gray-700 text-gray-200 px-2 py-1 rounded-full">
                          Station case: {caseItem.stationStatus || 'NEW'}
                        </span>
                        <span className={`px-2 py-1 rounded-full font-semibold ${
                          caseItem.stationDeliveryStatus === 'DELIVERED'
                            ? 'bg-green-900 text-green-200'
                            : 'bg-amber-900 text-amber-200'
                        }`}>
                          Station delivery: {caseItem.stationDeliveryStatus || 'PENDING'}
                        </span>
                        <span className={`px-2 py-1 rounded-full font-semibold ${
                          caseItem.stationAcknowledgedAt
                            ? 'bg-green-900 text-green-200'
                            : 'bg-red-900 text-red-200'
                        }`}>
                          Station ack: {caseItem.stationAcknowledgedAt ? 'YES' : 'NO'}
                        </span>
                      </>
                    ) : (
                      <span className="bg-amber-950 text-amber-200 px-2 py-1 rounded-full font-semibold">
                        No registered station assigned — control center only
                      </span>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default PoliceDashboard;
