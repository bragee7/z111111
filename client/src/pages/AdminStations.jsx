import { useCallback, useEffect, useState } from 'react';
import { adminAPI } from '../services/api';

const EMPTY_FORM = {
  stationName: '',
  stationCode: '',
  district: '',
  address: '',
  latitude: '',
  longitude: '',
  contactNumber: '',
  email: '',
  password: '',
  isActive: true,
};

const toForm = (station) => ({
  stationName: station.stationName || '',
  stationCode: station.stationCode || '',
  district: station.district || '',
  address: station.address || '',
  latitude: station.latitude ?? '',
  longitude: station.longitude ?? '',
  contactNumber: station.contactNumber || '',
  email: station.email || '',
  password: '',
  isActive: station.isActive !== false,
});

const AdminStations = () => {
  const [stations, setStations] = useState([]);
  const [counts, setCounts] = useState({ total: 0, active: 0, inactive: 0 });
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState(null); // { mode: 'create'|'edit', station?, form }
  const [saving, setSaving] = useState(false);

  const fetchStations = useCallback(async () => {
    try {
      const response = await adminAPI.getPoliceStations(search ? { search } : {});
      setStations(response.data.stations || []);
      setCounts(response.data.counts || { total: 0, active: 0, inactive: 0 });
      setError('');
      setLoading(false);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to load police stations');
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    const timer = setTimeout(fetchStations, 250);
    return () => clearTimeout(timer);
  }, [fetchStations]);

  const openCreate = () => {
    setNotice('');
    setModal({ mode: 'create', form: { ...EMPTY_FORM } });
  };

  const openEdit = (station) => {
    setNotice('');
    setModal({ mode: 'edit', station, form: toForm(station) });
  };

  const setField = (field, value) => {
    setModal((current) => ({ ...current, form: { ...current.form, [field]: value } }));
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const { form, mode, station } = modal;
      if (mode === 'create') {
        await adminAPI.createPoliceStation({
          ...form,
          latitude: Number(form.latitude),
          longitude: Number(form.longitude),
        });
        setNotice('Station created');
      } else {
        const payload = {
          stationName: form.stationName,
          stationCode: form.stationCode,
          district: form.district,
          address: form.address,
          latitude: Number(form.latitude),
          longitude: Number(form.longitude),
          contactNumber: form.contactNumber,
          email: form.email,
          isActive: form.isActive,
        };
        if (form.password) payload.password = form.password;
        await adminAPI.updatePoliceStation(station.id, payload);
        setNotice('Station updated');
      }
      setModal(null);
      await fetchStations();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save station');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (station) => {
    setError('');
    try {
      await adminAPI.setPoliceStationStatus(station.id, !station.isActive);
      setNotice(`${station.stationName} ${station.isActive ? 'deactivated' : 'activated'}`);
      await fetchStations();
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to change station status');
    }
  };

  const resetPassword = async (station) => {
    const password = window.prompt(`New password for ${station.stationName} (minimum 8 characters):`);
    if (!password) return;
    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    setError('');
    try {
      await adminAPI.resetPoliceStationPassword(station.id, password);
      setNotice(`Password reset for ${station.stationName}`);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to reset password');
    }
  };

  const field = (label, key, options = {}) => (
    <label className="block">
      <span className="block text-sm text-gray-400 mb-1">{label}</span>
      <input
        type={options.type || 'text'}
        value={modal.form[key]}
        onChange={(e) => setField(key, e.target.value)}
        required={options.required}
        min={options.min}
        max={options.max}
        step={options.step}
        placeholder={options.placeholder}
        className="w-full bg-gray-700 text-white placeholder-gray-500 px-3 py-2 rounded-lg outline-none focus:ring-2 focus:ring-purple-500"
      />
    </label>
  );

  return (
    <div className="min-h-screen bg-gray-900 p-6">
      <div className="max-w-7xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-3xl font-bold text-white">Police Stations</h1>
            <p className="text-gray-400 mt-1">
              Registered stations are the only principals eligible for automatic SOS assignment.
            </p>
          </div>
          <button
            type="button"
            onClick={openCreate}
            className="bg-purple-600 hover:bg-purple-700 text-white px-5 py-2 rounded-lg font-semibold"
          >
            + Register Station
          </button>
        </div>

        {notice && (
          <div className="bg-green-900 border border-green-700 text-green-200 px-5 py-3 rounded-lg mb-4 flex justify-between">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="underline">Dismiss</button>
          </div>
        )}
        {error && (
          <div className="bg-red-900 border border-red-700 text-red-200 px-5 py-3 rounded-lg mb-4 flex justify-between">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} className="underline">Dismiss</button>
          </div>
        )}

        <div className="grid grid-cols-3 gap-4 mb-6">
          <div className="bg-gray-800 rounded-xl p-4">
            <div className="text-2xl font-bold text-white">{counts.total ?? 0}</div>
            <div className="text-gray-400 text-sm">Total</div>
          </div>
          <div className="bg-gray-800 rounded-xl p-4">
            <div className="text-2xl font-bold text-green-400">{counts.active ?? 0}</div>
            <div className="text-gray-400 text-sm">Active</div>
          </div>
          <div className="bg-gray-800 rounded-xl p-4">
            <div className="text-2xl font-bold text-gray-400">{counts.inactive ?? 0}</div>
            <div className="text-gray-400 text-sm">Inactive</div>
          </div>
        </div>

        <div className="bg-gray-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-gray-700">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, code, district or email"
              className="w-full bg-gray-700 text-white placeholder-gray-500 px-4 py-2 rounded-lg outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>

          {loading ? (
            <div className="p-12 text-center text-gray-400">Loading stations…</div>
          ) : stations.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-gray-400 text-lg">No police stations registered</p>
              <p className="text-gray-500 text-sm mt-2">
                Until a station is registered, SOS cases are delivered to the control center only.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-750 text-gray-400">
                  <tr>
                    <th className="text-left px-4 py-3">Station</th>
                    <th className="text-left px-4 py-3">District</th>
                    <th className="text-left px-4 py-3">Coordinates</th>
                    <th className="text-left px-4 py-3">Contact</th>
                    <th className="text-left px-4 py-3">Status</th>
                    <th className="text-right px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {stations.map((station) => (
                    <tr key={station.id} className="hover:bg-gray-750">
                      <td className="px-4 py-3">
                        <p className="text-white font-semibold">{station.stationName}</p>
                        <p className="text-gray-500 text-xs">{station.stationCode} · ID {station.id}</p>
                      </td>
                      <td className="px-4 py-3 text-gray-300">{station.district}</td>
                      <td className="px-4 py-3 text-gray-300">
                        {station.latitude}, {station.longitude}
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-gray-300">{station.email}</p>
                        <p className="text-gray-500 text-xs">{station.contactNumber || '—'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-1 rounded-full text-xs font-semibold ${
                          station.isActive ? 'bg-green-900 text-green-200' : 'bg-gray-700 text-gray-300'
                        }`}>
                          {station.isActive ? 'ACTIVE' : 'INACTIVE'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openEdit(station)}
                            className="bg-gray-700 hover:bg-gray-600 text-white px-3 py-1.5 rounded-lg text-xs font-semibold"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleActive(station)}
                            className="bg-blue-700 hover:bg-blue-600 text-white px-3 py-1.5 rounded-lg text-xs font-semibold"
                          >
                            {station.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => resetPassword(station)}
                            className="bg-amber-700 hover:bg-amber-600 text-white px-3 py-1.5 rounded-lg text-xs font-semibold"
                          >
                            Reset password
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {modal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 p-4 flex items-center justify-center overflow-y-auto"
          onClick={() => setModal(null)}
        >
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="bg-gray-800 border border-gray-700 rounded-xl p-6 max-w-2xl w-full my-8"
          >
            <h2 className="text-xl font-bold text-white mb-4">
              {modal.mode === 'create' ? 'Register Police Station' : `Edit ${modal.station.stationName}`}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {field('Station name', 'stationName', { required: true })}
              {field('Station code', 'stationCode', { required: true, placeholder: 'e.g. CHN-001' })}
              {field('District', 'district', { required: true })}
              {field('Contact number', 'contactNumber')}
              <label className="block md:col-span-2">
                <span className="block text-sm text-gray-400 mb-1">Address</span>
                <textarea
                  value={modal.form.address}
                  onChange={(e) => setField('address', e.target.value)}
                  required
                  rows={2}
                  className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg outline-none focus:ring-2 focus:ring-purple-500"
                />
              </label>
              {field('Latitude', 'latitude', { required: true, type: 'number', min: -90, max: 90, step: 'any' })}
              {field('Longitude', 'longitude', { required: true, type: 'number', min: -180, max: 180, step: 'any' })}
              {field('Email', 'email', { required: true, type: 'email' })}
              {field(modal.mode === 'create' ? 'Password' : 'New password (optional)', 'password', {
                required: modal.mode === 'create',
                type: 'password',
              })}
            </div>
            <label className="flex items-center gap-2 mt-4 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={modal.form.isActive}
                onChange={(e) => setField('isActive', e.target.checked)}
                className="h-4 w-4"
              />
              Active — eligible for automatic SOS assignment
            </label>
            <div className="flex gap-3 mt-6">
              <button
                type="submit"
                disabled={saving}
                className="flex-1 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-600 text-white px-4 py-2 rounded-lg font-semibold"
              >
                {saving ? 'Saving…' : 'Save Station'}
              </button>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="flex-1 bg-gray-600 hover:bg-gray-700 text-white px-4 py-2 rounded-lg font-semibold"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default AdminStations;
