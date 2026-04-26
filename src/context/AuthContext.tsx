import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { AppUser, UserRole } from '../../types';

interface LocalSession {
  access_token: string;
  user: {
    id: string;
    email: string;
  };
}

interface StoredUserRecord extends AppUser {
  password: string;
  createdAt: string;
}

const AUTH_KEYS = {
  USERS: 'sustain_offline_users',
  SESSION: 'sustain_offline_session',
};

interface AuthContextValue {
  user: AppUser | null;
  session: LocalSession | null;
  isAuthLoading: boolean;
  signIn: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  signUp: (name: string, email: string, password: string, role: UserRole) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const toFriendlyAuthError = (raw: string | undefined, fallback: string): string => {
  const message = (raw || '').toLowerCase();

  if (!message) {
    return fallback;
  }
  if (message.includes('already') || message.includes('exists') || message.includes('registered') || message.includes('security purposes')) {
    return 'Account already exists. Please sign in instead.';
  }
  if (message.includes('invalid login credentials') || message.includes('invalid email or password')) {
    return 'Invalid email or password.';
  }
  if (message.includes('email not confirmed')) {
    return 'Email confirmation is required for this account.';
  }
  if (message.includes('row-level security') || message.includes('permission denied')) {
    return 'Could not complete signup automatically. Please try again.';
  }

  return raw || fallback;
};

const isBrowser = (): boolean => globalThis.window !== undefined;

const normalizeEmail = (value: string): string => value.trim().toLowerCase();

const readStoredUsers = (): StoredUserRecord[] => {
  if (!isBrowser()) {
    return [];
  }

  try {
    const raw = localStorage.getItem(AUTH_KEYS.USERS);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw) as StoredUserRecord[];
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter((user) => (
      typeof user?.id === 'string'
      && typeof user?.name === 'string'
      && typeof user?.email === 'string'
      && typeof user?.password === 'string'
      && (user.role === 'donor' || user.role === 'receiver')
    ));
  } catch {
    return [];
  }
};

const writeStoredUsers = (users: StoredUserRecord[]): void => {
  if (!isBrowser()) {
    return;
  }
  localStorage.setItem(AUTH_KEYS.USERS, JSON.stringify(users));
};

const readStoredSession = (): LocalSession | null => {
  if (!isBrowser()) {
    return null;
  }

  try {
    const raw = localStorage.getItem(AUTH_KEYS.SESSION);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as LocalSession;
    if (!parsed?.user?.id || !parsed.user.email || !parsed.access_token) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const writeStoredSession = (session: LocalSession | null): void => {
  if (!isBrowser()) {
    return;
  }

  if (!session) {
    localStorage.removeItem(AUTH_KEYS.SESSION);
    return;
  }

  localStorage.setItem(AUTH_KEYS.SESSION, JSON.stringify(session));
};

const toPublicUser = (record: StoredUserRecord): AppUser => ({
  id: record.id,
  name: record.name,
  email: record.email,
  role: record.role,
});

const buildSession = (user: AppUser): LocalSession => ({
  access_token: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  user: {
    id: user.id,
    email: user.email,
  },
});

const findUserByEmail = (users: StoredUserRecord[], email: string): StoredUserRecord | undefined => {
  const normalized = normalizeEmail(email);
  return users.find((user) => normalizeEmail(user.email) === normalized);
};

const findUserByEmailAndPassword = (users: StoredUserRecord[], email: string, password: string): StoredUserRecord | undefined => {
  const normalized = normalizeEmail(email);
  const exactPassword = password.trim();

  return users.find((user) => (
    normalizeEmail(user.email) === normalized
    && user.password === exactPassword
  ));
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<LocalSession | null>(null);
  const [user, setUser] = useState<AppUser | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);

  useEffect(() => {
    const users = readStoredUsers();
    const activeSession = readStoredSession();

    if (!activeSession) {
      setSession(null);
      setUser(null);
      setIsAuthLoading(false);
      return;
    }

    const matchedUser = users.find((entry) => entry.id === activeSession.user.id);
    if (!matchedUser) {
      writeStoredSession(null);
      setSession(null);
      setUser(null);
      setIsAuthLoading(false);
      return;
    }

    setSession(activeSession);
    setUser(toPublicUser(matchedUser));
    setIsAuthLoading(false);
  }, []);

  const signIn = async (email: string, password: string): Promise<{ success: boolean; error?: string }> => {
    const users = readStoredUsers();
    const normalizedEmail = normalizeEmail(email);
    const normalizedPassword = password.trim();

    if (!normalizedEmail || !normalizedPassword) {
      return { success: false, error: 'Please enter both email and password.' };
    }

    const emailExists = findUserByEmail(users, normalizedEmail);
    if (!emailExists) {
      return { success: false, error: 'No account found for this email. Please sign up first.' };
    }

    const existingUser = findUserByEmailAndPassword(users, normalizedEmail, normalizedPassword);
    if (!existingUser) {
      return { success: false, error: toFriendlyAuthError('invalid email or password', 'Invalid email or password') };
    }

    const nextUser = toPublicUser(existingUser);
    const nextSession = buildSession(nextUser);
    writeStoredSession(nextSession);
    setSession(nextSession);
    setUser(nextUser);
    return { success: true };
  };

  const signUp = async (
    name: string,
    email: string,
    password: string,
    role: UserRole,
  ): Promise<{ success: boolean; error?: string }> => {
    const trimmedName = name.trim();
    const normalizedEmail = normalizeEmail(email);
    const normalizedPassword = password.trim();

    if (!trimmedName || !normalizedEmail || !normalizedPassword) {
      return { success: false, error: 'Please provide name, email, and password.' };
    }

    if (normalizedPassword.length < 4) {
      return { success: false, error: 'Password must be at least 4 characters.' };
    }

    const users = readStoredUsers();
    const existingUser = findUserByEmail(users, normalizedEmail);
    if (existingUser) {
      return { success: false, error: 'Account already exists. Please sign in instead.' };
    }

    const created: StoredUserRecord = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: trimmedName,
      email: normalizedEmail,
      role,
      password: normalizedPassword,
      createdAt: new Date().toISOString(),
    };

    const updatedUsers = [created, ...users];
    writeStoredUsers(updatedUsers);

    const publicUser = toPublicUser(created);
    const nextSession = buildSession(publicUser);
    writeStoredSession(nextSession);
    setSession(nextSession);
    setUser(publicUser);

    return { success: true };
  };

  const signOut = async (): Promise<void> => {
    writeStoredSession(null);
    setSession(null);
    setUser(null);
  };

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      isAuthLoading,
      signIn,
      signUp,
      signOut,
    }),
    [user, session, isAuthLoading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return context;
};
