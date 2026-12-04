import axios from 'axios';

const API_URL = '/api';
const MEDIA_URL = '';

const api = axios.create({
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json'
  }
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export const authAPI = {
  register: (data) => api.post('/auth/register', data),
  login: (data) => api.post('/auth/login', data),
  verifyOTP: (data) => api.post('/auth/verify-otp', data),
  resendOTP: (data) => api.post('/auth/resend-otp', data),
  getMe: () => api.get('/auth/me'),
  updateMe: (data) => api.put('/auth/me', data),
  exportMe: () => api.get('/auth/me/export')
};

export const sosAPI = {
  createCase: (formData) => api.post('/sos', formData, {
    headers: {
      'Content-Type': 'multipart/form-data'
    }
  }),
  getCases: () => api.get('/sos'),
  getCase: (id) => api.get(`/sos/${id}`),
  getCaseTimeline: (id) => api.get(`/sos/${id}/timeline`),
  getCaseNotifications: (id) => api.get(`/sos/${id}/notifications`),
  acknowledgeCase: (id) => api.put(`/sos/${id}/acknowledge`),
  updateCase: (id, data) => api.put(`/sos/${id}`, data),
  updateLocation: (id, data) => api.put(`/sos/${id}/location`, data)
};

/**
 * Station portal API. The station identity comes from the signed JWT, never
 * from a path or query parameter, so these calls cannot be pointed at another
 * station's cases.
 */
export const stationAPI = {
  // Bare axios: a failed station login must not trip the user-session 401
  // interceptor that clears localStorage and redirects.
  login: (data) => axios.post('/api/police-stations/login', data),
  getProfile: () => api.get('/police-stations/profile'),
  getCases: (params = {}) => api.get('/police-stations/cases', { params }),
  getCase: (id) => api.get(`/police-stations/cases/${id}`),
  acknowledgeCase: (id) => api.put(`/police-stations/cases/${id}/acknowledge`),
  updateCaseStatus: (id, data) => api.put(`/police-stations/cases/${id}/status`, data),
  getNotifications: (id) => api.get(`/police-stations/cases/${id}/notifications`),
  getTimeline: (id) => api.get(`/police-stations/cases/${id}/timeline`)
};

export const contactsAPI = {
  getContacts: () => api.get('/contacts'),
  addContact: (data) => api.post('/contacts', data),
  updateContact: (id, data) => api.put(`/contacts/${id}`, data),
  deleteContact: (id) => api.delete(`/contacts/${id}`)
};

export const adminAPI = {
  getOverview: () => api.get('/admin/stats/overview'),
  getRegistrations: (days = 30) => api.get(`/admin/stats/registrations?days=${days}`),
  getCasesByDay: (days = 30) => api.get(`/admin/stats/cases-by-day?days=${days}`),
  getResponseTimes: () => api.get('/admin/stats/response-times'),
  getOfficerKpis: () => api.get('/admin/stats/officer-kpis'),
  getStatusDistribution: () => api.get('/admin/stats/status-distribution'),
  getSeries: (period = 'week') => api.get(`/admin/stats/series?period=${period}`),
  getGeo: () => api.get('/admin/stats/geo'),
  getCasesByUser: () => api.get('/admin/stats/cases-by-user'),
  getUsers: (params = {}) => api.get('/admin/users', { params }),
  createUser: (data) => api.post('/admin/users', data),
  deleteUser: (id) => api.delete(`/admin/users/${id}`),
  getCases: (params = {}) => api.get('/admin/cases', { params }),
  getCase: (id) => api.get(`/admin/cases/${id}`),
  updateCase: (id, data) => api.put(`/admin/cases/${id}`, data),
  getContacts: (params = {}) => api.get('/admin/contacts', { params }),
  createContact: (data) => api.post('/admin/contacts', data),
  updateContact: (id, data) => api.put(`/admin/contacts/${id}`, data),
  deleteContact: (id) => api.delete(`/admin/contacts/${id}`),
  getAuditLog: (params = {}) => api.get('/admin/audit-log', { params }),
  getPoliceStations: (params = {}) => api.get('/admin/police-stations', { params }),
  getPoliceStation: (id) => api.get(`/admin/police-stations/${id}`),
  createPoliceStation: (data) => api.post('/admin/police-stations', data),
  updatePoliceStation: (id, data) => api.put(`/admin/police-stations/${id}`, data),
  setPoliceStationStatus: (id, isActive) => api.put(`/admin/police-stations/${id}/status`, { isActive }),
  resetPoliceStationPassword: (id, password) => api.post(`/admin/police-stations/${id}/reset-password`, { password })
};

export const getMediaUrl = (path) => {
  if (!path) return null;
  if (path.startsWith('http')) return path;
  return `${MEDIA_URL}${path}`;
};

export default api;
