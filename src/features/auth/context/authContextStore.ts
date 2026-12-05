import type { Session, User } from "@supabase/supabase-js";
import { createContext } from "react";
import type {
  AuthActionResult,
  UserProfileRecord,
  UserRoleRecord,
} from "@/features/auth/services/authService";
import type { SupportedLanguage } from "@/types/i18n";

export type AuthLifecycleStatus =
  | "initializing"
  | "unauthenticated"
  | "authenticated"
  | "email_confirmation_pending"
  | "password_recovery"
  | "error";

export interface AuthContextValue {
  status: AuthLifecycleStatus;
  session: Session | null;
  user: User | null;
  profile: UserProfileRecord | null;
  roles: UserRoleRecord[];
  pendingVerificationEmail: string;
  isGoogleOAuthAvailable: boolean;
  isGoogleOAuthChecking: boolean;
  isAccountLoading: boolean;
  errorKey: string | null;
  isPasswordRecoveryActive: boolean;
  ensureAuthClientReady: () => Promise<void>;
  setPendingVerificationEmail: (email: string) => void;
  enterPasswordRecovery: () => void;
  clearPasswordRecovery: () => void;
  refreshAccount: () => Promise<void>;
  updateProfile: (params: {
    displayName: string;
    preferredLanguage: SupportedLanguage;
  }) => Promise<AuthActionResult<UserProfileRecord>>;
  signOut: () => Promise<AuthActionResult>;
  retryAuthInitialization: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
