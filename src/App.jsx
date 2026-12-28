import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './lib/supabase';

// ── Módulos por rol ──────────────────────────────────────────────
import ClienteForm      from './components/cliente/ClienteForm';
import ReportePago      from './components/cliente/ReportePago';
import TiendasCliente  from './components/cliente/TiendasCliente';
import HistorialCliente from './components/cliente/HistorialCliente';
import ComercioPanel    from './components/comercio/ComercioPanel';
import RepartidorPanel  from './components/repartidor/RepartidorPanel';
import AdminPanel      from './components/admin/AdminPanel';
import Login            from './components/auth/Login';
import Dashboard        from './components/dashboard/Dashboard';
import RastreoPedidoNeumorphic from './components/cliente/RastreoPedidoNeumorphic';
import ClienteAlertas    from './components/cliente/ClienteAlertas';
import RepartidorAlertas from './components/repartidor/RepartidorAlertas';
import PedidosRealtimeBadge from './components/common/PedidosRealtimeBadge';
import { usePedidosRealtime } from './hooks/usePedidosRealtime';
import { initNativeNotifications, clearNativeAppBadge, setNativeAppBadge } from './lib/nativeNotifications';
import { initPushNotifications, unregisterPushNotifications } from './lib/pushNotifications';
import {
  initReadStateForUser,
  ensureReadStateSynced,
  resetReadStateMemory,
  getScopedReadKeys,
  isScopedOrderRead,
  markScopedOrdersAsRead,
} from './lib/notificacionesLeidas';
import {
  getRepartidorReadOrderIds,
  markRepartidorOrderAsRead,
  clearRepartidorAlertMemory,
} from './components/repartidor/RepartidorAlertas';
import {
  getReadOrderIds,
  isOrderRead,
  markOrderAsRead,
  clearComercioAlertMemory,
} from './components/comercio/ComercioAlertas';
import {
  getClientReadOrderIds,
  clearClientAlertMemory,
} from './components/cliente/ClienteAlertas';

import {
  LayoutDashboard,
  Zap,
  Store,
  User,
  CreditCard,
  Bike,
  PackageSearch,
  LogOut,
  ShieldCheck,
  Car,
  Menu,
  X,
  ChevronDown,
  ClipboardList,
  MailCheck,
} from 'lucide-react';

import './App.css';

// ── Navegación por rol ───────────────────────────────────────────
const ROL_TABS = {
  cliente: [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'tracking',  label: 'Rastreo & Chat', icon: Zap },
    { id: 'tiendas',   label: 'Hacer Pedidos', icon: Store },
    { id: 'perfil',    label: 'Mi Perfil', icon: User },
    { id: 'historial', label: 'Mis Pedidos', icon: ClipboardList },
    { id: 'pago',      label: 'Reportar Pago', icon: CreditCard },
  ],
  comercio: [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'panel',     label: 'Panel Comercio', icon: Store },
  ],
  repartidor: [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'pedidos',   label: 'Recibir Pedidos', icon: PackageSearch },
    { id: 'panel',     label: 'Panel Repartidor', icon: Bike },
  ],
  // ── Admin: Acceso total a gestión de la plataforma ──
  admin: [
    { id: 'panel',        label: 'Admin Panel', icon: ShieldCheck },
    { id: 'activaciones', label: 'Activar Cuentas', icon: MailCheck },
    { id: 'comercios',    label: 'Comercios', icon: Store },
    { id: 'repartidores', label: 'Repartidores', icon: Bike },
    { id: 'vehiculos',    label: 'Tipos Vehículo', icon: Car },
  ],
};

