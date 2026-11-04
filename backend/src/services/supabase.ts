import { createClient } from '@supabase/supabase-js';
import { config } from '../config.js';

const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

let admin;
/**
 * Service-role client: admin auth API + Storage. NEVER call signInWithPassword or verifyOtp on it - that would replace its
 * Authorization header with a user's token and silently downgrade every later admin call.
 */
export function adminClient() {
  if (!admin) admin = createClient(config.supabase.url, config.supabase.serviceRoleKey, opts);
  return admin;
}
/** A fresh anon client per auth operation, so one user's session can never leak into another request. */
export const anonClient = () => createClient(config.supabase.url, config.supabase.anonKey, opts);
