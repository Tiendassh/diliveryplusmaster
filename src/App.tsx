import { useCallback, useEffect, useMemo, useState } from 'react';
import { TopNav, type AppSection } from './components/TopNav';
import { HeroLanding } from './components/HeroLanding';
import { OperationsWorkspace } from './components/OperationsWorkspace';
import { ProfilesView } from './components/ProfilesView';
import { PilotRoadmapView } from './components/PilotRoadmapView';
import { CreateOrderModal } from './components/CreateOrderModal';
import {
  assignOrder,
  clearSandboxData,
  createOrder,
  createProfile,
  deleteProfile,
  fetchPilotState,
  seedSandboxData,
  transitionOrder,
  updateRiderAvailability,
  updateWeatherReport,
} from './services/pilotApi';
import {
  ROLE_LABELS,
  type DeliveryOrder,
  type OrderStatus,
  type OrderUrgency,
  type PilotMetrics,
  type PilotProfile,
  type RiderAvailability,
  type UserRole,
  type VehicleType,
  type WeatherCondition,
  type WeatherReport,
} from './domain/dispatch';

export default function App() {
  const [activeSection, setActiveSection] = useState<AppSection>('inicio');
  const [activeRole, setActiveRole] = useState<UserRole>('admin');
  const [activeProfileId, setActiveProfileId] = useState<string>('');
  const [profiles, setProfiles] = useState<PilotProfile[]>([]);
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  const [metrics, setMetrics] = useState<PilotMetrics | null>(null);
  const [weatherReport, setWeatherReport] = useState<WeatherReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [createOrderOpen, setCreateOrderOpen] = useState<boolean>(false);

  const loadState = useCallback(async (role: UserRole, profileId?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPilotState(role, profileId);
      setProfiles(data.profiles);
      setOrders(data.orders);
      setMetrics(data.metrics);
      setWeatherReport(data.weatherReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de conexión con el servidor.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      setActiveSection('operacion');
    }
  }, []);

  useEffect(() => {
    let resolvedId = activeProfileId;
    if (activeRole !== 'admin') {
      const candidates = profiles.filter((p) => p.role === activeRole && p.active);
      if (!candidates.some((c) => c.id === resolvedId)) {
        resolvedId = candidates[0]?.id ?? '';
        if (resolvedId !== activeProfileId) {
          setActiveProfileId(resolvedId);
        }
      }
    } else {
      resolvedId = '';
    }
    loadState(activeRole, resolvedId || undefined);
  }, [activeRole, activeProfileId, loadState]);

  const requesters = useMemo(
    () =>
      profiles.filter(
        (p) =>
          p.active &&
          (p.role === 'comercio' || p.role === 'emprendedor' || p.role === 'admin')
      ),
    [profiles]
  );

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId]
  );

  function handleChangeRole(nextRole: UserRole, explicitProfileId?: string) {
    setActiveRole(nextRole);
    if (nextRole === 'admin') {
      setActiveProfileId('');
      return;
    }
    if (explicitProfileId) {
      setActiveProfileId(explicitProfileId);
      return;
    }
    const firstMatch = profiles.find((p) => p.role === nextRole && p.active);
    setActiveProfileId(firstMatch?.id ?? '');
  }

  async function refreshCurrent() {
    await loadState(activeRole, activeRole === 'admin' ? undefined : activeProfileId || undefined);
  }

  async function handleCreateProfile(payload: {
    name: string;
    role: UserRole;
    phone: string;
    zone: string;
    vehicle?: VehicleType;
    rainGearReady?: boolean;
  }) {
    await createProfile(payload);
    await refreshCurrent();
  }

  async function handleUpdateAvailability(
    profileId: string,
    availability: RiderAvailability,
    rainGearReady?: boolean
  ) {
    await updateRiderAvailability(profileId, availability, rainGearReady);
    await refreshCurrent();
  }

  async function handleDeleteProfile(profileId: string) {
    await deleteProfile(profileId);
    await refreshCurrent();
  }

  async function handleCreateOrder(payload: {
    requesterId: string;
    pickupAddress: string;
    dropoffAddress: string;
    packageDescription: string;
    urgency: OrderUrgency;
    weatherCondition: WeatherCondition;
    notes: string;
  }) {
    await createOrder(payload);
    setActiveSection('operacion');
    await refreshCurrent();
  }

  async function handleAssignOrder(orderId: string, riderId: string) {
    await assignOrder(orderId, {
      riderId,
      actorRole: activeRole,
      actorName: activeProfile?.name ?? 'Operación',
    });
    await refreshCurrent();
  }

  async function handleTransitionOrder(
    orderId: string,
    toStatus: OrderStatus,
    note?: string,
    delayMinutes?: number
  ) {
    await transitionOrder(orderId, {
      toStatus,
      actorRole: activeRole,
      actorProfileId: activeRole === 'admin' ? undefined : activeProfile?.id,
      actorName: activeProfile?.name ?? ROLE_LABELS[activeRole],
      note,
      delayMinutes,
    });
    await refreshCurrent();
  }

  async function handleUpdateWeather(condition: WeatherCondition, note: string) {
    await updateWeatherReport({
      condition,
      note,
      actorRole: activeRole,
      actorName: activeProfile?.name ?? 'Operación',
    });
    await refreshCurrent();
  }

  async function handleSeedSandbox() {
    await seedSandboxData();
    await refreshCurrent();
  }

  async function handleClearSandbox() {
    await clearSandboxData();
    await refreshCurrent();
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#05070B] text-[#F1F5F9]">
      <TopNav
        activeSection={activeSection}
        onNavigate={setActiveSection}
        onOpenCreateOrder={() => setCreateOrderOpen(true)}
      />

      <main className="flex-1">
        {activeSection === 'inicio' && (
          <HeroLanding
            metrics={metrics}
            onNavigate={setActiveSection}
            onOpenCreateOrder={() => setCreateOrderOpen(true)}
          />
        )}

        {activeSection === 'operacion' && (
          <OperationsWorkspace
            activeRole={activeRole}
            activeProfileId={activeProfileId}
            onChangeRole={handleChangeRole}
            profiles={profiles}
            orders={orders}
            weatherReport={weatherReport}
            loading={loading}
            error={error}
            onRetry={refreshCurrent}
            onOpenCreateOrder={() => setCreateOrderOpen(true)}
            onGoToProfiles={() => setActiveSection('perfiles')}
            onAssignOrder={handleAssignOrder}
            onTransitionOrder={handleTransitionOrder}
            onUpdateWeather={handleUpdateWeather}
            onSeedSandbox={handleSeedSandbox}
          />
        )}

        {activeSection === 'perfiles' && (
          <ProfilesView
            profiles={profiles}
            onCreateProfile={handleCreateProfile}
            onUpdateAvailability={handleUpdateAvailability}
            onDeleteProfile={handleDeleteProfile}
          />
        )}

        {activeSection === 'piloto' && (
          <PilotRoadmapView
            metrics={metrics}
            onSeedSandbox={handleSeedSandbox}
            onClearSandbox={handleClearSandbox}
          />
        )}
      </main>

      <footer className="border-t border-[#16233B] bg-[#05070B] py-6">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-3 px-4 text-xs text-slate-400 sm:flex-row sm:items-center sm:px-6 lg:px-8">
          <p>Delivery Plus · Piloto hiperlocal Villa Cabello, Posadas, Misiones</p>
          <p>Datos persistidos en el servidor local del piloto · Sin cobros reales activos</p>
        </div>
      </footer>

      <CreateOrderModal
        isOpen={createOrderOpen}
        onClose={() => setCreateOrderOpen(false)}
        requesters={requesters}
        defaultWeather={weatherReport?.condition ?? 'despejado'}
        defaultRequesterId={
          activeRole === 'comercio' || activeRole === 'emprendedor'
            ? activeProfile?.id
            : undefined
        }
        onSubmit={handleCreateOrder}
        onGoToProfiles={() => setActiveSection('perfiles')}
      />
    </div>
  );
}
