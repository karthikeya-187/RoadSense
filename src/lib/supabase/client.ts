import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  getAppOrigin,
  validateSupabaseEnv,
  type SupabaseConfigErrorCode,
} from "@/lib/supabase/config";
import type { Database } from "@/types/database.generated";

export type { SupabaseConfigErrorCode };
export { getAppOrigin };

export interface SupabaseClientConfigState {
  client: SupabaseClient<Database> | null;
  errorCode: SupabaseConfigErrorCode;
  projectUrl: string | null;
}

/**
 * Validates public Supabase client configuration without throwing at module load time,
 * ensuring public informational routes stay accessible when backend config is absent.
 */
export function initializeSupabaseClient(
  rawUrl: unknown,
  rawPublishableKey: unknown,
): SupabaseClientConfigState {
  const validated = validateSupabaseEnv(rawUrl, rawPublishableKey);
  if (validated.errorCode !== null || !validated.url || !validated.publishableKey) {
    return {
      client: null,
      errorCode: validated.errorCode,
      projectUrl: null,
    };
  }

  const client = createClient<Database>(validated.url, validated.publishableKey, {
    auth: {
      flowType: "pkce",
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });

  return {
    client,
    errorCode: null,
    projectUrl: validated.url,
  };
}

export const supabaseClientState = initializeSupabaseClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

export const supabase = supabaseClientState.client;
export const supabaseConfigError = supabaseClientState.errorCode;
