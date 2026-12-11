// The writer's API keys (Stage A, handoff §65): write-only from the apps, never returned.
//
//   - A key arrives once, in a POST to /assistant/keys, is sealed here with AES-GCM under
//     ASSISTANT_KEY_SECRET (a function secret the writer sets; it never leaves the server), and
//     only the ciphertext is stored, in assistant_keys -- a table no client role can read or write
//     at all (20261213_assistant_keys.sql). This module reaches it with the service role, and only
//     ever for the user id the request was verified as.
//   - The seal is bound to "<user id>:<slot>", so a ciphertext moved to another account or slot
//     will not open.
//   - Removing a key overwrites it with nothing (cleared_at set). Nothing keeps the old secret.
//   - The apps learn only whether a slot is set, through assistant_key_status().
//   - No key is ever logged, returned, or put in an error: every provider error passes through
//     scrub() first.
import { KEY_SLOTS, type SlotId } from './models.ts';

export type Sealed = { ciphertext: string; iv: string };

export type KeyStore = {
  put(userId: string, slot: SlotId, sealed: Sealed | null): Promise<void>;
  get(userId: string, slot: SlotId): Promise<Sealed | null>;
};

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const SECRET_MISSING =
  'ASSISTANT_KEY_SECRET is not set on the function (or is shorter than 32 characters), so no key can be stored or read. ' +
  'See supabase/README.md, "Setting the key secret".';

async function aesKey(secret: string): Promise<CryptoKey> {
  if (!secret || secret.length < 32) throw new Error(SECRET_MISSING);
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(secret));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(secret: string, userId: string, slot: SlotId, apiKey: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`${userId}:${slot}`) },
    await aesKey(secret),
    enc.encode(apiKey),
  );
  return { ciphertext: b64(new Uint8Array(ct)), iv: b64(iv) };
}

export async function open(secret: string, userId: string, slot: SlotId, sealed: Sealed): Promise<string> {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: enc.encode(`${userId}:${slot}`) },
      await aesKey(secret),
      unb64(sealed.ciphertext),
    );
    return dec.decode(pt);
  } catch (e) {
    if (e instanceof Error && e.message === SECRET_MISSING) throw e;
    throw new Error(`The stored ${slot} key could not be opened (the key secret may have changed). Enter the key again in Assistant settings.`);
  }
}

/** A plain reason the input is not a usable key, never repeating the input. */
export function keyProblem(apiKey: unknown): string | null {
  if (typeof apiKey !== 'string') return 'No key was sent.';
  const k = apiKey.trim();
  if (k.length < 8) return 'That is too short to be an API key.';
  if (k.length > 500) return 'That is too long to be an API key.';
  if (/\s/.test(k)) return 'That has spaces or line breaks in it; copy the key again on its own.';
  return null;
}

export const isSlot = (s: unknown): s is SlotId => typeof s === 'string' && (KEY_SLOTS as string[]).includes(s);

/** Store, replace or clear a key. Returns only whether the slot is now set. */
export async function setKey(store: KeyStore, secret: string, userId: string, slot: unknown, apiKey: unknown, clear: boolean) {
  if (!isSlot(slot)) return { status: 400, body: { error: 'Unknown key slot.' } };
  if (clear) {
    await store.put(userId, slot, null);
    return { status: 200, body: { slot, set: false } };
  }
  const problem = keyProblem(apiKey);
  if (problem) return { status: 400, body: { error: problem } };
  await store.put(userId, slot, await seal(secret, userId, slot, (apiKey as string).trim()));
  return { status: 200, body: { slot, set: true } };
}

export async function getKey(store: KeyStore, secret: string, userId: string, slot: SlotId): Promise<string | null> {
  const sealed = await store.get(userId, slot);
  return sealed ? open(secret, userId, slot, sealed) : null;
}

/**
 * The service-role store. Every call is scoped to the verified user id passed in. The client is
 * loaded on first use, so the sealing above can be tested with no database package at all.
 */
export async function adminStore(): Promise<KeyStore> {
  const { createClient } = await import('npm:@supabase/supabase-js@2');
  const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    async put(userId, slot, sealed) {
      const now = new Date().toISOString();
      const { error } = await admin.from('assistant_keys').upsert(
        sealed
          ? { user_id: userId, slot, ciphertext: sealed.ciphertext, iv: sealed.iv, set_at: now, cleared_at: null }
          : { user_id: userId, slot, ciphertext: null, iv: null, cleared_at: now },
        { onConflict: 'user_id,slot' },
      );
      if (error) throw new Error(/assistant_keys/.test(error.message) || error.code === '42P01'
        ? 'The key store is missing: paste 20261213_assistant_keys.sql first.' : `The key could not be stored: ${error.message}`);
    },
    async get(userId, slot) {
      const { data, error } = await admin.from('assistant_keys').select('ciphertext, iv').eq('user_id', userId).eq('slot', slot).maybeSingle();
      if (error) throw new Error(`The key store could not be read: ${error.message}`);
      return data?.ciphertext && data?.iv ? { ciphertext: data.ciphertext, iv: data.iv } : null;
    },
  };
}

// Shapes common API keys take, hidden even when the exact key is not known to this call.
const KEY_SHAPES = [
  /\bsk-[A-Za-z0-9_\-]{8,}/g, // OpenAI, Anthropic (sk-ant-…), OpenRouter (sk-or-…), Mistral-style
  /\bAIza[0-9A-Za-z_\-]{20,}/g, // Google
  /\bgsk_[A-Za-z0-9]{10,}/g, // Groq
  /\bpa-[A-Za-z0-9_\-]{10,}/g, // Voyage
  /Bearer\s+[A-Za-z0-9._\-]{8,}/gi,
];

/** Text safe to return or log: known keys and anything key-shaped hidden, and kept short. */
export function scrub(text: string, keys: (string | null | undefined)[] = [], max = 500): string {
  let out = String(text ?? '');
  for (const k of keys) if (k && k.length >= 8) out = out.split(k).join('[key hidden]');
  for (const re of KEY_SHAPES) out = out.replace(re, '[key hidden]');
  return out.length > max ? out.slice(0, max) + '…' : out;
}

/**
 * Only the accounts named in ASSISTANT_ALLOWED_USER_IDS may use the function. Unset means none:
 * it fails closed, so a deployed function answers nobody until the writer names their account.
 */
export function allowed(userId: string, list: string | undefined): boolean {
  const ids = (list ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return ids.includes(userId);
}
