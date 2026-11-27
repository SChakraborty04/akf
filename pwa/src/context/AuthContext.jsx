import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { api } from '../api/client';

const AuthContext = createContext();

function resolveAssignedGroups(user) {
  if (!user) return [];
  if (Array.isArray(user.assignedGroups) && user.assignedGroups.length > 0) {
    return user.assignedGroups;
  }
  if (Array.isArray(user.assignedGroupIds) && user.assignedGroupIds.length > 0) {
    return user.assignedGroupIds.map((id, i) => ({
      id,
      name: i === 0 && user.groupName ? user.groupName : `SHG (${id.slice(0, 8)})`,
    }));
  }
  if (user.groupId) {
    return [{ id: user.groupId, name: user.groupName || 'SHG Group' }];
  }
  return [];
}

function resolveInitialGroupId(user) {
  if (!user) return null;
  if (user.role !== 'do') return user.groupId || null;
  const groups = resolveAssignedGroups(user);
  if (groups.length === 1) return groups[0].id;
  const stored = localStorage.getItem(`pwa_selected_group_${user.id}`);
  if (stored && groups.some((g) => g.id === stored)) return stored;
  return null;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => api.getUser());
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    return (
      localStorage.getItem('lakshi_auth') === 'true' &&
      Boolean(api.getToken()) &&
      Boolean(api.getUser())
    );
  });
  const [selectedGroupId, setSelectedGroupIdState] = useState(() =>
    resolveInitialGroupId(api.getUser())
  );

  const assignedGroups = useMemo(() => resolveAssignedGroups(user), [user]);

  useEffect(() => {
    localStorage.setItem('lakshi_auth', isAuthenticated ? 'true' : 'false');
  }, [isAuthenticated]);

  useEffect(() => {
    api.setSelectedGroupId(selectedGroupId);
  }, [selectedGroupId]);

  useEffect(() => {
    api.setOnAuthExpired(() => {
      setUser(null);
      setIsAuthenticated(false);
      setSelectedGroupIdState(null);
    });
    return () => api.setOnAuthExpired(null);
  }, []);

  const selectGroup = useCallback((groupId) => {
    api.setSelectedGroupId(groupId);
    setSelectedGroupIdState(groupId);
  }, []);

  const clearSelectedGroup = useCallback(() => {
    api.setSelectedGroupId(null);
    setSelectedGroupIdState(null);
  }, []);

  const login = async (username, password) => {
    const trimmedUser = (username || '').trim().toLowerCase();
    const trimmedPass = (password || '').trim();

    try {
      const data = await api.login(trimmedUser, trimmedPass);
      const loggedInUser = data.user;
      const groups = resolveAssignedGroups(loggedInUser);

      // For DO with multiple SHGs, always require choosing an SHG after login
      let nextGroupId = null;
      if (loggedInUser.role !== 'do') {
        nextGroupId = loggedInUser.groupId || groups[0]?.id || null;
      } else if (groups.length === 1) {
        nextGroupId = groups[0].id;
      } else {
        api.setSelectedGroupId(null);
        nextGroupId = null;
      }

      setUser(loggedInUser);
      setSelectedGroupIdState(nextGroupId);
      api.setSelectedGroupId(nextGroupId);
      setIsAuthenticated(true);
      return { success: true, user: loggedInUser };
    } catch (err) {
      console.warn('[PWA Auth] Remote authentication failed:', err);

      const isNetworkError =
        err?.name === 'AbortError' ||
        err?.message?.includes('Failed to fetch') ||
        err?.message?.includes('NetworkError') ||
        err?.status === 0 ||
        !navigator.onLine;

      if (isNetworkError) {
        const cachedUser = api.getUser();
        if (cachedUser && cachedUser.username === trimmedUser) {
          api.setSession({
            accessToken: api.getToken() || 'offline-token',
            user: cachedUser,
          });
          setUser(cachedUser);
          setSelectedGroupIdState(resolveInitialGroupId(cachedUser));
          setIsAuthenticated(true);
          return { success: true, user: cachedUser, isOffline: true };
        }

        return {
          success: false,
          error: 'Network connection failed. Please check internet connectivity.',
        };
      }

      return {
        success: false,
        error: err?.message || 'Invalid username or password',
      };
    }
  };

  const logout = async () => {
    await api.logout().catch(() => null);
    try {
      localStorage.removeItem('lakshi_auth');
    } catch {
      // ignore
    }
    setUser(null);
    setSelectedGroupIdState(null);
    setIsAuthenticated(false);
  };

  const needsGroupSelection = Boolean(
    isAuthenticated && user?.role === 'do' && assignedGroups.length > 0 && !selectedGroupId
  );

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated,
        user,
        assignedGroups,
        selectedGroupId,
        needsGroupSelection,
        selectGroup,
        clearSelectedGroup,
        login,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
