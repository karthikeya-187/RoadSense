import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AuthContext,
  type AuthContextValue,
  type AuthLifecycleStatus,
} from "@/features/auth/context/authContextStore";
import {
  checkGoogleProviderAvailable,
  clearPendingAuthTransientState,
  loadAuthenticatedAccount,
  readPendingVerificationEmail,
  savePendingVerificationEmail,
  signOutRoadSenseSession,
  subscribeAndGetInitialSession,
  updateOwnProfileFields,
  type AccountSnapshot,
  type UserProfileRecord,
  type UserRoleRecord,
} from "@/features/auth/services/authService";
import { shouldEagerLoadAuthClient, supabaseConfigError } from "@/lib/supabase/config";
import type { SupportedLanguage } from "@/types/i18n";

interface AuthProviderProps {
  children: ReactNode;
}

interface ScopedAccountState {
  userId: string;
  snapshot: AccountSnapshot;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const eagerAtBoot = useMemo(() => shouldEagerLoadAuthClient(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [scopedAccount, setScopedAccount] = useState<ScopedAccountState | null>(null);
  const [accountSettledUserId, setAccountSettledUserId] = useState<string | null>(null);
  const [pendingVerificationEmail, setPendingEmailState] = useState<string>(() =>
    readPendingVerificationEmail(),
  );
  const [isPasswordRecoveryActive, setIsPasswordRecoveryActive] = useState(false);
  const [isGoogleOAuthAvailable, setIsGoogleOAuthAvailable] = useState(false);
  const [isGoogleOAuthChecking, setIsGoogleOAuthChecking] = useState(supabaseConfigError === null);
  const [isInitialized, setIsInitialized] = useState(supabaseConfigError !== null || !eagerAtBoot);
  const [errorKey, setErrorKey] = useState<string | null>(() => {
    if (supabaseConfigError === "invalid_config") {
      return "auth.errors.configInvalid";
    }
    if (supabaseConfigError === "missing_config") {
      return "auth.errors.configMissing";
    }
    return null;
  });

  const isMountedRef = useRef(true);
  const clientBootPromiseRef = useRef<Promise<void> | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const googleCheckedRef = useRef(false);
  const accountFetchIdRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      clientBootPromiseRef.current = null;
    };
  }, []);

  const setPendingVerificationEmail = useCallback((email: string) => {
    if (email) {
      savePendingVerificationEmail(email);
    } else {
      clearPendingAuthTransientState();
    }
    setPendingEmailState(email);
  }, []);

  const enterPasswordRecovery = useCallback(() => {
    setIsPasswordRecoveryActive(true);
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecoveryActive(false);
  }, []);

  const handleAuthChange = useCallback((event: AuthChangeEvent, nextSession: Session | null) => {
    if (!isMountedRef.current) {
      return;
    }

    if (event === "PASSWORD_RECOVERY") {
      setIsPasswordRecoveryActive(true);
    } else if (event === "SIGNED_OUT") {
      accountFetchIdRef.current += 1;
      setIsPasswordRecoveryActive(false);
      setScopedAccount(null);
      setAccountSettledUserId(null);
      setSession(null);
      clearPendingAuthTransientState();
      setPendingEmailState("");
      return;
    }

    setSession((prev) => {
      const prevUid = prev?.user?.id ?? null;
      const nextUid = nextSession?.user?.id ?? null;
      if (prevUid !== nextUid) {
        setScopedAccount(null);
        setAccountSettledUserId(null);
      }
      return nextSession;
    });

    if (nextSession?.user) {
      setErrorKey(null);
      setPendingEmailState("");
    }
  }, []);

  const ensureAuthClientReady = useCallback(async () => {
    if (supabaseConfigError !== null) {
      if (isMountedRef.current) {
        setIsGoogleOAuthChecking(false);
        setIsInitialized(true);
      }
      return;
    }

    if (!googleCheckedRef.current) {
      googleCheckedRef.current = true;
      void checkGoogleProviderAvailable()
        .then((available) => {
          if (isMountedRef.current) {
            setIsGoogleOAuthAvailable(available);
          }
        })
        .finally(() => {
          if (isMountedRef.current) {
            setIsGoogleOAuthChecking(false);
          }
        });
    }

    if (clientBootPromiseRef.current) {
      await clientBootPromiseRef.current;
      return;
    }

    const promise = (async () => {
      try {
        const result = await subscribeAndGetInitialSession(handleAuthChange);
        if (!isMountedRef.current) {
          result.unsubscribe();
          return;
        }
        unsubscribeRef.current?.();
        unsubscribeRef.current = result.unsubscribe;
        if (result.errorKey) {
          setErrorKey(result.errorKey);
          setSession(null);
        } else {
          setSession(result.session);
        }
      } catch {
        if (isMountedRef.current) {
          setErrorKey("auth.errors.networkError");
          setSession(null);
        }
      } finally {
        if (isMountedRef.current) {
          setIsInitialized(true);
        }
      }
    })();

    clientBootPromiseRef.current = promise;
    await promise;
  }, [handleAuthChange]);

  const retryAuthInitialization = useCallback(() => {
    setErrorKey(null);
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    clientBootPromiseRef.current = null;
    setIsInitialized(false);
    void ensureAuthClientReady();
  }, [ensureAuthClientReady]);

  useEffect(() => {
    if (supabaseConfigError !== null) {
      return;
    }
    if (eagerAtBoot) {
      void ensureAuthClientReady();
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key && event.key.startsWith("sb-")) {
        void ensureAuthClientReady();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener("storage", handleStorage);
    };
  }, [eagerAtBoot, ensureAuthClientReady]);

  const activeUserId = session?.user?.id ?? null;

  const refreshAccount = useCallback(async () => {
    if (supabaseConfigError !== null || !activeUserId) {
      return;
    }

    const targetUid = activeUserId;
    const currentFetchId = ++accountFetchIdRef.current;
    setAccountSettledUserId((prev) => (prev === targetUid ? null : prev));

    const result = await loadAuthenticatedAccount();
    if (!isMountedRef.current || currentFetchId !== accountFetchIdRef.current) {
      return;
    }

    if (!result.ok || !result.data) {
      if (result.errorKey === "auth.errors.sessionExpired") {
        await signOutRoadSenseSession();
        if (isMountedRef.current) {
          setSession(null);
          setScopedAccount(null);
          setAccountSettledUserId(null);
        }
      } else if (isMountedRef.current) {
        setAccountSettledUserId(targetUid);
      }
      if (isMountedRef.current) {
        setErrorKey(result.errorKey ?? "auth.errors.accountLoadFailed");
      }
      return;
    }

    setErrorKey(null);
    setScopedAccount({ userId: result.data.verifiedUser.id, snapshot: result.data });
    setAccountSettledUserId(result.data.verifiedUser.id);
  }, [activeUserId]);

  useEffect(() => {
    if (supabaseConfigError !== null || !activeUserId) {
      accountFetchIdRef.current += 1;
      return;
    }

    let isCancelled = false;
    const targetUid = activeUserId;
    const currentFetchId = ++accountFetchIdRef.current;

    void loadAuthenticatedAccount().then(async (result) => {
      if (isCancelled || !isMountedRef.current || currentFetchId !== accountFetchIdRef.current) {
        return;
      }

      if (!result.ok || !result.data) {
        if (result.errorKey === "auth.errors.sessionExpired") {
          await signOutRoadSenseSession();
          if (!isCancelled && isMountedRef.current) {
            setSession(null);
            setScopedAccount(null);
            setAccountSettledUserId(null);
          }
        } else if (!isCancelled && isMountedRef.current) {
          setAccountSettledUserId(targetUid);
        }
        if (!isCancelled && isMountedRef.current) {
          setErrorKey(result.errorKey ?? "auth.errors.accountLoadFailed");
        }
        return;
      }

      setErrorKey(null);
      setScopedAccount({ userId: result.data.verifiedUser.id, snapshot: result.data });
      setAccountSettledUserId(result.data.verifiedUser.id);
    });

    return () => {
      isCancelled = true;
    };
  }, [activeUserId]);

  const updateProfile = useCallback(
    async (params: { displayName: string; preferredLanguage: SupportedLanguage }) => {
      const scopedUser =
        activeUserId && scopedAccount?.userId === activeUserId
          ? scopedAccount.snapshot.verifiedUser
          : session?.user;
      const targetUserId = scopedUser?.id;
      if (!targetUserId) {
        return { ok: false, errorKey: "auth.errors.sessionExpired" };
      }

      const result = await updateOwnProfileFields({
        userId: targetUserId,
        displayName: params.displayName,
        preferredLanguage: params.preferredLanguage,
      });

      if (result.ok && result.data) {
        const updatedProfile = result.data;
        setScopedAccount((prev) => {
          if (!prev || prev.userId !== targetUserId) {
            return prev;
          }
          return {
            userId: targetUserId,
            snapshot: {
              ...prev.snapshot,
              profile: updatedProfile,
            },
          };
        });
      }
      return result;
    },
    [activeUserId, scopedAccount, session?.user],
  );

  const signOut = useCallback(async () => {
    accountFetchIdRef.current += 1;
    setIsPasswordRecoveryActive(false);
    setSession(null);
    setScopedAccount(null);
    setAccountSettledUserId(null);
    setPendingEmailState("");
    setErrorKey(null);
    return signOutRoadSenseSession();
  }, []);

  const status: AuthLifecycleStatus = useMemo(() => {
    if (!isInitialized) {
      return "initializing";
    }
    if (errorKey && !session) {
      return "error";
    }
    if (isPasswordRecoveryActive && session) {
      return "password_recovery";
    }
    if (session?.user) {
      return "authenticated";
    }
    if (pendingVerificationEmail) {
      return "email_confirmation_pending";
    }
    return "unauthenticated";
  }, [errorKey, isInitialized, isPasswordRecoveryActive, pendingVerificationEmail, session]);

  const isScopedToActive = Boolean(activeUserId && scopedAccount?.userId === activeUserId);
  const currentUser: User | null = isScopedToActive
    ? (scopedAccount?.snapshot.verifiedUser ?? null)
    : (session?.user ?? null);
  const currentProfile: UserProfileRecord | null = isScopedToActive
    ? (scopedAccount?.snapshot.profile ?? null)
    : null;
  const currentRoles: UserRoleRecord[] = useMemo(
    () => (isScopedToActive ? (scopedAccount?.snapshot.roles ?? []) : []),
    [isScopedToActive, scopedAccount],
  );
  const isAccountLoading = Boolean(activeUserId && accountSettledUserId !== activeUserId);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      user: currentUser,
      profile: currentProfile,
      roles: currentRoles,
      pendingVerificationEmail,
      isGoogleOAuthAvailable,
      isGoogleOAuthChecking,
      isAccountLoading,
      errorKey,
      isPasswordRecoveryActive,
      ensureAuthClientReady,
      setPendingVerificationEmail,
      enterPasswordRecovery,
      clearPasswordRecovery,
      refreshAccount,
      updateProfile,
      signOut,
      retryAuthInitialization,
    }),
    [
      clearPasswordRecovery,
      currentProfile,
      currentRoles,
      currentUser,
      ensureAuthClientReady,
      enterPasswordRecovery,
      errorKey,
      isAccountLoading,
      isGoogleOAuthAvailable,
      isGoogleOAuthChecking,
      isPasswordRecoveryActive,
      pendingVerificationEmail,
      refreshAccount,
      retryAuthInitialization,
      session,
      setPendingVerificationEmail,
      signOut,
      status,
      updateProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
