import type {
  DashboardKPIs,
  LedgerEntry,
  LocationHierarchy,
  MasterLocation,
  MISUser,
  SHGGroup,
  SHGTransactionsGroup,
  SHGWeeklyFinanceResponse,
  SystemSettingsData,
} from '../types';

function getApiBase(): string {
  const adminUrl = import.meta.env?.VITE_ADMIN_API_URL?.trim();
  if (adminUrl) {
    return adminUrl.replace(/\/+$/, '');
  }
  const rootApi = import.meta.env?.VITE_API_URL?.trim();
  if (rootApi) {
    const cleaned = rootApi.replace(/\/+$/, '');
    return cleaned.endsWith('/admin') ? cleaned : `${cleaned}/admin`;
  }
  if (
    import.meta.env?.PROD ||
    (typeof window !== 'undefined' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1')
  ) {
    return 'https://api.empty-haze-e864.workers.dev/admin';
  }
  return 'http://localhost:8787/admin';
}

const API_BASE = getApiBase();
const CACHE_KEY_PREFIX = 'mis_bootstrap_cache_v1_';
const REQUEST_TIMEOUT_MS = 25_000;

export interface BootstrapPayload {
  dashboard: {
    kpis: DashboardKPIs;
    districtDistribution: { district: string; groupCount: number }[];
  };
  groups: SHGGroup[];
  locations: LocationHierarchy;
}

class ApiClient {
  private token: string | null = null;
  private refreshToken: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;
  private onAuthExpiredCb: (() => void) | null = null;

  constructor() {
    this.token = localStorage.getItem('mis_auth_token');
    this.refreshToken = localStorage.getItem('mis_refresh_token');
  }

  setOnAuthExpired(cb: (() => void) | null) {
    this.onAuthExpiredCb = cb;
  }

  setToken(t: string | null, refresh?: string | null) {
    this.token = t;
    if (t) localStorage.setItem('mis_auth_token', t);
    else localStorage.removeItem('mis_auth_token');

    if (refresh !== undefined) {
      this.refreshToken = refresh;
      if (refresh) localStorage.setItem('mis_refresh_token', refresh);
      else localStorage.removeItem('mis_refresh_token');
    }
  }

  getToken() {
    return this.token;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private async tryRefreshToken(): Promise<boolean> {
    if (!this.refreshToken) return false;
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = (async () => {
      try {
        const res = await this.fetchWithTimeout(`${API_BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: this.refreshToken }),
        });
        if (!res.ok) return false;
        const json = await res.json();
        const session = json.data;
        if (!session?.accessToken) return false;
        this.setToken(session.accessToken, session.refreshToken ?? this.refreshToken);
        if (session.user) {
          localStorage.setItem('mis_user', JSON.stringify(session.user));
        }
        return true;
      } catch {
        return false;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  private handleSessionExpired() {
    this.setToken(null, null);
    localStorage.removeItem('mis_user');
    this.onAuthExpiredCb?.();
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const method = (options.method ?? 'GET').toUpperCase();
    const canRetryTransient = method === 'GET';
    const maxAttempts = canRetryTransient ? 2 : 1;

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const headers = new Headers(options.headers);
      headers.set('Content-Type', 'application/json');
      if (this.token) {
        headers.set('Authorization', `Bearer ${this.token}`);
      }

      try {
        let res = await this.fetchWithTimeout(`${API_BASE}${path}`, {
          ...options,
          headers,
        });

        // Transparently refresh expired access token on 401 (except auth endpoints)
        if (res.status === 401 && path !== '/auth/login' && path !== '/auth/refresh') {
          const refreshed = await this.tryRefreshToken();
          if (refreshed && this.token) {
            headers.set('Authorization', `Bearer ${this.token}`);
            res = await this.fetchWithTimeout(`${API_BASE}${path}`, {
              ...options,
              headers,
            });
          }

          if (res.status === 401) {
            this.handleSessionExpired();
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.error?.message || 'Session expired. Please sign in again.');
          }
        }

        if (!res.ok) {
          if (canRetryTransient && res.status >= 502 && res.status <= 504 && attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          const errorData = await res.json().catch(() => ({}));
          throw new Error(errorData.error?.message || `API error ${res.status}`);
        }

        const json = await res.json();
        return json.data as T;
      } catch (err) {
        lastError = err;
        const isTransient =
          err instanceof DOMException ||
          (err instanceof TypeError && err.message.toLowerCase().includes('fetch'));
        if (canRetryTransient && isTransient && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Request failed');
  }

  // Bootstrap cache helpers for instant 0ms hydration on reload
  getCachedBootstrap(userId?: string | null): BootstrapPayload | null {
    if (!userId) return null;
    try {
      const raw = localStorage.getItem(`${CACHE_KEY_PREFIX}${userId}`);
      return raw ? (JSON.parse(raw) as BootstrapPayload) : null;
    } catch {
      return null;
    }
  }

  saveCachedBootstrap(userId: string | null | undefined, payload: BootstrapPayload) {
    if (!userId) return;
    try {
      localStorage.setItem(`${CACHE_KEY_PREFIX}${userId}`, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  clearCachedBootstrap(userId?: string | null) {
    try {
      if (userId) {
        localStorage.removeItem(`${CACHE_KEY_PREFIX}${userId}`);
      } else {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k?.startsWith(CACHE_KEY_PREFIX)) localStorage.removeItem(k);
        }
      }
    } catch {
      // ignore
    }
  }

  // Auth
  async login(username: string, password: string) {
    const data = await this.request<{ accessToken: string; refreshToken?: string; user: MISUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    this.setToken(data.accessToken, data.refreshToken ?? null);
    localStorage.setItem('mis_user', JSON.stringify(data.user));
    return data;
  }

  logout() {
    const rt = this.refreshToken;
    const user = this.getUser();
    if (rt) {
      fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: rt }),
      }).catch(() => undefined);
    }
    this.clearCachedBootstrap(user?.id);
    this.setToken(null, null);
    localStorage.removeItem('mis_user');
  }

  getUser(): MISUser | null {
    if (!this.token) return null;
    const raw = localStorage.getItem('mis_user');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // Combined fast initial load
  async getBootstrap(): Promise<BootstrapPayload> {
    try {
      return await this.request<BootstrapPayload>('/bootstrap');
    } catch (err) {
      // Fallback if hitting an older API build without /bootstrap
      if (err instanceof Error && err.message.includes('404')) {
        const [dashboard, groups, locations] = await Promise.all([
          this.getDashboard(),
          this.getGroups(),
          this.getLocations(),
        ]);
        return { dashboard, groups, locations };
      }
      throw err;
    }
  }

  // Dashboard
  async getDashboard(): Promise<{ kpis: DashboardKPIs; districtDistribution: { district: string; groupCount: number }[] }> {
    return this.request('/dashboard');
  }

  // Locations
  async getLocations(): Promise<LocationHierarchy> {
    return this.request('/locations');
  }

  // Groups
  async getGroups(filters: { state?: string; district?: string; block?: string; panchayat?: string; search?: string } = {}): Promise<SHGGroup[]> {
    const q = new URLSearchParams();
    if (filters.state) q.set('state', filters.state);
    if (filters.district) q.set('district', filters.district);
    if (filters.block) q.set('block', filters.block);
    if (filters.panchayat) q.set('panchayat', filters.panchayat);
    if (filters.search) q.set('search', filters.search);

    const qs = q.toString();
    return this.request(qs ? `/groups?${qs}` : '/groups');
  }

  async getGroupDetail(id: string): Promise<any> {
    return this.request(`/groups/${id}`);
  }

  async createGroup(input: any) {
    const res = await this.request('/master/shg', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    this.clearCachedBootstrap();
    return res;
  }

  async updateGroup(id: string, patch: any): Promise<any> {
    const res = await this.request<any>(`/master/shg/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    this.clearCachedBootstrap();
    return res;
  }

  async deleteGroup(id: string, confirmName: string): Promise<{ deleted: boolean; id: string; name: string }> {
    const res = await this.request<{ deleted: boolean; id: string; name: string }>(`/master/shg/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmName }),
    });
    this.clearCachedBootstrap();
    return res;
  }

  // Master Locations
  async getMasterLocations(filters: { state?: string; district?: string; block?: string; panchayat?: string; search?: string } = {}): Promise<MasterLocation[]> {
    const q = new URLSearchParams();
    if (filters.state) q.set('state', filters.state);
    if (filters.district) q.set('district', filters.district);
    if (filters.block) q.set('block', filters.block);
    if (filters.panchayat) q.set('panchayat', filters.panchayat);
    if (filters.search) q.set('search', filters.search);

    const qs = q.toString();
    return this.request(qs ? `/master/locations?${qs}` : '/master/locations');
  }

  async createMasterLocation(input: { state: string; district: string; block: string; panchayat: string; village: string; pincode?: string }): Promise<MasterLocation> {
    return this.request('/master/locations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateMasterLocation(id: string, patch: Partial<{ state: string; district: string; block: string; panchayat: string; village: string; pincode?: string; isActive?: boolean; cascadeUpdateGroups?: boolean }>): Promise<MasterLocation> {
    return this.request(`/master/locations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async deleteMasterLocation(id: string): Promise<any> {
    return this.request(`/master/locations/${id}`, {
      method: 'DELETE',
    });
  }

  async addMember(groupId: string, member: any) {
    return this.request(`/master/shg/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify(member),
    });
  }

  async bulkUploadMembers(groupId: string, members: any[]) {
    return this.request('/master/upload', {
      method: 'POST',
      body: JSON.stringify({ groupId, members }),
    });
  }

  // Finance Transactions
  async getTransactions(filters: {
    state?: string;
    district?: string;
    block?: string;
    panchayat?: string;
    fromDate?: string;
    toDate?: string;
    status?: string;
  }): Promise<{ summary: any; shgs: SHGTransactionsGroup[] }> {
    const q = new URLSearchParams();
    if (filters.state) q.set('state', filters.state);
    if (filters.district) q.set('district', filters.district);
    if (filters.block) q.set('block', filters.block);
    if (filters.panchayat) q.set('panchayat', filters.panchayat);
    if (filters.fromDate) q.set('fromDate', filters.fromDate);
    if (filters.toDate) q.set('toDate', filters.toDate);
    if (filters.status) q.set('status', filters.status);

    return this.request(`/finance/transactions?${q.toString()}`);
  }

  async approveTransaction(type: 'deposit' | 'loan' | 'repayment', id: string, action: 'approve' | 'reject') {
    return this.request('/finance/approve', {
      method: 'POST',
      body: JSON.stringify({ type, id, action }),
    });
  }

  async editPendingTransaction(type: 'deposit' | 'loan' | 'repayment', id: string, patch: any) {
    return this.request(`/finance/transactions/${type}/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  // SHG Weekly Finance & Member Approvals
  async getShgWeeklyFinance(groupId: string): Promise<SHGWeeklyFinanceResponse> {
    return this.request(`/finance/weekly/${groupId}`);
  }

  async approveMemberWeekly(
    groupId: string,
    weekDate: string,
    memberId: string,
    action: 'approve' | 'reject' = 'approve',
  ) {
    return this.request('/finance/approve-member', {
      method: 'POST',
      body: JSON.stringify({ groupId, weekDate, memberId, action }),
    });
  }

  async approveWeekAll(groupId: string, weekDate: string, action: 'approve' | 'reject' = 'approve') {
    return this.request('/finance/approve-week', {
      method: 'POST',
      body: JSON.stringify({ groupId, weekDate, action }),
    });
  }

  async editMemberWeekly(
    groupId: string,
    weekDate: string,
    memberId: string,
    patch: {
      stamps?: number;
      depositAmount?: number;
      loanDisbursed?: number;
      repayment?: number;
      autoApprove?: boolean;
    },
  ) {
    return this.request('/finance/edit-member-weekly', {
      method: 'PATCH',
      body: JSON.stringify({ groupId, weekDate, memberId, ...patch }),
    });
  }

  // Finance Ledger
  async getLedger(filters: { groupId?: string; fromDate?: string; toDate?: string; type?: string } = {}): Promise<{
    summary: { totalCredit: number; totalDebit: number; netBalance: number; totalEntries: number };
    entries: LedgerEntry[];
  }> {
    const q = new URLSearchParams();
    if (filters.groupId) q.set('groupId', filters.groupId);
    if (filters.fromDate) q.set('fromDate', filters.fromDate);
    if (filters.toDate) q.set('toDate', filters.toDate);
    if (filters.type) q.set('type', filters.type);

    return this.request(`/finance/ledger?${q.toString()}`);
  }

  // Users
  async getUsers(filters: { role?: string; groupId?: string } = {}): Promise<MISUser[]> {
    const q = new URLSearchParams();
    if (filters.role) q.set('role', filters.role);
    if (filters.groupId) q.set('groupId', filters.groupId);

    const qs = q.toString();
    return this.request(qs ? `/master/users?${qs}` : '/master/users');
  }

  async createUser(user: any) {
    return this.request('/master/users', {
      method: 'POST',
      body: JSON.stringify(user),
    });
  }

  async updateUser(id: string, patch: any) {
    return this.request(`/master/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  async resetPassword(userId: string, newPassword: string) {
    return this.request(`/master/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
  }

  async changePassword(currentPassword: string, newPassword: string) {
    return this.request<{ passwordChanged: boolean }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  // Settings
  async getSettings(): Promise<SystemSettingsData> {
    return this.request('/settings');
  }

  async updateSettings(patch: Record<string, string>) {
    return this.request('/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }
}

export const api = new ApiClient();
