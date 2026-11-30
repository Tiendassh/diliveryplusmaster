import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import {
  canRoleTransitionOrder,
  computePilotMetrics,
  filterOrdersForRole,
  validateCreateOrderInput,
  validateCreateProfileInput,
  type DeliveryOrder,
  type OrderStatus,
  type OrderUrgency,
  type PilotProfile,
  type RiderAvailability,
  type UserRole,
  type VehicleType,
  type WeatherCondition,
  type WeatherReport,
} from './src/domain/dispatch.ts';

interface PilotStore {
  nextOrderSeq: number;
  profiles: PilotProfile[];
  orders: DeliveryOrder[];
  weatherReport: WeatherReport | null;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'pilot-store.json');

function ensureStoreFile(): PilotStore {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const initial: PilotStore = {
      nextOrderSeq: 1,
      profiles: [],
      orders: [],
      weatherReport: null,
    };
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  const raw = fs.readFileSync(STORE_PATH, 'utf8');
  return JSON.parse(raw) as PilotStore;
}

function saveStore(store: PilotStore): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, STORE_PATH);
}

function parseRole(value: unknown): UserRole {
  if (
    value === 'admin' ||
    value === 'comercio' ||
    value === 'emprendedor' ||
    value === 'repartidor'
  ) {
    return value;
  }
  return 'admin';
}

