// ─────────────────────────────────────────────────────────────────────────────
// Motor de disponibilidad de la web: terapeuta + recurso (cabina/zona/silla)
// + reservas de pareja o grupo. Funciones puras (se pueden probar sin la web).
// ─────────────────────────────────────────────────────────────────────────────
const toMin = t => { const [h, m] = String(t || '00:00').split(':').map(Number); return h * 60 + (m || 0); };
export const minToTime = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const ov = (a, b, c, d) => a < d && b > c; // [a,b) se solapa con [c,d)

// Personas que caben a la vez en un recurso (por defecto 1)
export const resCap = r => Math.max(1, Math.floor(+r?.capacity || 1));

// Recursos que puede usar un servicio. null = el servicio no necesita recurso
// (o su configuración apunta a recursos que ya no existen: no bloqueamos la reserva).
export function eligibleResources(svc, resources) {
  const al = svc?.allowedResources || [];
  if (!al.length) return null;
  const el = (resources || []).filter(r => r.active !== false && al.includes(r.id));
  return el.length ? el : null;
}

// Tramos de recurso que ocupa una cita. Si la cita no trae recurso asignado
// (citas antiguas o de la web antigua) se deduce de sus servicios.
export function apptSegs(a, services, resources) {
  if (Array.isArray(a.segs) && a.segs.length) return a.segs.map(s => ({ rid: s.rid, s: s.s, e: s.e }));
  const start = toMin(a.time), dur = a.duration || 60;
  if (a.resourceId) return [{ rid: a.resourceId, s: start, e: start + dur }];
  const list = (a.services && a.services.length) ? a.services : [{ id: a.serviceId, duration: dur }];
  let off = start; const out = [];
  for (const it of list) {
    const sv = (services || []).find(x => x.id === +it.id);
    const d = it.duration || sv?.duration || 60;
    const el = sv ? eligibleResources(sv, resources) : null;
    if (el) out.push({ rid: null, opts: el.map(r => r.id), s: off, e: off + d });
    off += d;
  }
  return out;
}

// Ocupación de recursos en un día (las citas sin recurso fijo se reparten por orden)
export function dayOccupancy(date, appointments, services, resources, ignoreId) {
  const fixed = [], floating = [];
  for (const a of appointments || []) {
    if (a.date !== date || a.status === 'cancelled' || (ignoreId != null && a.id === ignoreId)) continue;
    for (const g of apptSegs(a, services, resources)) (g.rid != null ? fixed : floating).push(g);
  }
  floating.sort((x, y) => x.s - y.s);
  const all = [...fixed];
  for (const g of floating) {
    const pick = g.opts.find(rid => !all.some(f => f.rid === rid && ov(g.s, g.e, f.s, f.e)));
    all.push({ rid: pick ?? g.opts[0], s: g.s, e: g.e });
  }
  return all;
}

// Reparte P personas en N sesiones lo más iguales posible (de mayor a menor)
export const groupSizes = (P, N) => {
  const base = Math.floor(P / N), extra = P % N;
  return Array.from({ length: N }, (_, i) => base + (i < extra ? 1 : 0)).sort((a, b) => b - a);
};

// Asigna a cada grupo el recurso libre más pequeño en el que cabe. null si no hay.
function allocate(groups, freeRes) {
  const pool = [...freeRes].sort((a, b) => resCap(a) - resCap(b));
  const out = [];
  for (const g of groups) {
    const i = pool.findIndex(r => resCap(r) >= g);
    if (i < 0) return null;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

// Plan para P personas empezando a las `start` (minutos).
// items = [{svc, duration}] en orden. staffIds = terapeutas libres en todo el tramo.
// Devuelve { sessions:[{people, staffId, segs:[{rid,rname,s,e}]}] } o null si no se puede.
export function planParty({ start, P, items, resources, occ, staffIds, preferredStaffId }) {
  let ids = [...staffIds];
  if (preferredStaffId != null && preferredStaffId !== '') {
    const pid = +preferredStaffId;
    if (!ids.includes(pid)) return null;
    ids = [pid];
  }
  const maxN = Math.min(P, ids.length);
  for (let N = 1; N <= maxN; N++) {
    const groups = groupSizes(P, N);
    let off = start, ok = true; const per = [];
    for (const it of items) {
      const s = off, e = off + it.duration; off = e;
      const el = eligibleResources(it.svc, resources);
      if (!el) { per.push({ s, e, res: null }); continue; }
      const free = el.filter(r => !occ.some(g => g.rid === r.id && ov(s, e, g.s, g.e)));
      const al = allocate(groups, free);
      if (!al) { ok = false; break; }
      per.push({ s, e, res: al });
    }
    if (!ok) continue;
    return {
      sessions: groups.map((g, k) => ({
        people: g,
        staffId: ids[k],
        segs: per.filter(p => p.res).map(p => ({ rid: p.res[k].id, rname: p.res[k].name, s: p.s, e: p.e })),
      })),
    };
  }
  return null;
}

// Máximo de personas que se pueden reservar a la vez para esos servicios
export function partyMax(items, resources, staffCount, limit = 8) {
  let best = 1;
  for (let P = 2; P <= limit; P++) {
    let feasible = false;
    for (let N = 1; N <= Math.min(P, Math.max(1, staffCount)); N++) {
      const groups = groupSizes(P, N);
      if (items.every(it => { const el = eligibleResources(it.svc, resources); return !el || allocate(groups, el); })) { feasible = true; break; }
    }
    if (!feasible) break;
    best = P;
  }
  return best;
}

// Horas disponibles. staffSlots = { [staffId]: Set('10:00',…) } (horas en que cada terapeuta está libre).
export function availableSlots({ date, P, items, resources, services, appointments, staffSlots, slotList, preferredStaffId }) {
  const occ = dayOccupancy(date, appointments, services, resources);
  const out = [];
  for (const sl of slotList) {
    const staffIds = Object.keys(staffSlots).map(Number).filter(id => staffSlots[id].has(sl));
    if (!staffIds.length) continue;
    if (planParty({ start: toMin(sl), P, items, resources, occ, staffIds, preferredStaffId })) out.push(sl);
  }
  return out;
}

// Construye las citas (una por sesión) listas para guardar
export function buildSessions({ plan, base }) {
  const gid = plan.sessions.length > 1 ? 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) : undefined;
  return plan.sessions.map(se => {
    const unit = base.unitPrice;
    const names = [...new Set(se.segs.map(g => g.rname).filter(Boolean))];
    return {
      ...base.common,
      staffId: se.staffId,
      people: se.people,
      price: Math.round(unit * se.people * 100) / 100,
      services: base.servicesArr.map(s => ({ ...s, price: Math.round(s.price * se.people * 100) / 100, people: se.people })),
      segs: se.segs.map(g => ({ rid: g.rid, rname: g.rname, s: g.s, e: g.e })),
      resourceId: se.segs[0]?.rid ?? null,
      resourceName: names.join(' + ') || null,
      ...(gid ? { groupId: gid } : {}),
    };
  });
}
