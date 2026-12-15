// Supabase Edge Function: push-pedido-repartidor
// Se dispara mediante Database Webhook en INSERT/UPDATE de `public.pedidos_entregas`.
// Envía una Push Notification (FCM HTTP v1) al repartidor asignado incluso con la APK cerrada.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

interface WebhookPayload {
  type: 'INSERT' | 'UPDATE' | 'DELETE';
  table: string;
  record: {
    id: string;
    repartidor_id?: string | null;
    estado?: string;
    direccion_entrega?: string;
    total_usd?: number;
  } | null;
  old_record?: {
    repartidor_id?: string | null;
  } | null;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getFirebaseAccessToken(serviceAccount: {
  client_email: string;
  private_key: string;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );

  const pemBody = serviceAccount.private_key
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  const keyDer = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0));

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyDer.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );

  const jwt = `${header}.${payload}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`OAuth2 FCM error: ${await tokenRes.text()}`);
  }
  const tokenJson = await tokenRes.json();
  return tokenJson.access_token;
}

Deno.serve(async (req) => {
  try {
    const body = (await req.json()) as WebhookPayload;
    const record = body.record;
    if (!record || !record.repartidor_id) {
      return new Response(JSON.stringify({ skipped: true, reason: 'Sin repartidor_id' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Solo notificar si es un pedido nuevo con repartidor o si se acaba de asignar/cambiar repartidor
    const isNewAssignment =
      body.type === 'INSERT' ||
      (body.type === 'UPDATE' && body.old_record?.repartidor_id !== record.repartidor_id);

    if (!isNewAssignment) {
      return new Response(JSON.stringify({ skipped: true, reason: 'Repartidor sin cambios' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const saRaw = Deno.env.get('FIREBASE_SERVICE_ACCOUNT');
    if (!saRaw) {
      return new Response(JSON.stringify({ error: 'Falta secreto FIREBASE_SERVICE_ACCOUNT' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const serviceAccount = JSON.parse(saRaw);

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    );

    // 1. Obtener profile_id del repartidor asignado
    const { data: rep, error: repErr } = await supabase
      .from('repartidores_datos')
      .select('profile_id')
      .eq('id', record.repartidor_id)
      .maybeSingle();

    if (repErr || !rep?.profile_id) {
      return new Response(JSON.stringify({ skipped: true, reason: 'Repartidor no encontrado' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2. Obtener tokens FCM activos del repartidor
    const { data: tokens, error: tokErr } = await supabase
      .from('user_push_tokens')
      .select('token')
      .eq('user_id', rep.profile_id);

    if (tokErr || !tokens || tokens.length === 0) {
      return new Response(JSON.stringify({ skipped: true, reason: 'Sin tokens FCM registrados' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const accessToken = await getFirebaseAccessToken(serviceAccount);
    const shortId = record.id.slice(0, 8);
    const dir = record.direccion_entrega ? ` · Entrega: ${record.direccion_entrega}` : '';
    const fcmUrl = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;

    // Contar pedidos activos del repartidor para mostrar el número rojo (badge) en el icono de la APK
    const { count: activeCount } = await supabase
      .from('pedidos_entregas')
      .select('id', { count: 'exact', head: true })
      .eq('repartidor_id', record.repartidor_id)
      .in('estado', ['pendiente', 'confirmado', 'en_preparacion', 'en_camino']);
    const badgeCount = Math.max(1, activeCount ?? 1);

    const results = await Promise.all(
      tokens.map(async ({ token }) => {
        const res = await fetch(fcmUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: {
                title: '🛵 ¡Nuevo Pedido Asignado!',
                body: `Pedido #${shortId} listo para entrega${dir}`,
              },
              android: {
                priority: 'HIGH',
                notification: {
                  channel_id: 'levant_orders_channel',
                  sound: 'default',
                  default_vibrate_timings: true,
                  notification_count: badgeCount,
                },
              },
              data: {
                orderId: record.id,
                type: 'pedido_asignado',
              },
            },
          }),
        });

        // Si el token expiró o fue desinstalado, limpiarlo de la BD
        if (res.status === 404 || res.status === 400) {
          const errText = await res.text();
          if (errText.includes('UNREGISTERED') || errText.includes('INVALID_ARGUMENT')) {
            await supabase.from('user_push_tokens').delete().eq('token', token);
          }
          return { token, ok: false, status: res.status };
        }
        return { token, ok: res.ok, status: res.status };
      }),
    );

    return new Response(JSON.stringify({ sent: true, results }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
