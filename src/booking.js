// ─────────────────────────────────────────────────────────────────────────────
// Motor de disponibilidad de la web: terapeuta + recurso (cabina/zona/silla)
// + reservas de pareja o grupo. Funciones puras (se pueden probar sin la web).
// ─────────────────────────────────────────────────────────────────────────────
const toMin = t => { const [h, m] = String(t || '00:00').split(':').map(Number); return h * 60 + (m || 0); };
export const minToTime = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const ov = (a, b, c, d) => a < d && b > c; // [a,b) se solapa con [c,d)

// Personas que caben a la vez en un recurso (por defecto 1)
export const resCap = r => Math.max(1, Math.floor(+r?.capacity || 1));

export const MAX_WAVES = 2; // un grupo grande puede hacerse en hasta 2 turnos seguidos
// Personas que una terapeuta puede atender a la vez en un servicio (por defecto 1)
export const perStaffOf = svc => Math.max(1, Math.floor(+svc?.perStaff || 1));
// Minutos de limpieza/preparación que necesita un recurso tras cada uso (por defecto 0)
export const cleanOf = (rid, resources) => Math.max(0, Math.floor(+((resources || []).find(r => r.id === rid)?.cleanMin) || 0));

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
  if (a.resourceId) return [{ rid: a.resourceId, s: start, e: start + dur + cleanOf(a.resourceId, resources) }];
  const list = (a.services && a.services.length) ? a.services : [{ id: a.serviceId, duration: dur }];
  let off = start; const out = [];
  for (const it of list) {
    const sv = (services || []).find(x => x.id === +it.id);
    const d = it.duration || sv?.duration || 60;
    const el = sv ? eligibleResources(sv, resources) : null;
    if (el) out.push({ rid: null, opts: el.map(r => r.id), s: off, e: off + d + Math.max(...el.map(r => cleanOf(r.id, resources))) });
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
// items = [{svc, duration}] en orden. staffIdsByWave = { 1:[ids libres para 1 turno], 2:[ids libres para 2 turnos seguidos] }.
// Cada persona recibe el servicio completo; una terapeuta atiende a la vez como máximo `perStaff` personas.
// Si no hay terapeutas suficientes a la vez, el grupo se hace en turnos seguidos (el espacio sigue ocupado).
// Devuelve { waves, sessions:[{people, staffId, start, segs:[{rid,rname,s,e}]}] } o null.
export function planParty({ start, P, items, resources, occ, staffIdsByWave, preferredStaffId }) {
  const total = items.reduce((t, i) => t + i.duration, 0);
  const c = Math.min(...items.map(i => perStaffOf(i.svc)));
  for (let w = 1; w <= MAX_WAVES; w++) {
    let ids = [...((staffIdsByWave && staffIdsByWave[w]) || [])];
    if (preferredStaffId != null && preferredStaffId !== '') {
      const pid = +preferredStaffId;
      if (!ids.includes(pid)) continue;
      ids = [pid];
    }
    if (!ids.length) continue;
    const sizes = Array.from({ length: w }, (_, i) => Math.floor(P / w) + (i < P % w ? 1 : 0));
    if (sizes.some(x => x === 0)) continue;
    for (let r = 1; r <= sizes[0]; r++) {
      let ok = true; const waves = [];
      for (let i = 0; i < w && ok; i++) {
        const groups = groupSizes(sizes[i], Math.min(r, sizes[i]));
        if (groups.reduce((t, g) => t + Math.ceil(g / c), 0) > ids.length) { ok = false; break; }
        let off = start + i * total; const per = [];
        for (const it of items) {
          const s = off, e = off + it.duration; off = e;
          const el = eligibleResources(it.svc, resources);
          if (!el) { per.push({ s, e, res: null }); continue; }
          const free = el.filter(rr => !occ.some(g => g.rid === rr.id && ov(s, e + cleanOf(rr.id, resources), g.s, g.e)));
          const al = allocate(groups, free);
          if (!al) { ok = false; break; }
          per.push({ s, e, res: al });
        }
        if (!ok) break;
        waves.push({ groups, per });
      }
      if (!ok) continue;
      const sessions = [];
      waves.forEach((wv, i) => {
        let k = 0;
        wv.groups.forEach((g, j) => {
          const t = Math.ceil(g / c);
          groupSizes(g, t).forEach(pp => {
            sessions.push({
              people: pp, staffId: ids[k++], start: start + i * total,
              segs: wv.per.filter(x => x.res).map(x => ({ rid: x.res[j].id, rname: x.res[j].name, s: x.s, e: x.e + cleanOf(x.res[j].id, resources) })),
            });
          });
        });
      });
      return { waves: w, sessions };
    }
  }
  return null;
}

// Máximo de personas que se pueden reservar juntas para esos servicios
export function partyMax(items, resources, staffCount, limit = 8) {
  const c = Math.min(...items.map(i => perStaffOf(i.svc)));
  const rooms = Math.min(...items.map(it => { const el = eligibleResources(it.svc, resources); return el ? el.reduce((t, r) => t + resCap(r), 0) : Infinity; }));
  const perWave = Math.min(Math.max(1, staffCount) * c, rooms, limit);
  return Math.max(1, Math.min(limit, perWave * MAX_WAVES));
}

// Horas disponibles. staffSlotsFor(w) = { [staffId]: Set('10:00',…) } con las horas en que cada
// terapeuta está libre durante w turnos seguidos.
export function availableSlots({ date, P, items, resources, services, appointments, staffSlotsFor, slotList, preferredStaffId }) {
  const occ = dayOccupancy(date, appointments, services, resources);
  const maps = {};
  for (let w = 1; w <= MAX_WAVES; w++) if (w === 1 || P > 1) maps[w] = staffSlotsFor(w);
  const out = [];
  for (const sl of slotList) {
    const staffIdsByWave = {};
    for (const w of Object.keys(maps)) staffIdsByWave[w] = Object.keys(maps[w]).map(Number).filter(id => maps[w][id].has(sl));
    if (!Object.values(staffIdsByWave).some(a => a.length)) continue;
    if (planParty({ start: toMin(sl), P, items, resources, occ, staffIdsByWave, preferredStaffId })) out.push(sl);
  }
  return out;
}

// Construye las citas (una por terapeuta y turno) listas para guardar
export function buildSessions({ plan, base }) {
  const gid = plan.sessions.length > 1 ? 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) : undefined;
  return plan.sessions.map(se => {
    const names = [...new Set(se.segs.map(g => g.rname).filter(Boolean))];
    return {
      ...base.common,
      time: minToTime(se.start),
      staffId: se.staffId,
      people: se.people,
      price: Math.round(base.unitPrice * se.people * 100) / 100,
      services: base.servicesArr.map(s => ({ ...s, price: Math.round(s.price * se.people * 100) / 100, people: se.people })),
      segs: se.segs.map(g => ({ rid: g.rid, rname: g.rname, s: g.s, e: g.e })),
      resourceId: se.segs[0]?.rid ?? null,
      resourceName: names.join(' + ') || null,
      ...(gid ? { groupId: gid } : {}),
    };
  });
}