export default function App() {
  const [session, setSession]         = useState(null);
  const [perfil, setPerfil]           = useState(null);
  const [tab, setTab]                 = useState('dashboard');
  const [pagoPedidoId, setPagoPedidoId] = useState(null);
  const [trackingOrderId, setTrackingOrderId] = useState(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [globalOrderToast, setGlobalOrderToast] = useState(null);
  const [comercioId, setComercioId] = useState(null);
  const initializedTabForUserRef = useRef(null);

  const handleIncomingNewOrder = useCallback((orderData) => {
    const shortId = orderData?.id ? orderData.id.slice(0, 8) : '--------';
    const total = orderData?.total_usd ? `$${Number(orderData.total_usd).toFixed(2)} USD` : '';
    setGlobalOrderToast({
      id: orderData.id,
      shortId,
      total,
      direccion: orderData.direccion_entrega || '',
      timestamp: new Date().toISOString()
    });
    setTimeout(() => {
      setGlobalOrderToast((prev) => (prev?.id === orderData.id ? null : prev));
    }, 12000);
  }, []);

  const shouldAlertGlobalOrder = useCallback((orderData) => {
    if (!orderData?.id || !perfil?.rol) return false;
    if (perfil.rol === 'admin') {
      return !isScopedOrderRead('admin', orderData.id);
    }
    if (perfil.rol === 'comercio') {
      if (!comercioId || orderData.comercio_id !== comercioId) return false;
      return !isOrderRead(orderData.id, 'nuevo');
    }
    return false;
  }, [perfil?.rol, comercioId]);

  // ── Alerta en tiempo real para nuevos pedidos (solo admin y comercio propio) ──
  // Repartidor y Cliente gestionan sus alertas filtradas y sin duplicados en RepartidorAlertas / ClienteAlertas.
  const {
    hasNewOrder,
    newOrdersCount,
    resetNotification,
    setHasNewOrder,
    setNewOrdersCount,
  } = usePedidosRealtime({
    enabled: Boolean(session?.user && (perfil?.rol === 'admin' || (perfil?.rol === 'comercio' && comercioId))),
    table: 'pedidos_entregas',
    filter: perfil?.rol === 'comercio' && comercioId ? `comercio_id=eq.${comercioId}` : undefined,
    playSound: true,
    shouldAlert: shouldAlertGlobalOrder,
    onNewOrder: handleIncomingNewOrder,
  });

  // ── Sincronizar contador real de pedidos NO LEÍDOS (estilo WhatsApp) ──
  const syncUnreadOrdersCount = useCallback(async () => {
    const uid = session?.user?.id;
    const currentRol = perfil?.rol;
    if (!uid || !currentRol) return;

    try {
      await ensureReadStateSynced();
      let unreadCount = 0;

      if (currentRol === 'repartidor') {
        const { data: rep } = await supabase
          .from('repartidores_datos')
          .select('id')
          .eq('profile_id', uid)
          .maybeSingle();

        if (rep?.id) {
          const { data: activeOrders } = await supabase
            .from('pedidos_entregas')
            .select('id, estado')
            .eq('repartidor_id', rep.id)
            .in('estado', ['pendiente', 'confirmado', 'en_preparacion', 'en_camino']);

          const readIds = getRepartidorReadOrderIds();
          unreadCount = (activeOrders ?? []).filter(
            (p) => !readIds.has(`${p.id}-asignado`)
          ).length;
        }
      } else if (currentRol === 'comercio') {
        let targetComId = comercioId;
        if (!targetComId) {
          const { data: com } = await supabase
            .from('comercios_datos')
            .select('id')
            .eq('profile_id', uid)
            .maybeSingle();
          targetComId = com?.id || null;
          if (targetComId) setComercioId(targetComId);
        }

        if (targetComId) {
          const { data: pendingOrders } = await supabase
            .from('pedidos_entregas')
            .select('id, estado')
            .eq('comercio_id', targetComId)
            .in('estado', ['pendiente', 'confirmado']);

          const readIds = getReadOrderIds();
          unreadCount = (pendingOrders ?? []).filter((p) => !readIds.has(p.id)).length;
        }
      } else if (currentRol === 'admin') {
        const { data: pendingOrders } = await supabase
          .from('pedidos_entregas')
          .select('id, estado')
          .eq('estado', 'pendiente');

        const adminReadIds = getScopedReadKeys('admin');
        unreadCount = (pendingOrders ?? []).filter((p) => !adminReadIds.has(p.id)).length;
      } else if (currentRol === 'cliente') {
        const { data: clientOrders } = await supabase
          .from('pedidos_entregas')
          .select('id, estado, repartidor_id')
          .eq('cliente_id', uid)
          .neq('estado', 'cancelado')
          .order('created_at', { ascending: false })
          .limit(20);

        const clientReadIds = getClientReadOrderIds();
        (clientOrders ?? []).forEach((p) => {
          if (p.repartidor_id && !clientReadIds.has(`${p.id}-repartidor`)) unreadCount += 1;
          if (p.estado === 'en_camino' && !clientReadIds.has(`${p.id}-en_camino`)) unreadCount += 1;
          if (p.estado === 'entregado' && !clientReadIds.has(`${p.id}-entregado`)) unreadCount += 1;
        });
      }

      setNewOrdersCount(unreadCount);
      setHasNewOrder(unreadCount > 0);
      setNativeAppBadge(unreadCount);
    } catch (err) {
      console.warn('[App] Error sincronizando contador de pedidos no leídos:', err);
    }
  }, [session?.user?.id, perfil?.rol, comercioId, setHasNewOrder, setNewOrdersCount]);

  useEffect(() => {
    if (!session?.user?.id || !perfil?.rol) return;
    syncUnreadOrdersCount();

    const onSyncEvent = () => syncUnreadOrdersCount();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        initReadStateForUser(session.user.id, true).finally(() => syncUnreadOrdersCount());
      }
    };

    window.addEventListener('levant_repartidor_read_orders_updated', onSyncEvent);
    window.addEventListener('levant_read_orders_updated', onSyncEvent);
    window.addEventListener('levant_client_read_orders_updated', onSyncEvent);
    window.addEventListener('levant_admin_read_orders_updated', onSyncEvent);
    window.addEventListener('levant_read_state_synced', onSyncEvent);
    window.addEventListener('levant_repartidor_alert_event', onSyncEvent);
    window.addEventListener('levant_repartidor_asignado', onSyncEvent);
    window.addEventListener('levant_nuevo_pedido_global', onSyncEvent);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.removeEventListener('levant_repartidor_read_orders_updated', onSyncEvent);
      window.removeEventListener('levant_read_orders_updated', onSyncEvent);
      window.removeEventListener('levant_client_read_orders_updated', onSyncEvent);
      window.removeEventListener('levant_admin_read_orders_updated', onSyncEvent);
      window.removeEventListener('levant_read_state_synced', onSyncEvent);
      window.removeEventListener('levant_repartidor_alert_event', onSyncEvent);
      window.removeEventListener('levant_repartidor_asignado', onSyncEvent);
      window.removeEventListener('levant_nuevo_pedido_global', onSyncEvent);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session?.user?.id, perfil?.rol, syncUnreadOrdersCount]);

  // Helper para identificar qué pestaña representa pedidos según el rol del usuario
  const isOrderTabForRole = (tabId, currentRol) => {
    if (currentRol === 'repartidor') return tabId === 'pedidos';
    if (currentRol === 'comercio')   return tabId === 'panel';
    if (currentRol === 'cliente')    return tabId === 'historial';
    if (currentRol === 'admin')      return tabId === 'panel';
    return false;
  };

  const handleSelectTab = (tabId) => {
    setTab(tabId);
    const currentRol = perfil?.rol ?? 'cliente';
    if (isOrderTabForRole(tabId, currentRol)) {
      // Mantener siempre el conteo real de notificaciones no leídas hasta que se abran/lean
      syncUnreadOrdersCount();
    }
  };

  const handleGoToPago = (id) => {
    setPagoPedidoId(id || null);
    handleSelectTab('pago');
  };

  const handleGoToTracking = (id) => {
    if (id) setTrackingOrderId(id);
    handleSelectTab('tracking');
  };

  const handleViewIncomingOrder = (orderId) => {
    const currentRol = perfil?.rol ?? 'cliente';
    setGlobalOrderToast(null);
    if (orderId) {
      if (currentRol === 'repartidor') markRepartidorOrderAsRead(orderId, 'asignado');
      else if (currentRol === 'comercio') markOrderAsRead(orderId, 'nuevo');
      else if (currentRol === 'admin') markScopedOrdersAsRead('admin', [orderId], { orderId });
    }
    syncUnreadOrdersCount();
    if (currentRol === 'repartidor') {
      handleSelectTab('pedidos');
    } else if (currentRol === 'comercio' || currentRol === 'admin') {
      handleSelectTab('panel');
    } else {
      handleGoToTracking(orderId);
    }
  };

  const handleSignOut = async () => {
    await unregisterPushNotifications();
    resetReadStateMemory();
    clearRepartidorAlertMemory();
    clearComercioAlertMemory();
    clearClientAlertMemory();
    setComercioId(null);
    setGlobalOrderToast(null);
    resetNotification();
    clearNativeAppBadge();
    await supabase.auth.signOut();
  };

  // ── Inicializar notificaciones nativas de Android / APK ─────────
  useEffect(() => {
    initNativeNotifications();
  }, []);

  // ── Registrar Push Notifications (FCM) mientras haya sesión abierta ─
  useEffect(() => {
    if (!session?.user?.id) return;
    initPushNotifications(session.user.id, () => {
      const currentRol = perfil?.rol ?? 'cliente';
      if (currentRol === 'repartidor') handleSelectTab('pedidos');
      else if (currentRol === 'comercio' || currentRol === 'admin') handleSelectTab('panel');
      else handleSelectTab('historial');
    });
  }, [session?.user?.id, perfil?.rol]);

  // ── Auth listener ───────────────────────────────────────────────
  useEffect(() => {
    let isMounted = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!isMounted) return;
        setSession(data?.session ?? null);
        setLoadingAuth(false);
      })
      .catch((err) => {
        console.warn('Error recuperando sesión inicial:', err);
        if (isMounted) setLoadingAuth(false);
      });

    // Fallback de seguridad: si tras 4 segundos no hay respuesta de auth, liberar loading
    const timer = setTimeout(() => {
      if (isMounted) setLoadingAuth(false);
    }, 4000);

    const { data: authListener } = supabase.auth.onAuthStateChange((_e, s) => {
      if (!isMounted) return;
      setSession((prev) => {
        // Evitar re-renders innecesarios al restaurar foco / refrescar token para el mismo usuario
        if (prev?.user?.id && s?.user?.id && prev.user.id === s.user.id && prev.access_token === s.access_token) {
          return prev;
        }
        return s;
      });
      if (!s) {
        setPerfil(null);
        setComercioId(null);
        initializedTabForUserRef.current = null;
        resetReadStateMemory();
        clearRepartidorAlertMemory();
        clearComercioAlertMemory();
        clearClientAlertMemory();
      }
    });

    return () => {
      isMounted = false;
      clearTimeout(timer);
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  // ── Cargar rol y sincronizar notificaciones leídas del usuario ──
  const sessionUserId = session?.user?.id || null;
  useEffect(() => {
    if (!sessionUserId) return;
    initReadStateForUser(sessionUserId);
    try {
      localStorage.removeItem(`levant_rol_view_${sessionUserId}`);
    } catch (_) {}
    supabase
      .from('profiles')
      .select('*')
      .eq('id', sessionUserId)
      .single()
      .then(({ data, error }) => {
        if (error) {
          console.error('Error cargando perfil:', error.message);
        }
        if (data && (data.rol === 'comercio' || data.rol === 'repartidor') && data.correo_activado === false) {
          supabase.auth.signOut();
          alert('Tu cuenta está registrada pero aún no ha sido activada por el Administrador.');
          return;
        }
        setPerfil(data);
        // Fijar la pestaña inicial SOLO una vez por sesión de usuario para no cerrar modales al minimizar/volver
        if (initializedTabForUserRef.current !== sessionUserId) {
          initializedTabForUserRef.current = sessionUserId;
          const userRol = data?.rol ?? 'cliente';
          setTab(userRol === 'admin' ? 'panel' : (ROL_TABS[userRol]?.[0]?.id ?? 'dashboard'));
        }
      });
  }, [sessionUserId]);

  // ── Loaders ─────────────────────────────────────────────────────
  if (loadingAuth) return (
    <div className="app-loading"><span className="app-spinner" /></div>
  );

  if (!session) return <Login />;

  const rol = perfil?.rol ?? 'cliente';
  const tabs = ROL_TABS[rol] ?? ROL_TABS.cliente;

  const ROL_LABELS = {
    cliente:    '👤 CLIENTE',
    comercio:   '🏪 COMERCIO',
    repartidor: '🛵 REPARTIDOR',
    admin:      '🛡️ ADMIN',
  };

  // ── JSX ──────────────────────────────────────────────────────────
  return (
    <div className="app-root">
      {/* Alertas en tiempo real para cliente cuando se asigna un repartidor */}
      <ClienteAlertas
        session={session}
        rol={rol}
        onGoToTracking={handleGoToTracking}
      />

      {/* Alertas en tiempo real para repartidor cuando se asigna un pedido o recibe valoración */}
      <RepartidorAlertas
        session={session}
        rol={rol}
        onGoToPedidos={(orderId) => {
          handleSelectTab('pedidos');
          if (orderId && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('levant_focus_pedido', { detail: { orderId } }));
          }
        }}
        onGoToHistorial={() => handleSelectTab('panel')}
      />

      {/* Alerta flotante global de nuevo pedido entrante (todos los roles) */}
      {globalOrderToast && (
        <div className="ca-toasts-container" style={{ zIndex: 100000 }}>
          <div className="ca-toast" role="alert" style={{ borderLeft: '4px solid #ef4444' }}>
            <div className="ca-toast-top-glow" style={{ background: 'linear-gradient(90deg, #ef4444, #f59e0b)' }} />
            <div className="ca-toast-main">
              <div className="ca-toast-icon-wrap" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444' }}>
                <span className="ca-toast-pulse" style={{ borderColor: '#ef4444' }} />
                <span>🛍️</span>
              </div>
              <div className="ca-toast-content">
                <div className="ca-toast-meta">
                  <span className="ca-toast-badge" style={{ background: 'rgba(239, 68, 68, 0.2)', color: '#f87171' }}>
                    ¡Nuevo Pedido!
                  </span>
                  <button
                    type="button"
                    className="ca-toast-close"
                    onClick={() => {
                      const idToRead = globalOrderToast.id;
                      const currentRol = perfil?.rol ?? 'cliente';
                      if (idToRead) {
                        if (currentRol === 'repartidor') markRepartidorOrderAsRead(idToRead, 'asignado');
                        else if (currentRol === 'comercio') markOrderAsRead(idToRead, 'nuevo');
                        else if (currentRol === 'admin') markScopedOrdersAsRead('admin', [idToRead], { orderId: idToRead });
                      }
                      setGlobalOrderToast(null);
                    }}
                    title="Cerrar y marcar como leída"
                  >
                    ✕
                  </button>
                </div>
                <h4 className="ca-toast-title">
                  Pedido #{globalOrderToast.shortId} {globalOrderToast.total && `· ${globalOrderToast.total}`}
                </h4>
                {globalOrderToast.direccion && (
                  <p className="ca-toast-body-text">
                    📍 {globalOrderToast.direccion}
                  </p>
                )}
                <div className="ca-toast-actions">
                  <button
                    type="button"
                    className="ca-toast-btn-action"
                    style={{ background: 'linear-gradient(135deg, #ef4444, #dc2626)' }}
                    onClick={() => handleViewIncomingOrder(globalOrderToast.id)}
                  >
                    Ver Pedidos →
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Topbar adaptada de acuerdo a cada usuario */}
      <header className="app-mobile-topbar">
        <button
          type="button"
          className="app-mobile-menu-trigger"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-label="Abrir menú de navegación"
          title="Menú de navegación"
        >
          <div className="app-mobile-menu-hamburger">
            <Menu size={18} strokeWidth={2.2} />
            <PedidosRealtimeBadge active={hasNewOrder} count={newOrdersCount} variant="counter" />
          </div>
          <div className="app-mobile-logo-circle">
            <img src="/logo.png" alt="Levant" className="app-mobile-logo-img" />
          </div>
          <span className="app-mobile-brand-name">Levant</span>
          <ChevronDown size={14} className={`app-mobile-menu-chevron ${mobileMenuOpen ? 'app-mobile-menu-chevron--open' : ''}`} />
        </button>

        <div className="app-mobile-topbar-right">
          {rol === 'comercio' ? (
            <button
              type="button"
              className="app-mobile-role-badge app-mobile-role-badge--comercio"
              onClick={() => handleSelectTab('panel')}
              title="Panel de comercio"
            >
              <Store size={13} strokeWidth={2.2} />
              <span>Comercio</span>
            </button>
          ) : rol === 'repartidor' ? (
            <button
              type="button"
              className="app-mobile-role-badge app-mobile-role-badge--repartidor"
              onClick={() => handleSelectTab('panel')}
              title="Panel de repartidor"
            >
              <Bike size={13} strokeWidth={2.2} />
              <span>Repartidor</span>
            </button>
          ) : rol === 'admin' ? (
            <button
              type="button"
              className="app-mobile-role-badge app-mobile-role-badge--admin"
              onClick={() => handleSelectTab('panel')}
              title="Panel Admin"
            >
              <ShieldCheck size={13} strokeWidth={2.2} />
              <span>Admin</span>
            </button>
          ) : (
            <button
              type="button"
              className="app-mobile-role-badge app-mobile-role-badge--cliente"
              onClick={() => handleSelectTab('perfil')}
              title="Mi perfil de cliente"
            >
              <User size={13} strokeWidth={2.2} />
              <span>Cliente</span>
            </button>
          )}
        </div>
      </header>

      {/* Menú Drawer Responsivo accesible desde el icono Levant para todos los usuarios */}
      {mobileMenuOpen && (
        <>
          <div
            className="app-mobile-drawer-backdrop"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="app-mobile-drawer" role="dialog" aria-modal="true" aria-label="Menú principal">
            {/* Cabecera del menú */}
            <div className="app-mobile-drawer-header">
              <div className="app-mobile-drawer-brand">
                <div className="app-mobile-logo-circle">
                  <img src="/logo.png" alt="Levant" className="app-mobile-logo-img" />
                </div>
                <span className="app-mobile-brand-name">Levant</span>
              </div>
              <button
                type="button"
                className="app-mobile-drawer-close"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Cerrar menú"
                title="Cerrar menú"
              >
                <X size={18} strokeWidth={2.2} />
              </button>
            </div>

            {/* Perfil del usuario */}
            <div className="app-mobile-drawer-user">
              <div className="app-mobile-drawer-avatar">
                {perfil?.nombre_completo ? perfil.nombre_completo.charAt(0).toUpperCase() : 'U'}
              </div>
              <div className="app-mobile-drawer-user-info">
                <span className="app-mobile-drawer-user-name">
                  {perfil?.nombre_completo || session?.user?.email || 'Usuario'}
                </span>
                <span className={`app-mobile-drawer-user-role app-mobile-drawer-user-role--${rol}`}>
                  {ROL_LABELS[rol] || rol.toUpperCase()}
                </span>
              </div>
            </div>

            {/* Lista de navegación con todas las pestañas */}
            <nav className="app-mobile-drawer-nav" role="tablist">
              <span className="app-mobile-drawer-nav-title">Secciones</span>
              {tabs.map((t) => {
                const IconComp = t.icon;
                const isActive = tab === t.id;
                const isOrdersTab = isOrderTabForRole(t.id, rol);
                return (
                  <button
                    key={t.id}
                    id={`drawer-tab-${t.id}`}
                    role="tab"
                    aria-selected={isActive}
                    className={`app-mobile-drawer-item ${isActive ? 'app-mobile-drawer-item--active' : ''}`}
                    style={{
                      '--tab-color': t.color,
                      '--tab-bg': t.bg,
                      '--tab-border': t.border,
                      '--tab-glow': t.glow,
                    }}
                    onClick={() => {
                      handleSelectTab(t.id);
                      setMobileMenuOpen(false);
                    }}
                  >
                    <span className="app-tab-icon-wrap">
                      {IconComp && <IconComp size={18} strokeWidth={2} className="app-tab-icon" />}
                      <PedidosRealtimeBadge
                        active={hasNewOrder && isOrdersTab}
                        count={newOrdersCount}
                        variant="counter"
                      />
                    </span>
                    <span className="app-mobile-drawer-item-label">{t.label}</span>
                    {isActive && <span className="app-mobile-drawer-item-dot" />}
                  </button>
                );
              })}
            </nav>

            {/* Footer con Cerrar Sesión */}
            <div className="app-mobile-drawer-footer">
              <button
                type="button"
                className="app-mobile-drawer-logout"
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleSignOut();
                }}
              >
                <LogOut size={16} strokeWidth={2} />
                <span>Cerrar Sesión</span>
              </button>
            </div>
          </aside>
        </>
      )}

      {/* Sidebar */}
      <aside className="app-sidebar">
        <div className="app-sidebar-top">
          <span className="app-logo">
            <div className="app-logo-circle">
              <img src="/logo.png" alt="Levant" className="app-logo-img" />
            </div>
            <span className="app-logo-text">Levant</span>
          </span>

          <nav className="app-tabs" role="tablist">
            {tabs.map(t => {
              const IconComp = t.icon;
              const isActive = tab === t.id;
              const isOrdersTab = isOrderTabForRole(t.id, rol);
              return (
                <button
                  key={t.id}
                  id={`tab-${t.id}`}
                  role="tab"
                  aria-selected={isActive}
                  className={`app-tab ${isActive ? 'app-tab--active' : ''}`}
                  onClick={() => handleSelectTab(t.id)}
                >
                  <span className="app-tab-icon-wrap">
                    {IconComp && <IconComp size={18} strokeWidth={2} className="app-tab-icon" />}
                    <PedidosRealtimeBadge
                      active={hasNewOrder && isOrdersTab}
                      count={newOrdersCount}
                      variant="counter"
                    />
                  </span>
                  <span className="app-tab-label">{t.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Botón cerrar sesión — visible solo en mobile (bottom nav) */}
          <button
            id="btn-logout-mobile"
            className="app-tab-logout-mobile"
            onClick={handleSignOut}
            title="Cerrar Sesión"
          >
            <span className="app-tab-icon-wrap">
              <LogOut size={18} strokeWidth={2} className="app-tab-icon" />
            </span>
            <span className="app-tab-label">Salir</span>
          </button>
        </div>

        <div className="app-sidebar-bottom">
          <span className={`app-rol-badge app-rol-badge--${rol}`}>
            {rol === 'cliente'    && <User size={14} strokeWidth={2.2} />}
            {rol === 'comercio'  && <Store size={14} strokeWidth={2.2} />}
            {rol === 'repartidor'&& <Bike size={14} strokeWidth={2.2} />}
            {rol === 'admin'     && <ShieldCheck size={14} strokeWidth={2.2} />}
            <span>{rol.toUpperCase()}</span>
          </span>
          <button id="btn-logout" className="app-logout"
            onClick={handleSignOut}>
            <LogOut size={16} strokeWidth={2.1} />
            <span>Cerrar Sesión</span>
          </button>
        </div>
      </aside>

      {/* Main */}
      <main className="app-main">
        {/* ── DASHBOARD (todos los roles) ── */}
        {tab === 'dashboard' && (
          <Dashboard
            session={session}
            rol={rol}
            onSignOut={handleSignOut}
            onGoToProfile={() => handleSelectTab(rol === 'cliente' ? 'perfil' : 'panel')}
            onGoToTracking={handleGoToTracking}
            onGoToPedidos={() => handleSelectTab('pedidos')}
            onGoToHistorial={() => handleSelectTab(rol === 'cliente' ? 'historial' : 'panel')}
            onGoToPago={handleGoToPago}
            onGoToTiendas={() => handleSelectTab('tiendas')}
          />
        )}

        {/* ── CLIENTE ── */}
        {rol === 'cliente' && tab === 'tracking'  && (
          <RastreoPedidoNeumorphic session={session} initialOrderId={trackingOrderId} />
        )}
        {rol === 'cliente' && tab === 'tiendas'   && <TiendasCliente session={session} onGoToPago={handleGoToPago} />}
        {rol === 'cliente' && tab === 'perfil'    && <ClienteForm      session={session} />}
        {rol === 'cliente' && tab === 'historial' && (
          <HistorialCliente
            session={session}
            onGoToPago={(id) => {
              handleGoToPago(id);
            }}
          />
        )}
        {rol === 'cliente' && tab === 'pago'      && (
          <ReportePago
            session={session}
            pedidoId={pagoPedidoId}
            onReported={() => {
              setPagoPedidoId(null);
              setTab('dashboard');
            }}
          />
        )}

        {/* ── COMERCIO ── */}
        {rol === 'comercio'   && tab === 'panel' && <ComercioPanel   session={session} />}

        {/* ── REPARTIDOR ── */}
        {rol === 'repartidor' && tab === 'pedidos' && <RepartidorPanel session={session} initialTab="pedidos" />}
        {rol === 'repartidor' && tab === 'panel'   && <RepartidorPanel session={session} initialTab="perfil" />}

        {/* ── ADMIN ── panel único sincronizado con la barra lateral */}
        {rol === 'admin' && (
          <AdminPanel
            session={session}
            currentTab={tab}
            onTabChange={(newTab) => setTab(newTab)}
          />
        )}
      </main>
    </div>
  );
}
