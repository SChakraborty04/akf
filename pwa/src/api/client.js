/**
 * API client for SHG+ PWA
 * Connects PWA to the backend API (/v1/*) with single-flight token refresh,
 * request timeout, automatic GET retries on transient errors, and auth-expiry hooks.
 */

function getApiBase() {
  const envUrl = (import.meta.env?.VITE_API_URL || '').trim();
  if (envUrl && !envUrl.includes('localhost:8787')) {
    const cleaned = envUrl.replace(/\/+$/, '');
    return cleaned.endsWith('/v1') ? cleaned : `${cleaned}/v1`;
  }
  if (
    import.meta.env?.PROD ||
    (typeof window !== 'undefined' &&
      (window.location.protocol === 'capacitor:' ||
        window.location.protocol === 'file:' ||
        (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1')))
  ) {
    return 'https://api.empty-haze-e864.workers.dev/v1';
  }
  return envUrl || 'http://localhost:8787/v1';
}

const API_BASE = getApiBase();
const REQUEST_TIMEOUT_MS = 25_000;

class ApiClient {
  constructor() {
    this.token = localStorage.getItem('pwa_access_token');
    this.refreshToken = localStorage.getItem('pwa_refresh_token');
    this.refreshPromise = null;
    this.onAuthExpiredCb = null;
    const userRaw = localStorage.getItem('pwa_user');
    try {
      this.user = userRaw ? JSON.parse(userRaw) : null;
    } catch {
      this.user = null;
    }
    this.selectedGroupId = this.user?.id
      ? localStorage.getItem(`pwa_selected_group_${this.user.id}`) || this.user.groupId || null
      : null;
  }

  setOnAuthExpired(cb) {
    this.onAuthExpiredCb = cb;
  }

  getSelectedGroupId() {
    return this.selectedGroupId;
  }

  setSelectedGroupId(groupId) {
    this.selectedGroupId = groupId || null;
    if (this.user?.id) {
      const k = `pwa_selected_group_${this.user.id}`;
      if (groupId) localStorage.setItem(k, groupId);
      else localStorage.removeItem(k);
    }
  }

  setSession(session) {
    if (session) {
      this.token = session.accessToken;
      this.refreshToken = session.refreshToken || this.refreshToken;
      this.user = session.user || this.user;
      localStorage.setItem('pwa_access_token', this.token);
      if (session.refreshToken) localStorage.setItem('pwa_refresh_token', session.refreshToken);
      if (session.user) localStorage.setItem('pwa_user', JSON.stringify(session.user));
      localStorage.setItem('lakshi_auth', 'true');
      if (this.user?.id) {
        const stored = localStorage.getItem(`pwa_selected_group_${this.user.id}`);
        if (this.user.role !== 'do') {
          this.setSelectedGroupId(this.user.groupId || null);
        } else if (stored && (this.user.assignedGroupIds || []).includes(stored)) {
          this.selectedGroupId = stored;
        } else if ((this.user.assignedGroups || []).length === 1) {
          this.setSelectedGroupId(this.user.assignedGroups[0].id);
        } else if (this.user.groupId && !(this.user.assignedGroups?.length > 1)) {
          this.setSelectedGroupId(this.user.groupId);
        } else {
          this.selectedGroupId = null;
        }
      }
    } else {
      if (this.user?.id) {
        localStorage.removeItem(`pwa_selected_group_${this.user.id}`);
      }
      this.token = null;
      this.refreshToken = null;
      this.user = null;
      this.selectedGroupId = null;
      localStorage.removeItem('pwa_access_token');
      localStorage.removeItem('pwa_refresh_token');
      localStorage.removeItem('pwa_user');
      localStorage.setItem('lakshi_auth', 'false');
    }
  }

  getUser() {
    return this.user;
  }

  getToken() {
    return this.token;
  }

  async fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async tryRefreshToken() {
    if (!this.refreshToken) return false;
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = (async () => {
      try {
        const res = await this.fetchWithTimeout(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: this.refreshToken }),
        });
        if (res.ok) {
          const json = await res.json();
          if (json.data?.accessToken) {
            this.setSession(json.data);
            return true;
          }
        }
        return false;
      } catch (e) {
        console.warn('[PWA API] Token refresh failed:', e);
        return false;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  async request(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const canRetryTransient = method === 'GET';
    const maxAttempts = canRetryTransient ? 2 : 1;

    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const headers = new Headers(options.headers || {});
      headers.set('Content-Type', 'application/json');
      if (this.token) {
        headers.set('Authorization', `Bearer ${this.token}`);
      }
      if (this.selectedGroupId && !path.startsWith('/auth/')) {
        headers.set('X-Group-Id', this.selectedGroupId);
      }

      const url = `${API_BASE}${path}`;
      try {
        let res = await this.fetchWithTimeout(url, { ...options, headers });

        // Handle token expiration & single-flight refresh
        if (res.status === 401 && path !== '/auth/login' && path !== '/auth/refresh') {
          const refreshed = await this.tryRefreshToken();
          if (refreshed && this.token) {
            headers.set('Authorization', `Bearer ${this.token}`);
            res = await this.fetchWithTimeout(url, { ...options, headers });
          }

          if (res.status === 401) {
            const errorData = await res.json().catch(() => ({}));
            const code = errorData.error?.code || 'UNAUTHORIZED';
            // Clear dead session and notify AuthContext so user can re-authenticate cleanly
            this.setSession(null);
            this.onAuthExpiredCb?.();
            const err = new Error(errorData.error?.message || 'Session expired. Please login again.');
            err.code = code;
            err.status = 401;
            throw err;
          }
        }

        if (!res.ok) {
          if (canRetryTransient && res.status >= 502 && res.status <= 504 && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          const errorData = await res.json().catch(() => ({}));
          const message = errorData.error?.message || `Request failed with status ${res.status}`;
          const code = errorData.error?.code || 'API_ERROR';
          const err = new Error(message);
          err.code = code;
          err.status = res.status;
          err.details = errorData.error?.details;
          throw err;
        }

        const json = await res.json();
        return json.data;
      } catch (err) {
        lastError = err;
        const isTransient =
          err instanceof DOMException ||
          (err instanceof TypeError && err.message?.toLowerCase().includes('fetch'));
        if (canRetryTransient && isTransient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  // -------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------

  async login(username, password) {
    const data = await this.request('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });

    this.setSession(data);
    return data;
  }

  async logout() {
    try {
      if (this.token && this.refreshToken) {
        await this.request('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken: this.refreshToken }),
        }).catch(() => null);
      }
    } finally {
      this.setSession(null);
    }
  }

  async getMe() {
    return this.request('/auth/me');
  }

  // -------------------------------------------------------------
  // Offline Full Store Snapshot & Master Data
  // -------------------------------------------------------------

  async getSnapshot() {
    return this.request('/snapshot');
  }

  async getDashboard() {
    return this.request('/dashboard');
  }

  async getGroup() {
    return this.request('/group');
  }

  async getShapes() {
    return this.request('/group/shapes');
  }

  async getMembers() {
    return this.request('/members');
  }

  // -------------------------------------------------------------
  // Financial Operations
  // -------------------------------------------------------------

  async createDeposit({ date, note, items, clientId }) {
    return this.request('/deposits', {
      method: 'POST',
      body: JSON.stringify({ date, note, items, clientId }),
    });
  }

  async createLoan({ memberId, date, stamps, clientId }) {
    return this.request('/loans', {
      method: 'POST',
      body: JSON.stringify({ memberId, date, stamps, clientId }),
    });
  }

  async previewRepayment({ loanId, memberId, date, stamps, principalAmounts }) {
    return this.request('/repayments/preview', {
      method: 'POST',
      body: JSON.stringify({ loanId, memberId, date, stamps, principalAmounts }),
    });
  }

  async createRepayment({ loanId, memberId, date, stamps, principalAmounts, clientId }) {
    return this.request('/repayments', {
      method: 'POST',
      body: JSON.stringify({ loanId, memberId, date, stamps, principalAmounts, clientId }),
    });
  }
}

export const api = new ApiClient();
