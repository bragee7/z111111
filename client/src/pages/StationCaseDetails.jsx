import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { stationAPI, getMediaUrl } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { connectSocket, disconnectSocket, acknowledgeCaseReceived } from '../services/socket';
import MapView from '../components/MapView';

const STATION_STATUSES = ['NEW', 'ACKNOWLEDGED', 'OFFICER_ASSIGNED', 'RESPONDING', 'RESOLVED', 'CLOSED'];
const CLOSURE_REASONS = ['False Alarm', 'Victim Safe', 'Police Intervention', 'Emergency Resolved', 'Duplicate Case', 'Other'];

const formatDate = (timestamp) => {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-US', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
};

const StationCaseDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [caseData, setCaseData] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [closureReason, setClosureReason] = useState('Emergency Resolved');
  const caseIdRef = useRef(id);
  caseIdRef.current = id;

  const fetchCase = useCallback(async () => {
    try {
      const response = await stationAPI.getCase(id);
      setCaseData(response.data.case);
      setNotifications(response.data.notifications || []);
      setStatus(response.data.case?.stationStatus || 'NEW');
      setError('');
      setLoading(false);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load case');
      setLoading(false);
      if (err.response?.status === 401 || err.response?.status === 403) logout();
    }
  }, [id, logout]);

  const fetchTimeline = useCallback(() => {
    stationAPI.getTimeline(id)
      .then((r) => setTimeline(r.data.timeline || []))
      .catch(() => setTimeline([]));
  }, [id]);

  useEffect(() => {
    setLoading(true);
    fetchCase();
    fetchTimeline();
    const interval = setInterval(() => {
      fetchCase();
      fetchTimeline();
    }, 15000);
    return () => clearInterval(interval);
  }, [fetchCase, fetchTimeline]);

  useEffect(() => {
    const token = localStorage.getItem('token');
    const socket = connectSocket(token);
    if (!socket) return undefined;

    const refresh = (payload) => {
      if (payload?.id && String(payload.id) !== String(caseIdRef.current)) return;
      fetchCase();
      fetchTimeline();
    };
    const onNewCase = (payload) => {
      acknowledgeCaseReceived(payload?.sosId || payload?.id);
      refresh(payload);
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
  }, [fetchCase, fetchTimeline]);

  const acknowledge = async () => {
    setBusy(true);
    try {
      await stationAPI.acknowledgeCase(id);
      acknowledgeCaseReceived(id);
      await fetchCase();
      fetchTimeline();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to acknowledge case');
    } finally {
      setBusy(false);
    }
  };

  const submitStatus = async () => {
    setBusy(true);
    try {
      const payload = { stationStatus: status };
      if (status === 'RESOLVED' || status === 'CLOSED') payload.closureReason = closureReason;
      await stationAPI.updateCaseStatus(id, payload);
      await fetchCase();
      fetchTimeline();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update case status');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="animate-spin rounded-full h-16 w-16 border-t-4 border-police-blue"></div>
      </div>
    );
  }

  if (!caseData) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="text-center">
          <p className="text-white text-xl mb-4">{error || 'Case not found for this station'}</p>
          <button
            onClick={() => navigate('/station')}
            className="bg-blue-600 text-white px-6 py-2 rounded-lg hover:bg-blue-700"
          >
            Back to Station Dashboard
          </button>
        </div>
      </div>
    );
  }

  const stationStatus = caseData.stationStatus || 'NEW';
  const acknowledged = Boolean(caseData.stationAcknowledgedAt);
  const ownNotification = notifications.find((n) => n.destination_type === 'POLICE_STATION')
    || notifications.find((n) => n.destination_type === 'CONTROL_CENTER');

  return (
    <div className="min-h-screen bg-gray-900 p-6">
      <div className="max-w-6xl mx-auto">
        <div className="mb-6">
          <button
            onClick={() => navigate('/station')}
            className="text-gray-400 hover:text-white flex items-center space-x-2"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            <span>Back to Station Dashboard</span>
          </button>
        </div>

        {error && (
          <div className="bg-red-900 border border-red-700 text-red-200 px-6 py-4 rounded-lg mb-6">
            {error}
          </div>
        )}

        <div className="bg-gray-800 rounded-2xl overflow-hidden mb-6">
          <div className="p-6 border-b border-gray-700 flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-gray-400 text-sm">Case #{caseData.id}</p>
              <h1 className="text-3xl font-bold text-white mb-1">Emergency Case</h1>
              <p className="text-gray-400">
                {caseData.userName || 'Unknown reporter'}
                {caseData.userEmail ? ` · ${caseData.userEmail}` : ''}
                {caseData.userPhone ? ` · ${caseData.userPhone}` : ''}
              </p>
              <p className="text-gray-500 text-xs mt-2">
                Received {formatDate(caseData.createdAt)}
                {caseData.lastLocationAt ? ` · Last location ${formatDate(caseData.lastLocationAt)}` : ''}
              </p>
            </div>
            <div className="text-right">
              <span className={`inline-block px-4 py-2 rounded-full text-sm font-bold ${
                stationStatus === 'NEW'
                  ? 'bg-red-900 text-red-200 animate-pulse'
                  : stationStatus === 'CLOSED'
                    ? 'bg-gray-700 text-gray-300'
                    : 'bg-blue-900 text-blue-200'
              }`}>
                {stationStatus}
              </span>
              <p className="text-gray-500 text-xs mt-2">
                {acknowledged ? `Acknowledged ${formatDate(caseData.stationAcknowledgedAt)}` : 'Not acknowledged yet'}
              </p>
              {ownNotification && (
                <p className="text-gray-500 text-xs mt-1">
                  Delivery: {ownNotification.delivery_status}
                  {ownNotification.attempts ? ` · ${ownNotification.attempts} attempt(s)` : ''}
                </p>
              )}
            </div>
          </div>

          <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <h3 className="text-lg font-semibold text-white mb-3">Location</h3>
              <MapView
                markers={caseData.latitude && caseData.longitude ? [{
                  lat: Number(caseData.latitude),
                  lng: Number(caseData.longitude),
                  popupHtml: `<b>Case #${caseData.id}</b><br/>${caseData.userEmail || ''}<br/>${formatDate(caseData.lastLocationAt || caseData.createdAt)}`,
                }] : []}
                height="h-64"
                emptyText="No location captured"
              />
              <div className="mt-3 space-y-1 text-sm">
                <p className="text-gray-300">
                  {caseData.latitude}, {caseData.longitude}
                </p>
                {caseData.assignedDistanceM !== null && caseData.assignedDistanceM !== undefined && (
                  <p className="text-gray-400 text-xs">
                    {Number(caseData.assignedDistanceM) >= 1000
                      ? `${(Number(caseData.assignedDistanceM) / 1000).toFixed(1)} km from your station`
                      : `${Math.round(Number(caseData.assignedDistanceM))} m from your station`}
                  </p>
                )}
                {caseData.locationLink && (
                  <a
                    href={caseData.locationLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block text-blue-400 hover:text-blue-300 underline text-sm"
                  >
                    Open in Google Maps
                  </a>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-lg font-semibold text-white mb-3">Respond</h3>
              {!acknowledged && (
                <button
                  type="button"
                  onClick={acknowledge}
                  disabled={busy}
                  className="w-full bg-amber-600 hover:bg-amber-700 disabled:bg-gray-600 text-white px-6 py-3 rounded-lg font-semibold mb-4"
                >
                  {busy ? 'Working…' : 'Acknowledge This Case'}
                </button>
              )}
              <label className="block text-gray-400 text-sm mb-2">Station status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full bg-gray-700 text-white px-3 py-3 rounded-lg mb-3 outline-none focus:ring-2 focus:ring-blue-500"
              >
                {STATION_STATUSES.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
              {(status === 'RESOLVED' || status === 'CLOSED') && (
                <>
                  <label className="block text-gray-400 text-sm mb-2">Closure reason</label>
                  <select
                    value={closureReason}
                    onChange={(e) => setClosureReason(e.target.value)}
                    className="w-full bg-gray-700 text-white px-3 py-3 rounded-lg mb-3 outline-none focus:ring-2 focus:ring-green-500"
                  >
                    {CLOSURE_REASONS.map((reason) => (
                      <option key={reason} value={reason}>{reason}</option>
                    ))}
                  </select>
                </>
              )}
              <button
                type="button"
                onClick={submitStatus}
                disabled={busy || stationStatus === 'CLOSED'}
                className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 text-white px-6 py-3 rounded-lg font-semibold"
              >
                {busy ? 'Saving…' : 'Update Status'}
              </button>
              {stationStatus === 'CLOSED' && (
                <p className="text-gray-500 text-xs mt-2">Closed cases cannot be reopened by the station.</p>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-gray-800 rounded-xl p-6">
            <h3 className="text-xl font-semibold text-white mb-4">Evidence</h3>
            {caseData.videoUrl ? (
              <video src={getMediaUrl(caseData.videoUrl)} controls className="w-full rounded-lg bg-gray-900 mb-3" />
            ) : (
              <p className="text-gray-500 mb-3">No video available</p>
            )}
            {caseData.audioUrl ? (
              <audio src={getMediaUrl(caseData.audioUrl)} controls className="w-full" />
            ) : (
              <p className="text-gray-500">No audio available</p>
            )}
            {caseData.videoSha256 && (
              <p className="text-xs text-gray-500 break-all mt-3">Video SHA-256: {caseData.videoSha256}</p>
            )}
            {caseData.audioSha256 && (
              <p className="text-xs text-gray-500 break-all mt-1">Audio SHA-256: {caseData.audioSha256}</p>
            )}
          </div>

          <div className="bg-gray-800 rounded-xl p-6">
            <h3 className="text-xl font-semibold text-white mb-4">Case Information</h3>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Reporter</span>
                <span className="text-white text-right">{caseData.userName || 'Unknown'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Email</span>
                <span className="text-white text-right break-all">{caseData.userEmail || '—'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Phone</span>
                <span className="text-white text-right">{caseData.userPhone || '—'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Trigger</span>
                <span className="text-white text-right">{caseData.triggerType || 'Manual'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Evidence</span>
                <span className="text-white text-right">{caseData.evidenceStatus || 'none'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Assigned at</span>
                <span className="text-white text-right">{formatDate(caseData.assignedAt)}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-400">Control center status</span>
                <span className="text-white text-right">{caseData.status}</span>
              </div>
              {caseData.closureReason && (
                <div className="flex justify-between gap-4">
                  <span className="text-gray-400">Closure reason</span>
                  <span className="text-white text-right">{caseData.closureReason}</span>
                </div>
              )}
            </div>
            {caseData.notes && (
              <div className="mt-4 pt-4 border-t border-gray-700">
                <p className="text-gray-400 text-sm mb-1">Control-center notes</p>
                <p className="text-gray-200 text-sm whitespace-pre-wrap">{caseData.notes}</p>
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 bg-gray-800 rounded-xl p-6">
          <h3 className="text-xl font-semibold text-white mb-4">Timeline</h3>
          {timeline.length === 0 ? (
            <p className="text-gray-500">No timeline events yet</p>
          ) : (
            <div className="border-l border-gray-700 pl-4 space-y-4">
              {timeline.map((event, index) => (
                <div key={`${event.action}-${index}`}>
                  <p className="text-white font-medium">{event.action}</p>
                  {event.details && <p className="text-gray-400 text-sm">{event.details}</p>}
                  <p className="text-gray-500 text-xs">{formatDate(event.created_at || event.createdAt)}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default StationCaseDetails;
