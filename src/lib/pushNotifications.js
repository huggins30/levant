import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from './supabase';
import { initNativeNotifications, sendNativeNotification } from './nativeNotifications';

const TOKEN_STORAGE_KEY = 'levant_fcm_token';
let listenersRegistered = false;

async function saveTokenToSupabase(token) {
  if (!token) return;
  try {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignorar error de storage
  }

  try {
    const { error } = await supabase.rpc('registrar_push_token', {
      p_token: token,
      p_platform: Capacitor.getPlatform(),
    });
    if (error) {
      console.warn('[PushNotifications] Error registrando token en Supabase:', error.message);
    }
  } catch (err) {
    console.warn('[PushNotifications] Error RPC registrar_push_token:', err);
  }
}

/**
 * Inicializa Push Notifications (FCM) en la APK cuando el usuario tiene sesión abierta.
 * Permite recibir alertas de nuevos pedidos aunque la APK esté completamente cerrada.
 */
export async function initPushNotifications(userId, onNotificationTap) {
  if (!userId || !Capacitor.isNativePlatform()) return;

  try {
    await initNativeNotifications();

    let permStatus = await PushNotifications.checkPermissions();
    if (permStatus.receive === 'prompt') {
      permStatus = await PushNotifications.requestPermissions();
    }
    if (permStatus.receive !== 'granted') {
      console.warn('[PushNotifications] Permiso de notificaciones push denegado.');
      return;
    }

    if (!listenersRegistered) {
      listenersRegistered = true;

      PushNotifications.addListener('registration', async (token) => {
        await saveTokenToSupabase(token?.value);
      });

      PushNotifications.addListener('registrationError', (err) => {
        console.warn('[PushNotifications] Error en registro FCM (¿falta google-services.json?):', err);
      });

      // Si llega un push mientras la app está abierta en primer plano
      PushNotifications.addListener('pushNotificationReceived', (notification) => {
        sendNativeNotification({
          title: notification.title || '🛵 ¡Nuevo Pedido Asignado!',
          body: notification.body || 'Tienes un nuevo pedido asignado',
          id: notification.data?.orderId || Date.now(),
          data: notification.data || {},
        });
      });

      // Si el usuario toca la notificación con la app cerrada o en segundo plano
      PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
        const orderId = action?.notification?.data?.orderId;
        if (typeof onNotificationTap === 'function') {
          onNotificationTap(orderId);
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('levant_push_tap', { detail: { orderId } }));
        }
      });
    }

    await PushNotifications.register();

    // Si ya teníamos un token guardado, re-asociarlo a la sesión actual
    try {
      const cachedToken = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (cachedToken) {
        await saveTokenToSupabase(cachedToken);
      }
    } catch {
      // Ignorar
    }
  } catch (err) {
    console.warn('[PushNotifications] No se pudo inicializar push nativo:', err);
  }
}

/**
 * Elimina el token FCM de Supabase al cerrar sesión para dejar de recibir alertas.
 */
export async function unregisterPushNotifications() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) {
      await supabase.rpc('eliminar_push_token', { p_token: token });
    }
  } catch (err) {
    console.warn('[PushNotifications] Error eliminando token al cerrar sesión:', err);
  }
}
