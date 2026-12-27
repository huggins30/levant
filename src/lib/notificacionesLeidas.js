import { supabase } from './supabase';

/**
 * Almacén centralizado de notificaciones leídas por usuario.
 * - Persiste en localStorage separado por userId (evita mezclar cuentas).
 * - Sincroniza con la tabla `public.notificaciones_leidas` en Supabase para que
 *   leer una notificación en Web también la marque como leída en la APK (y viceversa).
 * - Si la tabla SQL aún no ha sido ejecutada en Supabase, funciona sin errores
 *   usando el localStorage separado por usuario.
 */

const LEGACY_KEYS = {
  repartidor: 'levant_repartidor_read_order_ids',
  comercio: 'levant_read_order_ids',
  cliente: 'levant_client_read_order_ids',
};

const SCOPE_EVENTS = {
  repartidor: 'levant_repartidor_read_orders_updated',
  comercio: 'levant_read_orders_updated',
  cliente: 'levant_client_read_orders_updated',
  admin: 'levant_admin_read_orders_updated',
};

let currentUserId = null;
let memoryKeys = new Set(); // Almacena claves con prefijo: `${scope}:${rawKey}`
let syncPromise = null;
let hasSyncedOnce = false;
let remoteUnavailable = false;

function getStorageKey(userId) {
  return `levant_read_notifs_${userId}`;
}

function readLocalSet(storageKey) {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function persistLocalMemory() {
  if (!currentUserId || typeof window === 'undefined') return;
  try {
    // Limitar a las 500 más recientes para no llenar localStorage
    const arr = [...memoryKeys];
    const trimmed = arr.length > 500 ? arr.slice(arr.length - 500) : arr;
    localStorage.setItem(getStorageKey(currentUserId), JSON.stringify(trimmed));
  } catch {
    // Ignorar errores de cuota de almacenamiento
  }
}

function loadLocalForUser(userId) {
  const storageKey = getStorageKey(userId);
  const hasScoped = typeof window !== 'undefined' && localStorage.getItem(storageKey) !== null;
  const set = readLocalSet(storageKey);

  // Migración única de claves legacy si este usuario aún no tiene almacenamiento por cuenta
  if (!hasScoped && typeof window !== 'undefined') {
    Object.entries(LEGACY_KEYS).forEach(([scope, legacyKey]) => {
      try {
        const legacySet = readLocalSet(legacyKey);
        legacySet.forEach((rawKey) => {
          if (rawKey) set.add(`${scope}:${rawKey}`);
        });
      } catch {
        // ignore
      }
    });
  }

  return set;
}

function isMissingTableError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    msg.includes('notificaciones_leidas') ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  );
}

function emitEvents(scopes = [], detail = {}) {
  if (typeof window === 'undefined') return;
  scopes.forEach((scope) => {
    const evtName = SCOPE_EVENTS[scope];
    if (evtName) {
      window.dispatchEvent(new CustomEvent(evtName, { detail }));
    }
  });
  window.dispatchEvent(new CustomEvent('levant_read_state_synced', { detail: { scopes, ...detail } }));
}

async function pushKeysToRemote(keys) {
  if (!currentUserId || remoteUnavailable || !keys || keys.length === 0) return;

  const cleanKeys = [...new Set(keys.filter((k) => typeof k === 'string' && k.trim().length > 0))];
  if (cleanKeys.length === 0) return;

  try {
    const { error: rpcErr } = await supabase.rpc('marcar_notificaciones_leidas', {
      p_keys: cleanKeys,
    });
    if (!rpcErr) return;

    if (isMissingTableError(rpcErr)) {
      // Fallback: intentar upsert directo a la tabla
      const rows = cleanKeys.map((notif_key) => ({
        user_id: currentUserId,
        notif_key,
      }));
      const { error: upErr } = await supabase
        .from('notificaciones_leidas')
        .upsert(rows, { onConflict: 'user_id,notif_key', ignoreDuplicates: true });

      if (upErr && isMissingTableError(upErr)) {
        remoteUnavailable = true;
      }
    }
  } catch {
    // Mantener silencioso para no ensuciar la consola si la migración no se ha corrido
  }
}

/**
 * Inicializa y sincroniza las notificaciones leídas para el usuario autenticado.
 */
