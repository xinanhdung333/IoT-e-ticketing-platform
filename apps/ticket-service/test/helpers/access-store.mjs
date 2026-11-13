// In-memory stand-in for the access-control tables, enough for AccessControlService.
export function accessStore({ callbackUrl = "https://hooks.example.com/smartqr", plan = "business" } = {}) {
  const gates = [], zones = [], presences = [], events = [], policies = [], webhooks = [];
  const rental = { webhookSecret: "enc:v1:test", callbackUrl, plan };
  const sinceOk = (row, where) => !where.createdAt?.gte || row.createdAt >= where.createdAt.gte;
  const prisma = {
    accessGate: {
      findUnique: async ({ where, include }) => {
        const w = where.tenantId_isTest_gateId;
        const gate = gates.find((g) => g.tenantId === w.tenantId && g.isTest === w.isTest && g.gateId === w.gateId);
        if (!gate) return null;
        return include?.zone ? { ...gate, zone: zones.find((z) => z.id === gate.zoneId) ?? null } : { ...gate };
      }
    },
    accessZone: {
      findUnique: async ({ where }) => zones.find((z) => z.id === where.id) ?? null,
      updateMany: async ({ where, data }) => {
        const zone = zones.find((z) => z.id === where.id);
        if (!zone) return { count: 0 };
        if (where.occupancy?.lt !== undefined && !(zone.occupancy < where.occupancy.lt)) return { count: 0 };
        if (where.occupancy?.gt !== undefined && !(zone.occupancy > where.occupancy.gt)) return { count: 0 };
        zone.occupancy += data.occupancy.increment ?? -(data.occupancy.decrement ?? 0);
        return { count: 1 };
      }
    },
    accessPresence: {
      create: async ({ data }) => {
        if (presences.some((p) => p.qrId === data.qrId && p.zoneId === data.zoneId)) throw Object.assign(new Error("unique"), { code: "P2002" });
        presences.push({ ...data }); return data;
      },
      deleteMany: async ({ where }) => {
        const before = presences.length;
        for (let i = presences.length - 1; i >= 0; i--) if (presences[i].qrId === where.qrId && presences[i].zoneId === where.zoneId) presences.splice(i, 1);
        return { count: before - presences.length };
      }
    },
    accessEvent: {
      create: async ({ data }) => { events.push({ ...data, id: data.id ?? `evt-${String(events.length).padStart(6, "0")}` }); return data; },
      // Mirrors ORDER BY created_at DESC, id DESC (ids grow, so ties resolve newest first).
      findMany: async ({ where }) => events.filter((e) => e.qrId === where.qrId && sinceOk(e, where)).sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? 1 : -1)),
      count: async ({ where }) => events.filter((e) => e.tenantId === where.tenantId && e.gateId === where.gateId && e.decision === where.decision && sinceOk(e, where)).length
    },
    accessPolicy: {
      findUnique: async ({ where }) => policies.find((p) => p.tenantId === where.tenantId_isTest.tenantId && p.isTest === where.tenantId_isTest.isTest) ?? null
    },
    apiRentalOrder: {
      findUnique: async () => rental, findUniqueOrThrow: async () => rental, updateMany: async () => ({ count: 0 })
    },
    webhookEvent: {
      create: async ({ data }) => { webhooks.push(data); return data; },
      upsert: async ({ where, create }) => { if (!webhooks.some((w) => w.dedupeKey === where.dedupeKey)) webhooks.push(create); return create; }
    }
  };
  let n = 0;
  return {
    prisma, gates, zones, presences, events, policies, webhooks,
    zone(tenantId, data) { const z = { id: `zone-${++n}`, tenantId, isTest: false, occupancy: 0, nearFullPercent: 90, antiPassback: false, capacity: null, schedule: null, ...data }; zones.push(z); return z; },
    gate(tenantId, gateId, data = {}) { const g = { tenantId, isTest: false, gateId, zoneId: null, direction: "both", lat: null, lng: null, ...data }; gates.push(g); return g; },
    policy(tenantId, data) { policies.push({ tenantId, isTest: false, riskBlockAt: 80, riskWarnAt: 50, normalHours: null, maxTravelSpeed: 15, alerts: {}, ...data }); }
  };
}
