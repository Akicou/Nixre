// Instance-wide settings — small key/value state the admin console owns.
//
// `registrationClosed` drives the signup kill switch: the register route
// consults it per request, the admin API mutates it live, and it persists in
// the instance_settings table so container restarts keep the state.
//
// NIXRE_REGISTRATION_CLOSED from the environment is only the initial default
// (used before an admin ever toggles it — deploy scripts like
// no-more-register.sh rely on it). Once the row exists, the DB value is the
// single source of truth so the admin UI can always override.

import { pool } from '../db/pool.js';

let registrationClosed = true;
let disabledPlugins = [];
let loaded = false;

/**
 * Signup default when the admin console has never set a value.
 *
 * Fails closed: an operator who never mentions registration gets a closed
 * instance rather than an open one. This used to be `false`, so a default
 * deployment accepted public signups while the README advertised a closed
 * personal instance — and any account is one step from the admin escalation
 * that the passkey flow used to allow.
 *
 * Set NIXRE_REGISTRATION_CLOSED=false in .env to open signups deliberately.
 */
function envDefaultClosed() {
  const raw = String(process.env.NIXRE_REGISTRATION_CLOSED || '').trim().toLowerCase();
  if (raw === '') return true;
  // Fail closed on typos: only explicit falsey values open registration.
  return !['false', '0', 'no', 'off'].includes(raw);
}

export async function loadInstanceSettings() {
  try {
    const { rows } = await pool.query(
      "SELECT key, value FROM instance_settings WHERE key IN ('registration_closed', 'disabled_plugins')",
    );
    const byKey = Object.fromEntries(rows.map(r => [r.key, r.value]));
    registrationClosed = byKey.registration_closed !== undefined
      ? byKey.registration_closed === 'true'
      : envDefaultClosed();
    if (byKey.disabled_plugins) {
      try {
        const parsed = JSON.parse(byKey.disabled_plugins);
        disabledPlugins = Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : [];
      } catch {
        disabledPlugins = [];
      }
    }
  } catch (err) {
    // Fall back to envDefaultClosed() (which itself fails closed unless
    // NIXRE_REGISTRATION_CLOSED is explicitly false/0/no/off).
    if (err?.code && err.code !== '42P01') {
      console.error('[settings] failed to load instance_settings:', err?.message || err);
    }
    registrationClosed = envDefaultClosed();
  }
  loaded = true;
  return { registrationClosed, disabledPlugins };
}

export function isRegistrationClosed() {
  return loaded ? registrationClosed : envDefaultClosed();
}

export async function setRegistrationClosed(closed) {
  const next = Boolean(closed);
  await pool.query(
    `INSERT INTO instance_settings (key, value, updated_at)
     VALUES ('registration_closed', $1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [next ? 'true' : 'false', Date.now()],
  );
  registrationClosed = next;
  loaded = true;
  return registrationClosed;
}

export function getDisabledPlugins() {
  return [...disabledPlugins];
}

export async function setDisabledPlugins(list) {
  const clean = [...new Set((Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()))];
  await pool.query(
    `INSERT INTO instance_settings (key, value, updated_at)
     VALUES ('disabled_plugins', $1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [JSON.stringify(clean), Date.now()],
  );
  disabledPlugins = clean;
  loaded = true;
  return [...disabledPlugins];
}