export function initReadStateForUser(userId, forceRefresh = false) {
  if (!userId) return Promise.resolve(memoryKeys);

  const isUserSwitch = currentUserId !== userId;
  if (isUserSwitch) {
    currentUserId = userId;
    remoteUnavailable = false;
    hasSyncedOnce = false;
    memoryKeys = loadLocalForUser(userId);
    persistLocalMemory();
    syncPromise = null;
  }

  if (syncPromise) return syncPromise;
  if (hasSyncedOnce && !forceRefresh) return Promise.resolve(memoryKeys);

  const targetUserId = userId;
  syncPromise = (async () => {
    try {
      if (!remoteUnavailable) {
        const { data, error } = await supabase
          .from('notificaciones_leidas')
          .select('notif_key')
          .eq('user_id', targetUserId);

        if (error) {
          if (isMissingTableError(error)) {
            remoteUnavailable = true;
          }
        } else if (currentUserId === targetUserId && Array.isArray(data)) {
          hasSyncedOnce = true;
          const remoteSet = new Set(data.map((row) => row.notif_key).filter(Boolean));
          let changed = false;

          // Incorporar en local lo que ya estaba leído en Supabase (otro dispositivo/sesión)
          remoteSet.forEach((k) => {
            if (!memoryKeys.has(k)) {
              memoryKeys.add(k);
              changed = true;
            }
          });

          // Subir a Supabase claves locales que todavía no estuvieran sincronizadas
          const toUpload = [];
          memoryKeys.forEach((k) => {
            if (!remoteSet.has(k)) toUpload.push(k);
          });
          if (toUpload.length > 0) {
            pushKeysToRemote(toUpload.slice(-200));
          }

          if (changed) {
            persistLocalMemory();
          }
          emitEvents(Object.keys(SCOPE_EVENTS), { synced: true });
        }
      }
    } catch {
      // Fallback silencioso a localStorage por usuario
    } finally {
      syncPromise = null;
    }
    return memoryKeys;
  })();

  return syncPromise;
}

/**
 * Espera la sincronización inicial si ya hay un usuario activo o en curso.
 */
export async function ensureReadStateSynced() {
  if (syncPromise) {
    await syncPromise;
  } else if (currentUserId && !hasSyncedOnce && !remoteUnavailable) {
    await initReadStateForUser(currentUserId);
  }
}

/**
 * Limpia la memoria al cerrar sesión (conservando localStorage separado por userId).
 */
export function resetReadStateMemory() {
  currentUserId = null;
  memoryKeys = new Set();
  syncPromise = null;
  hasSyncedOnce = false;
  remoteUnavailable = false;
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('levant_rep_alerted_keys');
      sessionStorage.removeItem('levant_comercio_alerted_keys');
      sessionStorage.removeItem('levant_client_alerted_keys');
      localStorage.removeItem('levant_comercio_notifs');
      localStorage.removeItem('levant_comercio_selected_order');
    } catch {
      // ignore
    }
  }
}

/**
 * Devuelve un Set con las claves leídas (sin el prefijo `${scope}:`)
 * para compatibilidad con RepartidorAlertas, ComercioAlertas y ClienteAlertas.
 */
export function getScopedReadKeys(scope) {
  const prefix = `${scope}:`;
  const result = new Set();

  // Si aún no se llamó initReadStateForUser, leer legacy en modo degradado
  if (!currentUserId) {
    const legacyKey = LEGACY_KEYS[scope];
    return legacyKey ? readLocalSet(legacyKey) : result;
  }

  memoryKeys.forEach((fullKey) => {
    if (fullKey.startsWith(prefix)) {
      result.add(fullKey.slice(prefix.length));
    }
  });
  return result;
}

export function isScopedOrderRead(scope, rawKey) {
  if (!rawKey) return true;
  if (!currentUserId) {
    const legacyKey = LEGACY_KEYS[scope];
    return legacyKey ? readLocalSet(legacyKey).has(rawKey) : false;
  }
  return memoryKeys.has(`${scope}:${rawKey}`);
}

export function markScopedOrdersAsRead(scope, rawKeys = [], detail = {}) {
  const cleanRaw = [...new Set(rawKeys.filter((k) => k && String(k).trim().length > 0).map(String))];
  if (cleanRaw.length === 0) return;

  if (!currentUserId) {
    const legacyKey = LEGACY_KEYS[scope];
    if (legacyKey && typeof window !== 'undefined') {
      try {
        const set = readLocalSet(legacyKey);
        cleanRaw.forEach((k) => set.add(k));
        localStorage.setItem(legacyKey, JSON.stringify([...set]));
      } catch {
        // ignore
      }
    }
    emitEvents([scope], detail);
    return;
  }

  const fullKeys = cleanRaw.map((k) => `${scope}:${k}`);
  fullKeys.forEach((fk) => memoryKeys.add(fk));
  persistLocalMemory();

  // Notificar a toda la UI al instante (0ms)
  emitEvents([scope], detail);

  // Persistir en Supabase para sincronización Web ↔ APK y futuras sesiones
  pushKeysToRemote(fullKeys);
}