export async function createAppServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'delivery-plus-pilot' });
  });

  app.get('/api/state', (req, res) => {
    const store = ensureStoreFile();
    const role = parseRole(req.query.role);
    const profileId =
      typeof req.query.profileId === 'string' && req.query.profileId.trim().length > 0
        ? req.query.profileId.trim()
        : undefined;

    const visibleOrders = filterOrdersForRole(store.orders, role, profileId);
    const metrics = computePilotMetrics(store.profiles, store.orders);

    res.json({
      profiles: store.profiles,
      orders: visibleOrders,
      metrics,
      weatherReport: store.weatherReport,
    });
  });

  app.post('/api/profiles', (req, res) => {
    const body = req.body ?? {};
    const validation = validateCreateProfileInput(body);
    if (!validation.valid) {
      res.status(400).json({ error: validation.errors.join(' ') });
      return;
    }

    const store = ensureStoreFile();
    const role = parseRole(body.role);
    const now = new Date().toISOString();

    const profile: PilotProfile = {
      id: `prof-${crypto.randomUUID().slice(0, 8)}`,
      name: String(body.name).trim(),
      role,
      phone: String(body.phone).trim(),
      zone: String(body.zone).trim(),
      vehicle:
        role === 'repartidor' &&
        ['moto', 'bici', 'auto', 'pie'].includes(String(body.vehicle))
          ? (body.vehicle as VehicleType)
          : role === 'repartidor'
            ? 'moto'
            : undefined,
      rainGearReady: role === 'repartidor' ? Boolean(body.rainGearReady) : undefined,
      availability: role === 'repartidor' ? 'disponible' : undefined,
      availabilityUpdatedAt: role === 'repartidor' ? now : undefined,
      active: true,
      isSandboxTest: false,
      createdAt: now,
    };

    store.profiles.push(profile);
    saveStore(store);
    res.status(201).json({ profile });
  });

  app.patch('/api/profiles/:id/availability', (req, res) => {
    const { id } = req.params;
    const { availability, rainGearReady } = req.body ?? {};
    const validStates: RiderAvailability[] = [
      'disponible',
      'ocupado',
      'pausado',
      'desconectado',
    ];
    if (!validStates.includes(availability)) {
      res.status(400).json({ error: 'Estado de disponibilidad inválido.' });
      return;
    }

    const store = ensureStoreFile();
    const profile = store.profiles.find((p) => p.id === id);
    if (!profile) {
      res.status(404).json({ error: 'Perfil no encontrado.' });
      return;
    }
    if (profile.role !== 'repartidor') {
      res.status(400).json({ error: 'Solo los repartidores tienen disponibilidad operativa.' });
      return;
    }

    profile.availability = availability;
    profile.availabilityUpdatedAt = new Date().toISOString();
    if (typeof rainGearReady === 'boolean') {
      profile.rainGearReady = rainGearReady;
    }
    saveStore(store);
    res.json({ profile });
  });

  app.delete('/api/profiles/:id', (req, res) => {
    const { id } = req.params;
    const store = ensureStoreFile();
    const idx = store.profiles.findIndex((p) => p.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Perfil no encontrado.' });
      return;
    }

    const hasActiveOrders = store.orders.some(
      (o) =>
        (o.requesterId === id || o.assignedRiderId === id) &&
        !['entregado', 'cancelado'].includes(o.status)
    );
    if (hasActiveOrders) {
      res.status(409).json({
        error: 'No se puede eliminar un perfil con envíos activos en curso.',
      });
      return;
    }

    store.profiles.splice(idx, 1);
    saveStore(store);
    res.json({ ok: true });
  });

  app.post('/api/orders', (req, res) => {
    const body = req.body ?? {};
    const validation = validateCreateOrderInput(body);
    if (!validation.valid) {
      res.status(400).json({ error: validation.errors.join(' ') });
      return;
    }

    const store = ensureStoreFile();
    const requester = store.profiles.find((p) => p.id === body.requesterId);
    if (!requester) {
      res.status(404).json({ error: 'El comercio o emprendedor solicitante no existe.' });
      return;
    }
    if (requester.role === 'repartidor') {
      res.status(400).json({ error: 'Un repartidor no puede figurar como comercio solicitante.' });
      return;
    }

    const now = new Date().toISOString();
    const code = `DP-${String(store.nextOrderSeq).padStart(4, '0')}`;
    store.nextOrderSeq += 1;

    const urgency: OrderUrgency = body.urgency === 'urgente' ? 'urgente' : 'normal';
    const weatherCondition: WeatherCondition =
      body.weatherCondition === 'lluvia_ligera' || body.weatherCondition === 'tormenta'
        ? body.weatherCondition
        : store.weatherReport?.condition ?? 'despejado';

    const order: DeliveryOrder = {
      id: `ord-${crypto.randomUUID().slice(0, 8)}`,
      code,
      requesterId: requester.id,
      requesterName: requester.name,
      requesterRole: requester.role as 'comercio' | 'emprendedor' | 'admin',
      pickupAddress: String(body.pickupAddress).trim(),
      dropoffAddress: String(body.dropoffAddress).trim(),
      packageDescription: String(body.packageDescription).trim(),
      urgency,
      weatherCondition,
      notes: typeof body.notes === 'string' ? body.notes.trim() : '',
      status: 'pendiente',
      assignedRiderId: null,
      assignedRiderName: null,
      isSandboxTest: Boolean(requester.isSandboxTest),
      createdAt: now,
      updatedAt: now,
      events: [
        {
          id: `evt-${crypto.randomUUID().slice(0, 8)}`,
          timestamp: now,
          type: 'creacion',
          toStatus: 'pendiente',
          actorRole: requester.role,
          actorName: requester.name,
          note: `Envío creado (${urgency === 'urgente' ? 'urgente' : 'normal'}).`,
        },
      ],
    };

    store.orders.unshift(order);
    saveStore(store);
    res.status(201).json({ order });
  });

  app.post('/api/orders/:id/assign', (req, res) => {
    const { id } = req.params;
    const { riderId, actorRole, actorName, note } = req.body ?? {};
    const role = parseRole(actorRole);

    if (role !== 'admin') {
      res.status(403).json({
        error: 'Solo Operación puede asignar o reasignar repartidores en este piloto.',
      });
      return;
    }

    const store = ensureStoreFile();
    const order = store.orders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ error: 'Envío no encontrado.' });
      return;
    }
    if (!['pendiente', 'asignado', 'con_reclamo'].includes(order.status)) {
      res.status(400).json({
        error: 'Solo se puede asignar o reasignar un envío pendiente, asignado o con reclamo.',
      });
      return;
    }

    const rider = store.profiles.find((p) => p.id === riderId && p.role === 'repartidor');
    if (!rider) {
      res.status(404).json({ error: 'Repartidor seleccionado no encontrado.' });
      return;
    }

    const now = new Date().toISOString();
    const prevStatus = order.status;
    order.assignedRiderId = rider.id;
    order.assignedRiderName = rider.name;
    order.status = 'asignado';
    order.updatedAt = now;
    order.events.push({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      type: 'asignacion',
      fromStatus: prevStatus,
      toStatus: 'asignado',
      actorRole: 'admin',
      actorName: typeof actorName === 'string' && actorName.trim() ? actorName.trim() : 'Operación',
      note:
        typeof note === 'string' && note.trim()
          ? note.trim()
          : `Asignado a ${rider.name} (${rider.vehicle ?? 'repartidor'}).`,
    });

    saveStore(store);
    res.json({ order });
  });

  app.post('/api/orders/:id/transition', (req, res) => {
    const { id } = req.params;
    const { toStatus, actorRole, actorProfileId, actorName, note, delayMinutes } = req.body ?? {};

    const store = ensureStoreFile();
    const order = store.orders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ error: 'Envío no encontrado.' });
      return;
    }

    const role = parseRole(actorRole);
    const check = canRoleTransitionOrder({
      actorRole: role,
      actorProfileId: typeof actorProfileId === 'string' ? actorProfileId : undefined,
      order,
      toStatus: toStatus as OrderStatus,
      note: typeof note === 'string' ? note : undefined,
    });

    if (!check.allowed) {
      res.status(403).json({ error: check.reason });
      return;
    }

    const now = new Date().toISOString();
    const prevStatus = order.status;
    order.status = toStatus as OrderStatus;
    order.updatedAt = now;

    if (typeof delayMinutes === 'number' && delayMinutes > 0) {
      order.delayMinutes = delayMinutes;
    }
    if (toStatus === 'con_reclamo' || toStatus === 'cancelado') {
      order.incidentReason = String(note).trim();
    }

    const resolvedActorName =
      typeof actorName === 'string' && actorName.trim()
        ? actorName.trim()
        : role === 'admin'
          ? 'Operación'
          : role;

    order.events.push({
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: now,
      type: toStatus === 'con_reclamo' ? 'incidente' : 'estado',
      fromStatus: prevStatus,
      toStatus: toStatus as OrderStatus,
      actorRole: role,
      actorName: resolvedActorName,
      note:
        typeof note === 'string' && note.trim()
          ? note.trim()
          : `Estado actualizado de ${prevStatus} a ${toStatus}.`,
    });

    saveStore(store);
    res.json({ order });
  });

  app.post('/api/weather', (req, res) => {
    const { condition, note, actorRole, actorName } = req.body ?? {};
    if (parseRole(actorRole) !== 'admin') {
      res.status(403).json({ error: 'Solo Operación puede actualizar la observación climática.' });
      return;
    }
    if (!['despejado', 'lluvia_ligera', 'tormenta'].includes(condition)) {
      res.status(400).json({ error: 'Condición climática inválida.' });
      return;
    }

    const store = ensureStoreFile();
    store.weatherReport = {
      condition: condition as WeatherCondition,
      note: typeof note === 'string' ? note.trim() : '',
      updatedAt: new Date().toISOString(),
      updatedBy: typeof actorName === 'string' && actorName.trim() ? actorName.trim() : 'Operación',
    };
    saveStore(store);
    res.json({ weatherReport: store.weatherReport });
  });

  app.post('/api/sandbox/seed', (_req, res) => {
    const store = ensureStoreFile();
    const alreadySeeded = store.profiles.some((p) => p.isSandboxTest);
    if (alreadySeeded) {
      res.json({ ok: true, message: 'Los datos de prueba aislados ya están cargados.' });
      return;
    }

    const now = new Date().toISOString();
    const testProfiles: PilotProfile[] = [
      {
        id: 'test-com-1',
        name: 'Despensa San Marcos (Prueba)',
        role: 'comercio',
        phone: '3764-000101',
        zone: 'Chacra 149 · Av. López y Planes',
        active: true,
        isSandboxTest: true,
        createdAt: now,
      },
      {
        id: 'test-emp-1',
        name: 'Pastelería Misiones (Prueba)',
        role: 'emprendedor',
        phone: '3764-000102',
        zone: 'Chacra 148 · Villa Cabello',
        active: true,
        isSandboxTest: true,
        createdAt: now,
      },
      {
        id: 'test-rep-1',
        name: 'Lucas Fernández (Prueba)',
        role: 'repartidor',
        phone: '3764-000201',
        zone: 'Villa Cabello Oeste',
        vehicle: 'moto',
        rainGearReady: true,
        availability: 'disponible',
        availabilityUpdatedAt: now,
        active: true,
        isSandboxTest: true,
        createdAt: now,
      },
      {
        id: 'test-rep-2',
        name: 'Camila Benítez (Prueba)',
        role: 'repartidor',
        phone: '3764-000202',
        zone: 'Av. Tambor de Tacuarí',
        vehicle: 'auto',
        rainGearReady: true,
        availability: 'disponible',
        availabilityUpdatedAt: now,
        active: true,
        isSandboxTest: true,
        createdAt: now,
      },
      {
        id: 'test-rep-3',
        name: 'Nahuel Gómez (Prueba)',
        role: 'repartidor',
        phone: '3764-000203',
        zone: 'Chacra 150',
        vehicle: 'bici',
        rainGearReady: false,
        availability: 'pausado',
        availabilityUpdatedAt: now,
        active: true,
        isSandboxTest: true,
        createdAt: now,
      },
    ];

    const seq1 = `DP-${String(store.nextOrderSeq).padStart(4, '0')}`;
    store.nextOrderSeq += 1;
    const seq2 = `DP-${String(store.nextOrderSeq).padStart(4, '0')}`;
    store.nextOrderSeq += 1;

    const testOrders: DeliveryOrder[] = [
      {
        id: 'test-ord-1',
        code: seq1,
        requesterId: 'test-com-1',
        requesterName: 'Despensa San Marcos (Prueba)',
        requesterRole: 'comercio',
        pickupAddress: 'Av. López y Planes 5420, Chacra 149',
        dropoffAddress: 'Calle Eva Perón 2140, Chacra 147',
        packageDescription: '2 bolsas de compras de almacén (frágil: huevos)',
        urgency: 'urgente',
        weatherCondition: store.weatherReport?.condition ?? 'despejado',
        notes: 'Tocar timbre negro en el portón.',
        status: 'pendiente',
        assignedRiderId: null,
        assignedRiderName: null,
        isSandboxTest: true,
        createdAt: now,
        updatedAt: now,
        events: [
          {
            id: 'test-evt-1',
            timestamp: now,
            type: 'creacion',
            toStatus: 'pendiente',
            actorRole: 'comercio',
            actorName: 'Despensa San Marcos (Prueba)',
            note: 'Envío de prueba creado para validar asignación.',
          },
        ],
      },
      {
        id: 'test-ord-2',
        code: seq2,
        requesterId: 'test-emp-1',
        requesterName: 'Pastelería Misiones (Prueba)',
        requesterRole: 'emprendedor',
        pickupAddress: 'Chacra 148, Torre 4 PB',
        dropoffAddress: 'Av. Kolping 1890, Posadas',
        packageDescription: 'Caja con 12 chipás y budín artesanal',
        urgency: 'normal',
        weatherCondition: store.weatherReport?.condition ?? 'despejado',
        notes: 'Mantener caja horizontal.',
        status: 'asignado',
        assignedRiderId: 'test-rep-1',
        assignedRiderName: 'Lucas Fernández (Prueba)',
        isSandboxTest: true,
        createdAt: now,
        updatedAt: now,
        events: [
          {
            id: 'test-evt-2',
            timestamp: now,
            type: 'creacion',
            toStatus: 'pendiente',
            actorRole: 'emprendedor',
            actorName: 'Pastelería Misiones (Prueba)',
            note: 'Envío de prueba creado.',
          },
          {
            id: 'test-evt-3',
            timestamp: now,
            type: 'asignacion',
            fromStatus: 'pendiente',
            toStatus: 'asignado',
            actorRole: 'admin',
            actorName: 'Operación',
            note: 'Asignado a Lucas Fernández (Prueba).',
          },
        ],
      },
    ];

    store.profiles.push(...testProfiles);
    store.orders.unshift(...testOrders);
    saveStore(store);
    res.status(201).json({ ok: true });
  });

  app.post('/api/sandbox/clear', (_req, res) => {
    const store = ensureStoreFile();
    store.profiles = store.profiles.filter((p) => !p.isSandboxTest);
    store.orders = store.orders.filter((o) => !o.isSandboxTest);
    saveStore(store);
    res.json({ ok: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

const port = Number(process.env.PORT ?? 3000);
createAppServer().then((app) => {
  app.listen(port, '0.0.0.0', () => {
    console.log(`Delivery Plus piloto escuchando en http://0.0.0.0:${port}`);
  });
});
