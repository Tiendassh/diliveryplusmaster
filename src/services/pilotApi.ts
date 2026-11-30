import type {
  DeliveryOrder,
  OrderStatus,
  OrderUrgency,
  PilotMetrics,
  PilotProfile,
  RiderAvailability,
  UserRole,
  VehicleType,
  WeatherCondition,
  WeatherReport,
} from '../domain/dispatch';

export interface PilotStateResponse {
  profiles: PilotProfile[];
  orders: DeliveryOrder[];
  metrics: PilotMetrics;
  weatherReport: WeatherReport | null;
}

async function handleJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data?.error === 'string' && data.error.length > 0
        ? data.error
        : `Error de servidor (${res.status})`
    );
  }
  return data as T;
}

export async function fetchPilotState(
  role: UserRole,
  profileId?: string
): Promise<PilotStateResponse> {
  const params = new URLSearchParams({ role });
  if (profileId) {
    params.set('profileId', profileId);
  }
  const res = await fetch(`/api/state?${params.toString()}`);
  return handleJson<PilotStateResponse>(res);
}

export async function createProfile(payload: {
  name: string;
  role: UserRole;
  phone: string;
  zone: string;
  vehicle?: VehicleType;
  rainGearReady?: boolean;
}): Promise<{ profile: PilotProfile }> {
  const res = await fetch('/api/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<{ profile: PilotProfile }>(res);
}

export async function updateRiderAvailability(
  profileId: string,
  availability: RiderAvailability,
  rainGearReady?: boolean
): Promise<{ profile: PilotProfile }> {
  const res = await fetch(`/api/profiles/${encodeURIComponent(profileId)}/availability`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ availability, rainGearReady }),
  });
  return handleJson<{ profile: PilotProfile }>(res);
}

export async function deleteProfile(profileId: string): Promise<{ ok: boolean }> {
  const res = await fetch(`/api/profiles/${encodeURIComponent(profileId)}`, {
    method: 'DELETE',
  });
  return handleJson<{ ok: boolean }>(res);
}

export async function createOrder(payload: {
  requesterId: string;
  pickupAddress: string;
  dropoffAddress: string;
  packageDescription: string;
  urgency: OrderUrgency;
  weatherCondition: WeatherCondition;
  notes: string;
}): Promise<{ order: DeliveryOrder }> {
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<{ order: DeliveryOrder }>(res);
}

export async function assignOrder(
  orderId: string,
  payload: { riderId: string; actorRole: UserRole; actorName: string; note?: string }
): Promise<{ order: DeliveryOrder }> {
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/assign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<{ order: DeliveryOrder }>(res);
}

export async function transitionOrder(
  orderId: string,
  payload: {
    toStatus: OrderStatus;
    actorRole: UserRole;
    actorProfileId?: string;
    actorName: string;
    note?: string;
    delayMinutes?: number;
  }
): Promise<{ order: DeliveryOrder }> {
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/transition`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<{ order: DeliveryOrder }>(res);
}

export async function updateWeatherReport(payload: {
  condition: WeatherCondition;
  note: string;
  actorRole: UserRole;
  actorName: string;
}): Promise<{ weatherReport: WeatherReport }> {
  const res = await fetch('/api/weather', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<{ weatherReport: WeatherReport }>(res);
}

export async function seedSandboxData(): Promise<{ ok: boolean }> {
  const res = await fetch('/api/sandbox/seed', { method: 'POST' });
  return handleJson<{ ok: boolean }>(res);
}

export async function clearSandboxData(): Promise<{ ok: boolean }> {
  const res = await fetch('/api/sandbox/clear', { method: 'POST' });
  return handleJson<{ ok: boolean }>(res);
}
