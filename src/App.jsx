import { createClient } from '@supabase/supabase-js';
import React, { useState, useEffect, useCallback, useRef, Fragment } from "react";
import { LayoutDashboard, Calendar, Users, Sparkles, Package, Archive, Truck, DollarSign, UserCheck, Plus, Edit2, Trash2, Check, X, Search, AlertTriangle, TrendingUp, Star, ChevronLeft, ChevronRight, CreditCard, Banknote, Smartphone, ArrowLeftRight, ShoppingBag, Minus, LogOut, Lock, FileText, BarChart2, Clock, Paperclip, Ban , Target, Flag, Award, GitBranch, Activity, Zap } from "lucide-react";
import {availableSlots,planParty,partyMax,buildSessions,dayOccupancy,resCap,minToTime,MAX_WAVES} from './booking.js';

// ═══════════════════════════════════════════════════════════════════════════════
// STORAGE — una sola clave, un solo objeto
// ═══════════════════════════════════════════════════════════════════════════════

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY;
const supabase     = createClient(SUPABASE_URL, SUPABASE_KEY);
const STORE_KEY    = 'sc:v6';

const dbRead = async () => {
  try {
    const { data, error } = await supabase
      .from('shinycandle_store')
      .select('data')
      .eq('key', STORE_KEY)
      .maybeSingle();
    // Solo devuelve null si realmente NO hay fila (data===null sin error)
    // Si hay error de red/auth, lanzamos excepción para distinguir
    if (error) throw new Error(error.message);
    if (!data) return null;          // fila no existe → primera vez
    return data.data;
  } catch (e) {
    // Error de conexión/RLS → devolvemos 'CONNECTION_ERROR' para no sobreescribir
    return 'CONNECTION_ERROR';
  }
};

const dbWrite = async (d) => {
  try {
    await supabase
      .from('shinycandle_store')
      .upsert(
        { key: STORE_KEY, data: d },
        { onConflict: 'key' }
      );
  } catch (e) {}
  // Copia 1: localStorage (instantánea)
  try {
    localStorage.setItem('sc:backup', JSON.stringify({data:d, ts:Date.now()}));
  } catch(e) {}
  // Copia 2: Google Drive (si está conectado, cada 30 min)
  try {
    const clientId = d?.settings?.googleClientId;
    if (clientId && getDriveToken()) {
      backupToDrive(d, clientId).catch(()=>{});
    }
  } catch(e) {}
};

const migrateFromLocalStorage = async () => {
  try {
    const local = localStorage.getItem('sc:v6');
    if (!local) return;
    const parsed = JSON.parse(local);
    const { data } = await supabase
      .from('shinycandle_store')
      .select('key')
      .eq('key', STORE_KEY)
      .maybeSingle();
    if (!data) {
      await dbWrite(parsed);
    }
    localStorage.removeItem('sc:v6');
  } catch (e) {}
};

// ═══════════════════════════════════════════════════════════════════════════════
// GOOGLE DRIVE — backup automático
// ═══════════════════════════════════════════════════════════════════════════════
const GIS_URL = 'https://accounts.google.com/gsi/client';

const getDriveToken = () => {
  try {
    const s = localStorage.getItem('sc:gdrive_token');
    if (!s) return null;
    const {token, expiry} = JSON.parse(s);
    if (Date.now() > expiry) { localStorage.removeItem('sc:gdrive_token'); return null; }
    return token;
  } catch(e) { return null; }
};

const saveDriveToken = (token, expiresIn) => {
  localStorage.setItem('sc:gdrive_token', JSON.stringify({
    token, expiry: Date.now() + (Number(expiresIn) - 60) * 1000
  }));
  localStorage.setItem('sc:gdrive_connected', 'true');
};

const loadGIS = () => new Promise(resolve => {
  if (window.google?.accounts) { resolve(); return; }
  const s = document.createElement('script');
  s.src = GIS_URL; s.onload = resolve;
  document.head.appendChild(s);
});

const connectDrive = (clientId) => new Promise(async (resolve, reject) => {
  if (!clientId) { reject('Sin Client ID'); return; }
  await loadGIS();
  const tc = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: 'https://www.googleapis.com/auth/drive.file',
    callback: (r) => {
      if (r.error) { reject(r.error); return; }
      saveDriveToken(r.access_token, r.expires_in);
      resolve(r.access_token);
    }
  });
  tc.requestAccessToken({prompt:'consent'});
});

const backupToDrive = async (data, clientId) => {
  const token = getDriveToken();
  if (!token || !clientId) return false;
  // Solo hacer backup si han pasado más de 30 min desde el último
  const lastDrive = localStorage.getItem('sc:gdrive_last');
  if (lastDrive && Date.now() - Number(lastDrive) < 30 * 60 * 1000) return true;
  try {
    const content = JSON.stringify({data, exportedAt: new Date().toISOString(), version:'sc:v6'}, null, 2);
    const filename = 'ShinyCandle_backup_latest.json';
    // Buscar si ya existe el archivo
    const search = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=name%3D'${filename}'%20and%20trashed%3Dfalse&fields=files(id,name)`,
      {headers:{Authorization:`Bearer ${token}`}}
    );
    const sd = await search.json();
    const fileId = sd.files?.[0]?.id;
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({name:filename,mimeType:'application/json'})],{type:'application/json'}));
    form.append('file', new Blob([content],{type:'application/json'}));
    const url = fileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=multipart`
      : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';
    const res = await fetch(url, {method: fileId?'PATCH':'POST', headers:{Authorization:`Bearer ${token}`}, body:form});
    if (res.ok) {
      localStorage.setItem('sc:gdrive_last', String(Date.now()));
      return true;
    }
    // Token expirado — marcar para reconexión
    if (res.status === 401) { localStorage.removeItem('sc:gdrive_token'); }
    return false;
  } catch(e) { return false; }
};

// ═══════════════════════════════════════════════════════════════════════════════
// GOOGLE CALENDAR — sincronización reservas Airbnb
// ═══════════════════════════════════════════════════════════════════════════════
const getCalendarToken = () => {
  try {
    const s = localStorage.getItem('sc:gcal_token');
    if (!s) return null;
    const {token, expiry} = JSON.parse(s);
    if (Date.now() > expiry) { localStorage.removeItem('sc:gcal_token'); return null; }
    return token;
  } catch(e) { return null; }
};
const saveCalendarToken = (token, expiresIn) => {
  localStorage.setItem('sc:gcal_token', JSON.stringify({
    token, expiry: Date.now() + (Number(expiresIn) - 60) * 1000
  }));
};
const connectCalendar = (clientId) => new Promise(async (resolve, reject) => {
  if (!clientId) { reject('Sin Client ID'); return; }
  await loadGIS();
  const tc = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: 'https://www.googleapis.com/auth/calendar.readonly',
    callback: (r) => {
      if (r.error) { reject(r.error); return; }
      saveCalendarToken(r.access_token, r.expires_in);
      resolve(r.access_token);
    }
  });
  tc.requestAccessToken({prompt:'consent'});
});

// Importa eventos externos (Google Calendar / iCal) como citas "Servicio Airbnb" sin duplicar.
// Lee SIEMPRE los datos más recientes (getD) justo antes de guardar, para no pisar cambios hechos mientras se descargaba el calendario.
const importExternalEvents = (getD, commit, events) => {
  const D = getD();
  const appts = D.appointments||[];
  const known = new Set();
  appts.forEach(a=>{ if(a.gcalEventId)known.add(a.gcalEventId); if(a.icalUid)known.add(a.icalUid); });
  const sameSlot = ev => appts.some(a=>a.source==='airbnb'&&a.date===ev.date&&a.time===ev.time&&(a.clientName||'')===(ev.title||'Reserva Airbnb'));
  let svcAirbnb = (D.services||[]).find(s=>s.name==='Servicio Airbnb');
  let updServices = D.services||[];
  if (!svcAirbnb) {
    svcAirbnb = {id:nid(D.services||[]),name:'Servicio Airbnb',duration:60,price:0,category:'Especial',description:'Reserva entrante desde Airbnb',active:true,webVisible:false,allowedResources:[],variants:[]};
    updServices = [...updServices, svcAirbnb];
  }
  const fresh = events.filter(ev => ev.id && !known.has(ev.id) && !(ev.uid&&known.has(ev.uid)) && !sameSlot(ev));
  if (fresh.length===0) return {ok:true, msg:`Todo sincronizado. ${events.length} eventos revisados, sin nuevos.`, count:0};
  const baseId = nid(appts);
  const nuevas = fresh.map((ev, idx) => ({
    id: baseId + idx,
    clientId: null,
    clientName: ev.title || 'Reserva Airbnb',
    serviceId: svcAirbnb.id,
    serviceName: 'Servicio Airbnb',
    staffId: (D.staff||[])[0]?.id || null,
    staffName: (D.staff||[])[0]?.name || '',
    date: ev.date,
    time: ev.time,
    duration: ev.duration || 60,
    price: 0,
    status: 'confirmed',
    notes: ev.description || '',
    source: 'airbnb',
    gcalEventId: ev.id,
    icalUid: ev.uid || null,
    deposito: false,
    deposito_monto: 0,
  }));
  commit({...D, services:updServices, appointments:[...appts,...nuevas]});
  return {ok:true, msg:`✅ ${nuevas.length} nueva${nuevas.length!==1?'s':''} reserva${nuevas.length!==1?'s':''} importada${nuevas.length!==1?'s':''} de Airbnb.`, count:nuevas.length};
};

// — Vía A: Google Calendar con inicio de sesión (el permiso caduca a la hora)
const syncAirbnbCalendar = async (Dp, commit) => {
  const getD = typeof Dp==='function' ? Dp : ()=>Dp;
  const token = getCalendarToken();
  if (!token) return {ok:false, msg:'No conectado a Google Calendar'};
  const calName = getD().settings?.airbnbCalendarName || 'chorouk elkawkab';
  try {
    const listRes = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
      headers: {Authorization: `Bearer ${token}`}
    });
    if (listRes.status === 401) { localStorage.removeItem('sc:gcal_token'); return {ok:false, msg:'Sesión expirada. Reconecta Google Calendar.'}; }
    const listData = await listRes.json();
    const cal = (listData.items||[]).find(c => c.summary?.toLowerCase() === calName.toLowerCase());
    if (!cal) return {ok:false, msg:`Calendario "${calName}" no encontrado. Comprueba el nombre en Configuración.`};
    const desde = new Date(); desde.setDate(desde.getDate() - 30);
    const hasta = new Date(); hasta.setDate(hasta.getDate() + 90);
    const evRes = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?timeMin=${desde.toISOString()}&timeMax=${hasta.toISOString()}&singleEvents=true&orderBy=startTime&maxResults=250`,
      {headers: {Authorization: `Bearer ${token}`}}
    );
    const evData = await evRes.json();
    const events = (evData.items || []).filter(ev=>ev.status!=='cancelled').map(ev=>{
      const startRaw = ev.start?.dateTime || ev.start?.date;
      const hasTime = !!ev.start?.dateTime;
      const st = hasTime ? new Date(ev.start.dateTime) : null;
      const en = ev.end?.dateTime ? new Date(ev.end.dateTime) : null;
      const mins = st&&en ? Math.round((en-st)/60000) : 60;
      return {
        id: ev.id, uid: ev.iCalUID || null,
        title: ev.summary, description: ev.description,
        date: hasTime ? ymd(st) : (startRaw||tod()).split('T')[0],
        time: hasTime ? st.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'}) : '10:00',
        duration: mins>=15&&mins<=480 ? mins : 60,
      };
    });
    return importExternalEvents(getD, commit, events);
  } catch(e) {
    return {ok:false, msg:`Error: ${e.message}`};
  }
};

// — Vía B: dirección iCal (no necesita iniciar sesión, no caduca). Pasa por la función ical-proxy de Supabase.
const parseICS = (txt) => {
  const raw = (txt||'').replace(/\r?\n[ \t]/g,'');
  const events = []; let cur = null;
  raw.split(/\r?\n/).forEach(line=>{
    if (line==='BEGIN:VEVENT') { cur = {}; return; }
    if (line==='END:VEVENT') { if(cur)events.push(cur); cur=null; return; }
    if (!cur) return;
    const i = line.indexOf(':'); if (i<0) return;
    const name = line.slice(0,i).split(';')[0].toUpperCase();
    cur[name] = line.slice(i+1).replace(/\\n/gi,'\n').replace(/\\,/g,',').replace(/\;/g,';').replace(/\\\\/g,'\\');
  });
  return events;
};
const icsWhen = (v) => {
  const m = (v||'').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const pad = n => String(n).padStart(2,'0');
  if (!m[4]) return {date:`${m[1]}-${m[2]}-${m[3]}`, time:'10:00', ts:new Date(+m[1],+m[2]-1,+m[3]).getTime(), allDay:true};
  if (m[7]) { const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+(m[6]||0))); return {date:ymd(d), time:`${pad(d.getHours())}:${pad(d.getMinutes())}`, ts:d.getTime(), allDay:false}; }
  return {date:`${m[1]}-${m[2]}-${m[3]}`, time:`${m[4]}:${m[5]}`, ts:new Date(+m[1],+m[2]-1,+m[3],+m[4],+m[5]).getTime(), allDay:false};
};
const syncIcalCalendar = async (Dp, commit) => {
  const getD = typeof Dp==='function' ? Dp : ()=>Dp;
  const url = (getD().settings?.airbnbIcalUrl||'').trim();
  if (!url) return {ok:false, msg:'Falta la dirección iCal en Configuración.'};
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/ical-proxy?url=${encodeURIComponent(url)}`, {headers:{Authorization:`Bearer ${SUPABASE_KEY}`, apikey:SUPABASE_KEY}});
    if (!res.ok) return {ok:false, msg:`No se pudo leer el calendario (error ${res.status}). Comprueba la dirección y que la función ical-proxy esté creada en Supabase.`};
    const txt = await res.text();
    if (!txt.includes('BEGIN:VCALENDAR')) return {ok:false, msg:'La dirección no devuelve un calendario iCal válido.'};
    const desde = Date.now()-30*86400000, hasta = Date.now()+120*86400000;
    const events = parseICS(txt).filter(e=>(e.STATUS||'').toUpperCase()!=='CANCELLED').map(e=>{
      const st = icsWhen(e.DTSTART), en = icsWhen(e.DTEND);
      if (!st || !e.UID) return null;
      const mins = !st.allDay&&en ? Math.round((en.ts-st.ts)/60000) : 60;
      return {id:`ics:${e.UID}`, uid:e.UID, title:e.SUMMARY, description:e.DESCRIPTION, date:st.date, time:st.time, ts:st.ts, duration:mins>=15&&mins<=480?mins:60};
    }).filter(e=>e && e.ts>=desde && e.ts<=hasta);
    return importExternalEvents(getD, commit, events);
  } catch(e) {
    return {ok:false, msg:`Error: ${e.message}`};
  }
};
// Elige la vía automáticamente: si hay dirección iCal se usa esa; si no, Google Calendar con sesión.
const hasAirbnbSync = (D) => !!(D?.settings?.airbnbIcalUrl || getCalendarToken());
const syncAirbnbAuto = (Dp, commit) => {
  const D = typeof Dp==='function' ? Dp() : Dp;
  return D?.settings?.airbnbIcalUrl ? syncIcalCalendar(Dp, commit) : syncAirbnbCalendar(Dp, commit);
};


// ═══════════════════════════════════════════════════════════════════════════════
// UTILS
// ═══════════════════════════════════════════════════════════════════════════════
const fmt  = n => `${(+n||0).toFixed(2)}€`;
const ymd  = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const tod  = () => ymd(new Date());
const addDays = (ds,n) => { const d=new Date(ds+'T12:00:00'); d.setDate(d.getDate()+n); return ymd(d); };
const weekStart = ds => { const d=new Date(ds+'T12:00:00'); d.setDate(d.getDate()-((d.getDay()+6)%7)); return ymd(d); };
const isSundayDate = ds => !!ds && new Date(ds+'T12:00:00').getDay()===0;
const r2 = x => Math.round((+x||0)*100)/100;
const normTxt = s => (s||'').toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const nid  = a => a?.length ? Math.max(...a.map(x=>+x.id||0))+1 : 1;
const ADMIN_PASS = import.meta.env.VITE_ADMIN_PASS;
const DELETE_CODE = '1971'; 

// ═══════════════════════════════════════════════════════════════════════════════
// SEED
// ═══════════════════════════════════════════════════════════════════════════════
const SEED = {
  services:[
    {id:1,name:'Hammam Tradicional',duration:60,price:65,category:'Hammam',description:'Ritual auténtico con kessa de seda y arcilla ghassoul. Purificación total del cuerpo.',active:true,webVisible:true,allowedResources:[3],variants:[]},
    {id:2,name:'Tratamiento Capilar Argán',duration:90,price:85,category:'Cabello',description:'Nutrición profunda con aceite de argán 100% puro. Cabello brillante desde la primera sesión.',active:true,webVisible:true,allowedResources:[1,2],variants:[]},
    {id:3,name:'Masaje Relajante',duration:60,price:70,category:'Masaje',description:'Con aceites esenciales de rosa y jazmín. Libera tensiones y nutre la piel.',active:true,webVisible:true,allowedResources:[1,2],variants:[]},
    {id:4,name:'Facial Aloe & Miel',duration:45,price:55,category:'Facial',description:'Hidratación profunda con ingredientes naturales. Piel suave y luminosa.',active:true,webVisible:true,allowedResources:[1,2],variants:[]},
    {id:5,name:'Keratina Marroquí',duration:120,price:120,category:'Cabello',description:'Alisado duradero con keratina y argán. Resultado profesional hasta 3 meses.',active:true,webVisible:true,allowedResources:[1,2],variants:[]},
    {id:6,name:'Ritual Novia',duration:180,price:200,category:'Especial',description:'Experiencia completa: hammam + tratamiento capilar + maquillaje.',active:true,webVisible:true,allowedResources:[],variants:[]},
  ],
  products:[],
  appointments:[],
  clients:[],
  staff:[],
  suppliers:[],
  inventory:[],
  transactions:[],
  orders:[],
  resources:[
    {id:1,name:'Cabina 1',type:'cabina',description:'Tratamientos capilares',active:true,color:'#2A7A6F'},
    {id:2,name:'Cabina 2',type:'cabina',description:'Hammam y masajes',active:true,color:'#C9A96E'},
    {id:3,name:'Zona Hammam',type:'zona',description:'Área de hammam colectivo',active:true,color:'#C4622D'},
    {id:4,name:'Silla 1',type:'silla',description:'Peinado y acabados',active:true,color:'#9B7FD4'},
    {id:5,name:'Silla 2',type:'silla',description:'Peinado y acabados',active:true,color:'#5B9BD4'},
  ],
  cierres:[],
  aperturas:[],
  blocks:[],
  fichajes:[],
  documents:[],
  settings:{googlePlaceId:'',googleApiKey:''},
  reviews:[
    {id:1,name:'Carmen R.',rating:5,text:'Un lugar increíble. El hammam tradicional es una experiencia única, salí completamente renovada.',service:'Hammam Tradicional',date:'2026-05-15'},
    {id:2,name:'Lucía M.',rating:5,text:'El tratamiento de keratina marroquí es espectacular. Mi cabello nunca había estado tan suave.',service:'Keratina Marroquí',date:'2026-05-02'},
    {id:3,name:'Ana García',rating:5,text:'Saadia es una artista. El ambiente es precioso y los productos son de altísima calidad.',service:'Tratamiento Capilar',date:'2026-04-28'},
  ],
  giftCards:[],
  leads:[],
  comercial:{
    fase_actual:'A',
    palanca_activa:'visitas',
    objetivos:{
      objetivo_mensual:4609,
      ticket_objetivo:140,
      visitas_objetivo_mes:33,
      bonos_objetivo_fase0:1500,
      semanas_mes:4,
      conversion_diag_reserva_objetivo:0.50,
      horas_cabina_dia:8,
      dias_laborables_mes:24,
      n_especialistas:2,
      duracion_media_h:1.5,
      incremento_visitas:0.15,
      incremento_ticket:0.10,
      incremento_suscripciones:0.20,
      meses_consecutivos:2,
      ticket_revision_umbral:250,
    },
    historial_hitos:[],
    meses_cumplidos_seguidos:0,
    propuesta_pendiente:null,
  },
};

// ═══════════════════════════════════════════════════════════════════════════════
// TEMAS — web (crema) y admin (oscuro)
// ═══════════════════════════════════════════════════════════════════════════════
const WEB = {bg:'#0D0A08',sf:'#1A1210',sf2:'#231815',bd:'rgba(201,169,110,0.15)',gold:'#C9A96E',dark:'#F0E8DA',text:'#E8DDD0',muted:'#8A7A6A',light:'#1F1610',sand:'#2A1E15',teal:'#2A7A6F',terra:'#C4622D'};
const ADM = {bg:'#0B0B0B',sf:'#141414',sf2:'#1D1D1D',bd:'rgba(201,169,110,0.12)',gold:'#C9A96E',teal:'#2A7A6F',terra:'#C4622D',text:'#F0EBE0',muted:'#7A7570'};


// ── Teléfono con prefijo de país (desplegable con buscador) ──
// [ISO, nombre, prefijo] · los primeros son los más habituales para ShinyCandle
const COUNTRIES=[['ES','España','34'],['MA','Marruecos','212'],['FR','Francia','33'],['IT','Italia','39'],['PT','Portugal','351'],['GB','Reino Unido','44'],['DE','Alemania','49'],['NL','Países Bajos','31'],['BE','Bélgica','32'],['US','Estados Unidos','1'],
['AF','Afganistán','93'],['AL','Albania','355'],['DZ','Argelia','213'],['AD','Andorra','376'],['AO','Angola','244'],['SA','Arabia Saudí','966'],['AR','Argentina','54'],['AM','Armenia','374'],['AU','Australia','61'],['AT','Austria','43'],['AZ','Azerbaiyán','994'],['BD','Bangladés','880'],['BY','Bielorrusia','375'],['BO','Bolivia','591'],['BA','Bosnia y Herzegovina','387'],['BR','Brasil','55'],['BG','Bulgaria','359'],['CV','Cabo Verde','238'],['CM','Camerún','237'],['CA','Canadá','1'],['QA','Catar','974'],['CL','Chile','56'],['CN','China','86'],['CY','Chipre','357'],['CO','Colombia','57'],['KR','Corea del Sur','82'],['CI','Costa de Marfil','225'],['CR','Costa Rica','506'],['HR','Croacia','385'],['CU','Cuba','53'],['DK','Dinamarca','45'],['EC','Ecuador','593'],['EG','Egipto','20'],['SV','El Salvador','503'],['AE','Emiratos Árabes Unidos','971'],['SK','Eslovaquia','421'],['SI','Eslovenia','386'],['EE','Estonia','372'],['ET','Etiopía','251'],['PH','Filipinas','63'],['FI','Finlandia','358'],['GE','Georgia','995'],['GH','Ghana','233'],['GI','Gibraltar','350'],['GR','Grecia','30'],['GT','Guatemala','502'],['GN','Guinea','224'],['GQ','Guinea Ecuatorial','240'],['GM','Gambia','220'],['HT','Haití','509'],['HN','Honduras','504'],['HK','Hong Kong','852'],['HU','Hungría','36'],['IN','India','91'],['ID','Indonesia','62'],['IQ','Irak','964'],['IR','Irán','98'],['IE','Irlanda','353'],['IS','Islandia','354'],['IL','Israel','972'],['JM','Jamaica','1'],['JP','Japón','81'],['JO','Jordania','962'],['KZ','Kazajistán','7'],['KE','Kenia','254'],['KW','Kuwait','965'],['LV','Letonia','371'],['LB','Líbano','961'],['LY','Libia','218'],['LI','Liechtenstein','423'],['LT','Lituania','370'],['LU','Luxemburgo','352'],['MY','Malasia','60'],['ML','Malí','223'],['MT','Malta','356'],['MR','Mauritania','222'],['MX','México','52'],['MD','Moldavia','373'],['MC','Mónaco','377'],['ME','Montenegro','382'],['MZ','Mozambique','258'],['NP','Nepal','977'],['NI','Nicaragua','505'],['NG','Nigeria','234'],['NO','Noruega','47'],['NZ','Nueva Zelanda','64'],['OM','Omán','968'],['PK','Pakistán','92'],['PA','Panamá','507'],['PY','Paraguay','595'],['PE','Perú','51'],['PL','Polonia','48'],['PR','Puerto Rico','1'],['CZ','República Checa','420'],['DO','República Dominicana','1'],['RO','Rumanía','40'],['RU','Rusia','7'],['SN','Senegal','221'],['RS','Serbia','381'],['SG','Singapur','65'],['SY','Siria','963'],['LK','Sri Lanka','94'],['ZA','Sudáfrica','27'],['SE','Suecia','46'],['CH','Suiza','41'],['TH','Tailandia','66'],['TN','Túnez','216'],['TR','Turquía','90'],['UA','Ucrania','380'],['UZ','Uzbekistán','998'],['UY','Uruguay','598'],['VE','Venezuela','58'],['VN','Vietnam','84']];
const flagOf=iso=>iso.replace(/./g,c=>String.fromCodePoint(127397+c.charCodeAt(0)));
// Clave para comparar teléfonos: solo dígitos; un número español de 9 cifras sin prefijo se trata como +34
const phoneKey=p=>{let d=String(p||'').replace(/\D/g,'');if(String(p||'').trim().startsWith('00'))d=d.replace(/^00/,'');if(d.length===9)d='34'+d;return d;};
function splitIntl(str){ // "+34612345678" / "0034 612…" → {iso, num}
  const t=String(str||'').trim().replace(/^00/,'+');if(!t.startsWith('+'))return null;
  const d=t.slice(1).replace(/\D/g,'');
  for(const L of [3,2,1]){const dial=d.slice(0,L);const c=COUNTRIES.find(x=>x[2]===dial);if(c&&d.length>L)return {iso:c[0],num:d.slice(L)};}
  return null;
}
function PhoneField({value,onChange,inputStyle}){
  const init=()=>{const sp=splitIntl(value);return sp||{iso:'ES',num:String(value||'')};};
  const [st,setSt]=useState(init);
  const [open,setOpen]=useState(false);
  const [q,setQ]=useState('');
  const box=useRef(null);const numRef=useRef(null);
  const country=COUNTRIES.find(c=>c[0]===st.iso)||COUNTRIES[0];
  const emit=(iso,num)=>{const c=COUNTRIES.find(x=>x[0]===iso)||COUNTRIES[0];setSt({iso,num});onChange(num.trim()?`+${c[2]} ${num.trim()}`:'');};
  useEffect(()=>{if(!open)return;const h=e=>{if(box.current&&!box.current.contains(e.target))setOpen(false);};document.addEventListener('mousedown',h);document.addEventListener('touchstart',h);return()=>{document.removeEventListener('mousedown',h);document.removeEventListener('touchstart',h);};},[open]);
  const qn=normTxt(q).trim();const qd=qn.replace(/\D/g,'');
  const list=!qn?COUNTRIES:COUNTRIES.filter(c=>normTxt(c[1]).includes(qn)||c[0].toLowerCase()===qn||(qd&&c[2].startsWith(qd)));
  const pick=c=>{setOpen(false);setQ('');emit(c[0],st.num);setTimeout(()=>numRef.current&&numRef.current.focus(),30);};
  const onNum=e=>{
    const v=e.target.value;
    const sp=splitIntl(v);
    if(sp){emit(sp.iso,sp.num);return;}               // pegó un número internacional completo
    emit(st.iso,v.replace(/[^\d\s]/g,''));
  };
  return(
    <div ref={box} style={{position:'relative',display:'flex',gap:8}}>
      <button type="button" onClick={()=>{setOpen(o=>!o);setQ('');}} aria-label="Prefijo del país" style={{...inputStyle,width:'auto',flexShrink:0,display:'flex',alignItems:'center',gap:6,cursor:'pointer',background:'#fff',color:'#222',padding:'11px 10px'}}>
        <span style={{fontSize:17,lineHeight:1}}>{flagOf(country[0])}</span><span style={{fontWeight:600}}>+{country[2]}</span><span style={{fontSize:9,opacity:.6}}>▼</span>
      </button>
      <input ref={numRef} type="tel" inputMode="tel" autoComplete="tel-national" value={st.num} onChange={onNum} placeholder="6XX XXX XXX" style={{...inputStyle,flex:1,minWidth:0}}/>
      {open&&<div style={{position:'absolute',top:'calc(100% + 4px)',left:0,width:'min(320px,100%)',background:'#fff',color:'#222',border:'1px solid #d9cdb8',borderRadius:12,boxShadow:'0 12px 32px rgba(0,0,0,.28)',zIndex:50,overflow:'hidden'}}>
        <div style={{padding:8,borderBottom:'1px solid #eee3d0'}}>
          <input autoFocus value={q} onChange={e=>setQ(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&list[0]){e.preventDefault();pick(list[0]);}if(e.key==='Escape')setOpen(false);}} placeholder="Busca país o prefijo (ej. 212)" style={{width:'100%',boxSizing:'border-box',padding:'9px 11px',border:'1px solid #d9cdb8',borderRadius:8,fontSize:14,fontFamily:'inherit',outline:'none',background:'#fff',color:'#222'}}/>
        </div>
        <div style={{maxHeight:230,overflowY:'auto'}}>
          {list.length===0&&<div style={{padding:'12px 14px',fontSize:13,color:'#888'}}>Sin resultados</div>}
          {list.map(c=>(
            <button type="button" key={c[0]} onClick={()=>pick(c)} style={{display:'flex',alignItems:'center',gap:10,width:'100%',padding:'9px 12px',border:'none',background:c[0]===st.iso?'#f6efe0':'transparent',cursor:'pointer',textAlign:'left',fontFamily:'inherit',fontSize:14,color:'#222'}}>
              <span style={{fontSize:18,width:24}}>{flagOf(c[0])}</span><span style={{flex:1}}>{c[1]}</span><span style={{color:'#8a7a62',fontWeight:600}}>+{c[2]}</span>
            </button>))}
        </div>
      </div>}
    </div>
  );
}

// ── Avisos automáticos (función 'notify' de Supabase) y WhatsApp ──
const notifyFn=async(body)=>{try{const {data,error}=await supabase.functions.invoke('notify',{body});if(error)return {ok:false,error:String(error.message||error)};return data||{ok:false};}catch(e){return {ok:false,error:String(e.message||e)};}};
const waPhone=p=>{let d=String(p||'').replace(/\D/g,'');if(d.startsWith('00'))d=d.slice(2);if(d.length===9)d='34'+d;return d;};
const dayLabelEs=ds=>{const s=new Date(ds+'T12:00').toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'});return s.charAt(0).toUpperCase()+s.slice(1);};
const waText=(a,kind,settings)=>{
  const first=(a.clientName||'').split(' ')[0]||'';
  const when=`${dayLabelEs(a.date)} a las ${a.time}h`;
  const dep=(a.depositRequired&&!a.deposito)?`\n\n☀️ Al ser domingo, necesitamos una paga y señal de ${fmt(a.deposito_monto)} (se descuenta del precio). Puedes pagarla por ${a.depositMethod==='transferencia'?'transferencia':a.depositMethod==='enlace'?'enlace de pago':'Bizum al +34 674 461 598'}. Puedes cancelar o cambiar hasta 24 h antes conservando la señal.`:'';
  if(kind==='remind')return `Hola ${first}! 🌿 Te recordamos tu cita en ShinyCandle: ${when} — ${a.serviceName}.\n📍 C/ Sant Antoni Maria Claret 79, Barcelona.\n¿Nos confirmas que vienes? 🙏 Si necesitas cambiarla, avísanos lo antes posible.${dep}`;
  return `Hola ${first}! ✨ Te confirmamos tu cita en ShinyCandle: ${when} — ${a.serviceName}.\n📍 C/ Sant Antoni Maria Claret 79, Barcelona.\nSi necesitas cambiarla o cancelarla, avísanos con 24 h. ¡Te esperamos!${dep}`;
};
const HEARD_OPTS = [['instagram','📸 Instagram'],['tiktok','🎵 TikTok'],['facebook','👍 Facebook'],['google','🔎 Google / Maps'],['recomendacion','💬 Me lo recomendó alguien'],['calle','🚶 Pasé por delante'],['airbnb','🏠 Airbnb'],['otro','✏️ Otro']];
const heardLabel=(k,other)=>{if(!k)return '';const o=HEARD_OPTS.find(x=>x[0]===k);const l=o?o[1].replace(/^\S+\s/,''):k;return k==='otro'&&other?`Otro: ${other}`:l;};
const ALERT_TYPES = {alergia:{label:'🚨 Alergia',color:'#C4622D'},descuento:{label:'💰 Descuento',color:'#2A7A6F'},aviso:{label:'⚠️ Aviso',color:'#C9A96E'},nota:{label:'📝 Nota',color:'#9B7FD4'}};
const SL = {confirmed:'Confirmada',pending:'Pendiente',completed:'Completada',cancelled:'Cancelada'};
const SC = {confirmed:'#2A7A6F',pending:'#C9A96E',completed:'#555',cancelled:'#C4622D'};
const PMETS = [{id:'tarjeta',label:'Tarjeta',I:CreditCard},{id:'efectivo',label:'Efectivo',I:Banknote},{id:'bizum',label:'Bizum',I:Smartphone},{id:'transferencia',label:'Transf.',I:ArrowLeftRight}];
const EMOJIS = {'Cabello':'🧴','Hammam':'🫙','Cuerpo':'🧼','Facial':'✨','Masaje':'💆'};
const CAT_COLORS = {Hammam:'rgba(29,107,95,0.12)',Cabello:'rgba(184,146,74,0.12)',Masaje:'rgba(180,120,80,0.1)',Facial:'rgba(160,140,200,0.1)',Especial:'rgba(184,146,74,0.2)',Cuerpo:'rgba(100,150,120,0.1)'};

// ═══════════════════════════════════════════════════════════════════════════════
// DISPONIBILIDAD
// ═══════════════════════════════════════════════════════════════════════════════
// Horario del salón: lunes a sábado 10:00–21:00. Domingos: solo con cita previa y señal del 50%.
const OPEN_MIN = 10*60, CLOSE_MIN = 21*60;
const ALL_SLOTS = (()=>{const a=[];for(let m=OPEN_MIN;m<CLOSE_MIN;m+=30)a.push(`${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`);return a;})();
function freeSlots(date, staffId, duration, appointments, blocks, staffList=[]) {
  if (!date) return ALL_SLOTS;
  const now = new Date();
  const busy = (appointments||[]).filter(a => a.date===date && (!staffId||a.staffId===+staffId) && a.status!=='cancelled');
  const staffMember = staffId ? (staffList||[]).find(s=>s.id===+staffId) : null;
  const dayOfWeek = new Date(date+'T12:00:00').getDay();
  const daySched = staffMember?.weeklySchedule?.[dayOfWeek];
  if(staffMember?.weeklySchedule && (!daySched || !daySched.active) && dayOfWeek!==0) return []; // domingo: se reserva con cita previa
  const workStart = daySched?.active&&daySched?.start ? (()=>{const[h,m]=daySched.start.split(':').map(Number);return h*60+m;})() : 0;
  const workEnd = daySched?.active&&daySched?.end ? (()=>{const[h,m]=daySched.end.split(':').map(Number);return h*60+m;})() : 24*60;
  const staffBlocks = staffId ? (blocks||[]).filter(b=>{
    const sid=+staffId;
    return b.staffId===sid && b.startDate<=date && b.endDate>=date;
  }) : [];
  if(staffBlocks.some(b=>b.allDay)) return [];
  return ALL_SLOTS.filter(slot => {
    const [h,m] = slot.split(':').map(Number), s=h*60+m, e=s+duration;
    if (e>CLOSE_MIN) return false;
    if (date===tod() && s<=now.getHours()*60+now.getMinutes()+30) return false;
    if(staffMember?.weeklySchedule && daySched?.active){
      if(s < workStart || e > workEnd) return false;
    }
    if(staffBlocks.some(b=>{
      if(b.allDay)return true;
      const [bh,bm]=b.startTime.split(':').map(Number),[eh,em]=b.endTime.split(':').map(Number);
      const bs=bh*60+bm, be=eh*60+em;
      return s<be && e>bs;
    })) return false;
    return !busy.some(a => { const [ah,am]=(a.time||'00:00').split(':').map(Number),as=ah*60+am,ae=as+(a.duration||60); return s<ae&&e>as; });
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENTES COMPARTIDOS
// ═══════════════════════════════════════════════════════════════════════════════
function MiniCal({value, onChange, minDate}) {
  const [view,setView] = useState(() => { const d=new Date(value||tod()); return new Date(d.getFullYear(),d.getMonth(),1); });
  const yr=view.getFullYear(), mo=view.getMonth();
  const label = new Date(yr,mo,1).toLocaleDateString('es-ES',{month:'long',year:'numeric'});
  const first = (new Date(yr,mo,1).getDay()+6)%7;
  const dim = new Date(yr,mo+1,0).getDate();
  const min = minDate||tod();
  const cells = []; for(let i=0;i<first;i++) cells.push(null);
  for(let d=1;d<=dim;d++){const ds=`${yr}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;cells.push({d,ds,dis:ds<min});}
  const G=WEB.gold;
  return(
    <div style={{background:WEB.sf,border:`1px solid ${WEB.bd}`,borderRadius:14,padding:16,boxShadow:'0 4px 20px rgba(0,0,0,0.07)'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
        <button onClick={()=>setView(v=>new Date(v.getFullYear(),v.getMonth()-1,1))} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,padding:4}}><ChevronLeft size={16}/></button>
        <span style={{fontSize:14,fontWeight:600,color:WEB.text,textTransform:'capitalize'}}>{label}</span>
        <button onClick={()=>setView(v=>new Date(v.getFullYear(),v.getMonth()+1,1))} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,padding:4}}><ChevronRight size={16}/></button>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:2}}>
        {['Lu','Ma','Mi','Ju','Vi','Sá','Do'].map(d=><div key={d} style={{textAlign:'center',fontSize:10,color:WEB.muted,padding:'3px 0',fontWeight:600}}>{d}</div>)}
        {cells.map((cell,i)=>cell===null?<div key={`e${i}`}/>:(
          <button key={cell.ds} disabled={cell.dis} onClick={()=>onChange(cell.ds)} style={{padding:'6px 2px',border:'none',borderRadius:7,cursor:cell.dis?'not-allowed':'pointer',textAlign:'center',background:value===cell.ds?G:cell.ds===tod()?`${G}18`:'transparent',color:value===cell.ds?'#fff':cell.dis?'#ccc':WEB.text,fontSize:12,fontWeight:cell.ds===tod()?700:400,opacity:cell.dis?0.3:1}}>
            {cell.d}
          </button>
        ))}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ██████ VISTA WEB PÚBLICA ██████
// ═══════════════════════════════════════════════════════════════════════════════

// Modal de confirmación (reemplaza window.confirm que está bloqueado en sandboxes)
function ConfirmModal({msg, onOk, onCancel}){
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:500,backdropFilter:'blur(4px)'}}>
      <div style={{background:ADM.sf,border:`1px solid ${ADM.bd}`,borderRadius:16,padding:28,width:320,textAlign:'center',boxShadow:'0 20px 60px rgba(0,0,0,0.4)'}}>
        <div style={{fontSize:32,marginBottom:12}}>🗑</div>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:17,color:ADM.text,marginBottom:8}}>¿Eliminar?</div>
        <div style={{fontSize:13,color:ADM.muted,marginBottom:22,lineHeight:1.6}}>{msg||'Esta acción no se puede deshacer.'}</div>
        <div style={{display:'flex',gap:10}}>
          <button onClick={onCancel} style={{flex:1,padding:'10px',border:`1px solid ${ADM.bd}`,borderRadius:10,background:'transparent',color:ADM.muted,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Cancelar</button>
          <button onClick={onOk} style={{flex:1,padding:'10px',border:'none',borderRadius:10,background:ADM.terra,color:'#fff',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Eliminar</button>
        </div>
      </div>
    </div>
  );
}

// Hook para usar el confirm modal fácilmente
function useConfirm(){
  const [state,setState]=useState(null); // {msg, resolve}
  const ask=(msg)=>new Promise(resolve=>setState({msg,resolve}));
  const modal=state?(
    <ConfirmModal msg={state.msg}
      onOk={()=>{state.resolve(true);setState(null);}}
      onCancel={()=>{state.resolve(false);setState(null);}}
    />
  ):null;
  return [ask, modal];
}

const ATABS = [{id:'dashboard',I:LayoutDashboard,label:'Dashboard'},{id:'agenda',I:Calendar,label:'Agenda'},{id:'clientes',I:Users,label:'Clientes'},{id:'servicios',I:Sparkles,label:'Servicios'},{id:'productos',I:Package,label:'Productos'},{id:'inventario',I:Archive,label:'Inventario'},{id:'proveedores',I:Truck,label:'Proveedores'},{id:'caja',I:DollarSign,label:'Caja'},{id:'personal',I:UserCheck,label:'Personal'},{id:'pedidos',I:Package,label:'Pedidos Web'},{id:'recursos',I:Archive,label:'Recursos'},{id:'config',I:UserCheck,label:'Configuración'},{id:'bloqueos',I:Ban,label:'Bloqueos'},{id:'informes',I:BarChart2,label:'Informes'},{id:'presencia',I:Clock,label:'Presencia'},{id:'tarjetas',I:CreditCard,label:'Tarjetas Regalo'},{id:'comercial',I:TrendingUp,label:'Comercial 📊'}];


// ── Asignación automática de recursos ──────────────────────────────────────
function autoAssignResource(service,date,time,duration,appointments,resources){
  if(!date||!time||!duration||!service)return null;
  const allowed=service.allowedResources;
  const eligible=(resources||[]).filter(r=>{
    if(!r.active)return false;
    if(allowed&&allowed.length>0)return allowed.includes(r.id);
    return true;
  });
  const[sh,sm]=time.split(':').map(Number);
  const start=sh*60+sm,end=start+(duration||60);
  for(const r of eligible){
    const busy=(appointments||[]).some(a=>{
      if(a.resourceId!==r.id||a.date!==date||a.status==='cancelled')return false;
      const[ah,am]=(a.time||'00:00').split(':').map(Number);
      const as=ah*60+am,ae=as+(a.duration||60);
      return start<ae&&end>as;
    });
    if(!busy)return r;
  }
  return null;
}

function AdminApp({D, commit, onExit}) {
  const [tab,setTab] = useState('dashboard');
  const [modal,setModal] = useState(null);
  const [delState,setDelState] = useState(null); // {msg, fn}
  const ask = (fn, msg) => setDelState({fn, msg: msg||'Esta acción no se puede deshacer.'});
  const pendingOrders = (D.orders||[]).filter(o=>o.status==='pending');
  const low = (D.inventory||[]).filter(i=>i.quantity<=i.minQuantity);
  const p = {D, commit, setModal, ask};
  // Sincronización automática de Airbnb: al abrir el panel y cada 15 minutos mientras esté abierto
  const dRef = useRef(D); dRef.current = D;
  useEffect(()=>{
    const run = () => { if(hasAirbnbSync(dRef.current)) syncAirbnbAuto(()=>dRef.current, commit).catch(()=>{}); };
    const t0 = setTimeout(run, 4000);
    const id = setInterval(run, 15*60*1000);
    return () => { clearTimeout(t0); clearInterval(id); };
  },[]);
  return(
    <div style={{display:'flex',minHeight:'100vh',background:ADM.bg,fontFamily:"'Nunito',sans-serif",color:ADM.text}}>
      <aside style={{width:204,background:ADM.sf,borderRight:`1px solid ${ADM.bd}`,display:'flex',flexDirection:'column',position:'sticky',top:0,height:'100vh',flexShrink:0,overflowY:'auto'}}>
        <div style={{padding:'20px 16px 14px',borderBottom:`1px solid ${ADM.bd}`}}><div style={{fontFamily:"'Playfair Display',serif",fontSize:18,color:ADM.gold}}>ShinyCandle</div><div style={{fontSize:9,color:ADM.muted,marginTop:2,letterSpacing:1.5}}>PANEL DE GESTIÓN</div></div>
        <nav style={{flex:1,padding:'6px 0'}}>
          {ATABS.map(({id,I,label})=>{
            const badge=id==='pedidos'?pendingOrders.length:0;
            return(<button key={id} onClick={()=>setTab(id)} style={{display:'flex',alignItems:'center',gap:9,padding:'9px 16px',width:'100%',border:'none',background:tab===id?`${ADM.gold}12`:'transparent',color:tab===id?ADM.gold:ADM.muted,borderLeft:tab===id?`2px solid ${ADM.gold}`:'2px solid transparent',fontSize:12,fontWeight:tab===id?600:400,cursor:'pointer',fontFamily:'inherit'}}>
              <I size={14}/>{label}
              {badge>0&&<span style={{marginLeft:'auto',background:ADM.terra,color:'#fff',borderRadius:10,padding:'1px 6px',fontSize:10,fontWeight:700}}>{badge}</span>}
            </button>);
          })}
        </nav>
        <button onClick={onExit} style={{margin:'10px 12px 14px',display:'flex',alignItems:'center',gap:8,padding:'9px 14px',border:`1px solid ${ADM.bd}`,borderRadius:10,background:'transparent',color:ADM.muted,fontSize:12,cursor:'pointer',fontFamily:'inherit'}}><LogOut size={13}/>{PANEL_MODE?'Cerrar sesión':'Volver a la web'}</button>
      </aside>
      <div style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden'}}>
        <header style={{padding:'13px 24px',borderBottom:`1px solid ${ADM.bd}`,background:ADM.sf,display:'flex',alignItems:'center',justifyContent:'space-between',position:'sticky',top:0,zIndex:10}}>
          <div><div style={{fontFamily:"'Playfair Display',serif",fontSize:17,fontWeight:600}}>{ATABS.find(t=>t.id===tab)?.label}</div><div style={{fontSize:11,color:ADM.muted,marginTop:1}}>{new Date().toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</div></div>
          <div style={{display:'flex',gap:10,alignItems:'center'}}>
            {low.length>0&&<div style={{display:'flex',alignItems:'center',gap:6,background:`${ADM.terra}12`,color:ADM.terra,padding:'5px 11px',borderRadius:20,fontSize:11,border:`1px solid ${ADM.terra}30`}}><AlertTriangle size={12}/>{low.length} stock bajo</div>}
            {pendingOrders.length>0&&<div onClick={()=>setTab('pedidos')} style={{cursor:'pointer',display:'flex',alignItems:'center',gap:6,background:'rgba(155,127,212,0.1)',color:'#9B7FD4',padding:'5px 11px',borderRadius:20,fontSize:11,border:'1px solid rgba(155,127,212,0.3)'}}>📦 {pendingOrders.length} pedido{pendingOrders.length>1?'s':''}</div>}
          </div>
        </header>
        <div style={{flex:1,overflowY:'auto',padding:'22px 24px'}}>
          {tab==='dashboard'&&<AdminDash {...p}/>}
          {tab==='agenda'&&<AdminAgenda {...p}/>}
          {tab==='clientes'&&<AdminClientes {...p}/>}
          {tab==='servicios'&&<AdminServicios {...p}/>}
          {tab==='productos'&&<AdminProductos {...p}/>}
          {tab==='inventario'&&<AdminInventario {...p}/>}
          {tab==='proveedores'&&<AdminProveedores {...p}/>}
          {tab==='caja'&&<AdminCaja {...p}/>}
          {tab==='personal'&&<AdminPersonal {...p}/>}
          {tab==='pedidos'&&<AdminPedidos {...p}/>}
          {tab==='recursos'&&<AdminRecursos {...p}/>}
          {tab==='config'&&<AdminConfig {...p}/>}
          {tab==='bloqueos'&&<AdminBloqueos {...p}/>}
          {tab==='informes'&&<AdminInformes {...p}/>}
          {tab==='presencia'&&<AdminPresencia {...p}/>}
          {tab==='tarjetas'&&<AdminTarjetas {...p}/>}
          {tab==='comercial'&&<AdminComercial {...p}/>}
        </div>
      </div>
      {modal&&<AdminModal modal={modal} setModal={setModal} D={D} commit={commit}/>}
      {delState&&<ConfirmModal msg={delState.msg}
        onOk={()=>{delState.fn();setDelState(null);}}
        onCancel={()=>setDelState(null)}
      />}
    </div>
  );
}

const A = ADM;
const inp = {background:A.sf2,color:A.text,border:`1px solid ${A.bd}`,borderRadius:8,padding:'8px 11px',fontFamily:"'Nunito',sans-serif",fontSize:13,outline:'none',width:'100%'};
function ABox({ch,sx={}}){return <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:12,padding:20,...sx}}>{ch}</div>;}
function AKpi({label,value,icon:I,color=A.gold,sub}){return <ABox sx={{flex:1,minWidth:0}} ch={<div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}><div style={{minWidth:0,flex:1}}><div style={{fontSize:10,color:A.muted,marginBottom:8,letterSpacing:1,textTransform:'uppercase'}}>{label}</div><div style={{fontFamily:"'Playfair Display',serif",fontSize:24,color,fontWeight:700}}>{value}</div>{sub&&<div style={{fontSize:11,color:A.muted,marginTop:3}}>{sub}</div>}</div><div style={{background:`${color}18`,padding:9,borderRadius:9,color,flexShrink:0,marginLeft:8}}><I size={17}/></div></div>}/>;}
function ABtn({ch,onClick,v='primary',sz='md',sx={}}){const vs={primary:{background:A.gold,color:'#0A0A0A',border:'none'},secondary:{background:'transparent',color:A.gold,border:`1px solid ${A.gold}44`},danger:{background:`${A.terra}18`,color:A.terra,border:`1px solid ${A.terra}30`},ghost:{background:'transparent',color:A.muted,border:`1px solid ${A.bd}`},success:{background:`${A.teal}20`,color:A.teal,border:`1px solid ${A.teal}44`}};const ss={sm:{padding:'5px 10px',fontSize:11},md:{padding:'8px 16px',fontSize:13}};return <button onClick={onClick} style={{borderRadius:8,fontFamily:"'Nunito',sans-serif",fontWeight:600,display:'flex',alignItems:'center',gap:5,cursor:'pointer',whiteSpace:'nowrap',...vs[v],...ss[sz],...sx}} onMouseOver={e=>e.currentTarget.style.opacity='0.75'} onMouseOut={e=>e.currentTarget.style.opacity='1'}>{ch}</button>;}
function ABadge({status}){const c=SC[status]||A.muted;return <span style={{background:`${c}20`,color:c,border:`1px solid ${c}40`,borderRadius:20,padding:'2px 9px',fontSize:11,fontWeight:600,whiteSpace:'nowrap'}}>{SL[status]||status}</span>;}
function AFld({label,ch}){return <div style={{marginBottom:12}}><label style={{fontSize:11,color:A.muted,display:'block',marginBottom:5,letterSpacing:.5,textTransform:'uppercase'}}>{label}</label>{ch}</div>;}
function AHead({title,action}){return <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:20}}><h2 style={{fontFamily:"'Playfair Display',serif",fontSize:18,color:A.text,fontWeight:600}}>{title}</h2>{action}</div>;}

function AdminCal({appts,sel,onSel}){
  const [view,setView]=useState(()=>{const d=new Date(sel||tod());return new Date(d.getFullYear(),d.getMonth(),1);});
  const yr=view.getFullYear(),mo=view.getMonth();
  const lbl=new Date(yr,mo,1).toLocaleDateString('es-ES',{month:'long',year:'numeric'});
  const first=(new Date(yr,mo,1).getDay()+6)%7,dim=new Date(yr,mo+1,0).getDate(),t=tod();
  const cells=[];for(let i=0;i<first;i++)cells.push(null);
  for(let d=1;d<=dim;d++){const ds=`${yr}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;cells.push({d,ds,a:(appts||[]).filter(a=>a.date===ds&&a.status!=='cancelled')});}
  return(<ABox sx={{padding:14}} ch={<>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
      <button onClick={()=>setView(v=>new Date(v.getFullYear(),v.getMonth()-1,1))} style={{background:'none',border:'none',color:A.muted,cursor:'pointer',padding:4}}><ChevronLeft size={15}/></button>
      <span style={{fontFamily:"'Playfair Display',serif",fontSize:13,color:A.text,textTransform:'capitalize'}}>{lbl}</span>
      <button onClick={()=>setView(v=>new Date(v.getFullYear(),v.getMonth()+1,1))} style={{background:'none',border:'none',color:A.muted,cursor:'pointer',padding:4}}><ChevronRight size={15}/></button>
    </div>
    <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:2}}>
      {['Lu','Ma','Mi','Ju','Vi','Sá','Do'].map(d=><div key={d} style={{textAlign:'center',fontSize:9,color:A.muted,padding:'3px 0',fontWeight:600}}>{d}</div>)}
      {cells.map((cell,i)=>cell===null?<div key={`e${i}`}/>:(
        <div key={cell.ds} onClick={()=>onSel(cell.ds)} style={{padding:'4px 2px',borderRadius:6,cursor:'pointer',textAlign:'center',background:sel===cell.ds?A.gold:cell.ds===t?`${A.gold}18`:'transparent',border:`1px solid ${sel===cell.ds?A.gold:cell.ds===t?`${A.gold}55`:'transparent'}`,minHeight:38}}>
          <div style={{fontSize:11,fontWeight:cell.ds===t?700:400,color:sel===cell.ds?'#0A0A0A':A.text}}>{cell.d}</div>
          {cell.a.length>0&&<div style={{display:'flex',justifyContent:'center',gap:1,marginTop:2}}>{cell.a.slice(0,3).map(a=><div key={a.id} style={{width:4,height:4,borderRadius:'50%',background:sel===cell.ds?'#0A0A0A66':SC[a.status]||A.muted}}/>)}</div>}
        </div>
      ))}
    </div>
  </>}/>);
}

// ── Cobros: reparto del importe entre tarjeta regalo (ya cobrada), señal (ya cobrada) y pago de hoy ──
const depPayMethod = m => ({enlace:'tarjeta',bizum:'bizum',transferencia:'transferencia',efectivo:'efectivo',tarjeta:'tarjeta'}[m]||'bizum');
const methodText=(method,payments)=>payments&&payments.length>1?payments.map(x=>`${(PMETS.find(m=>m.id===x.method)?.label||x.method)} ${(+x.amount).toFixed(2)}€`).join(' + '):method;
const DEP_LABEL = {enlace:'Enlace de pago',bizum:'Bizum',transferencia:'Transferencia'};
// lines: [{desc,amount,category,staffId,noDiscount}] → movimientos de caja. La parte cubierta por tarjeta regalo NO genera ingreso (ya se registró al activar la tarjeta).
// La parte cubierta por la señal se registra con el método con el que se pagó la señal; el resto, con el método elegido hoy.
function buildIncomeTxs({lines,gift=0,deposit=null,method,payments=null,date,id0}){
  let giftLeft=gift||0, depLeft=deposit?.amount||0;
  const out=[];
  // Pago dividido: el resto a cobrar hoy se reparte, en orden, entre los métodos indicados
  const pq=(payments&&payments.length>1)?payments.map(x=>({method:x.method,left:+x.amount||0})):null;
  const takeFromPayments=(amount,desc,l)=>{
    let need=amount;
    for(let i=0;i<pq.length&&need>0.004;i++){
      const last=i===pq.length-1;
      const t=last?need:Math.min(need,pq[i].left);
      if(t<=0.004)continue;
      pq[i].left=r2(pq[i].left-t);need=r2(need-t);
      out.push({desc:`${desc} (${pq[i].method})`,amount:r2(t),method:pq[i].method,category:l.category,staffId:l.staffId});
    }
    if(need>0.004)out.push({desc,amount:r2(need),method:pq[pq.length-1].method,category:l.category,staffId:l.staffId});
  };
  lines.forEach(l=>{
    let rest=l.amount;
    if(!l.noDiscount){
      const g=Math.min(rest,giftLeft);giftLeft-=g;rest-=g;
      const d=Math.min(rest,depLeft);depLeft-=d;rest-=d;
      if(d>0.004)out.push({desc:`${l.desc} (señal)`,amount:r2(d),method:deposit.method,category:l.category,staffId:l.staffId});
    }
    if(rest>0.004){if(pq)takeFromPayments(rest,l.desc,l);else out.push({desc:l.desc,amount:r2(rest),method,category:l.category,staffId:l.staffId});}
  });
  return out.map((t,i)=>({id:id0+i,date,type:'income',category:t.category,description:t.desc,amount:t.amount,method:t.method,...(t.staffId!=null?{staffId:t.staffId}:{})}));
}
// Descuenta de la tarjeta regalo: euros (tarjeta de importe) o servicios canjeados (tarjeta de servicios)
function applyGiftCardUse(giftCards,giftCard,usedAmount,date,desc){
  const units=giftCard?.redeemUnits||[];
  if(!giftCard||(!(usedAmount>0)&&units.length===0))return giftCards||[];
  return (giftCards||[]).map(gc=>{
    if(gc.id!==giftCard.id)return gc;
    if(gc.giftType==='services'){
      const services=(gc.services||[]).map((x,idx)=>{const u=units.find(y=>y.idx===idx);return u?{...x,used:Math.min(x.qty||0,(x.used||0)+u.count)}:x;});
      const left=(services).reduce((n,x)=>n+Math.max(0,(x.qty||0)-(x.used||0)),0);
      const val=units.reduce((n,u)=>n+(parseFloat(gc.services[u.idx]?.price)||0)*u.count,0);
      return {...gc,services,balance:left<=0?0:Math.max(0,r2((gc.balance||0)-val)),status:left<=0?'used':'active',
        usages:[...(gc.usages||[]),...units.map(u=>({date,amount:r2((parseFloat(gc.services[u.idx]?.price)||0)*u.count),description:`${u.count}× ${gc.services[u.idx]?.name} — ${desc}`}))]};
    }
    const nb=Math.max(0,r2((gc.balance||0)-usedAmount));
    return {...gc,balance:nb,status:nb<=0?'used':'active',usages:[...(gc.usages||[]),{date,amount:usedAmount,description:desc}]};
  });
}

function CierreModal({appt,D,onClose,onDone,multiCount=1,multiTotal=0}){
  const [method,setMethod]=useState('tarjeta');
  const [split,setSplit]=useState(false);      // dividir el cobro en varios métodos
  const [splitAmts,setSplitAmts]=useState({}); // {metodo: '12.50'}
  const [soldProds,setSoldProds]=useState([]);  // productos vendidos
  const [extraSvcs,setExtraSvcs]=useState([]);  // servicios adicionales
  const [tip,setTip]=useState('');
  const [notes,setNotes]=useState(appt.notes||'');
  const [useGiftCard,setUseGiftCard]=useState(false);
  const [giftCode,setGiftCode]=useState('');
  const [giftCard,setGiftCard]=useState(null);
  const [giftCardMsg,setGiftCardMsg]=useState('');
  const [giftAmt,setGiftAmt]=useState(''); // importe a descontar de la tarjeta
  const [svcRedeem,setSvcRedeem]=useState({}); // tarjeta de servicios: {posición: unidades a canjear hoy}
  const isMulti=multiCount>1;
  const isAirbnb=appt.source==='airbnb';
  const [editablePrice,setEditablePrice]=useState(isMulti?multiTotal:appt.price);
  const basePrice=isMulti?multiTotal:editablePrice;

  // Productos
  const addP=p=>setSoldProds(s=>{const e=s.find(i=>i.id===p.id);return e?s.map(i=>i.id===p.id?{...i,qty:i.qty+1}:i):[...s,{...p,qty:1}];});
  const adjP=(id,d)=>setSoldProds(s=>s.map(i=>i.id===id?{...i,qty:Math.max(0,i.qty+d)}:i).filter(i=>i.qty>0));

  // Servicios adicionales
  const addSvc=sv=>setExtraSvcs(s=>{const e=s.find(i=>i.id===sv.id);return e?s.map(i=>i.id===sv.id?{...i,qty:i.qty+1}:i):[...s,{...sv,qty:1}];});
  const adjSvc=(id,d)=>setExtraSvcs(s=>s.map(i=>i.id===id?{...i,qty:Math.max(0,i.qty+d)}:i).filter(i=>i.qty>0));

  const tipAmt=parseFloat(tip)||0;
  const apptList=isMulti?(appt._multiAppts||[appt]):[appt];
  const findGiftCard=()=>{
    const found=(D.giftCards||[]).find(c=>c.code.toUpperCase()===giftCode.toUpperCase().trim());
    if(!found){setGiftCardMsg('❌ Código no encontrado');setGiftCard(null);return;}
    if(found.status==='pending'){setGiftCardMsg('⚠️ Tarjeta pendiente de pago. Actívala primero en Tarjetas Regalo.');setGiftCard(null);return;}
    if(found.status==='expired'){setGiftCardMsg('⚠️ Tarjeta caducada');setGiftCard(null);return;}
    if(found.status!=='active'){setGiftCardMsg('⚠️ Tarjeta no activa o sin saldo');setGiftCard(null);return;}
    if(found.giftType==='services'){
      if(svcLeft(found)<=0){setGiftCardMsg('⚠️ Sin servicios pendientes');setGiftCard(null);return;}
      // Preselecciona 1 unidad de los servicios que coinciden con la cita
      const ids=apptList.flatMap(a=>(a.services&&a.services.length?a.services.map(x=>+x.id):[+a.serviceId]));
      const pre={};
      (found.services||[]).forEach((x,idx)=>{if(Math.max(0,(x.qty||0)-(x.used||0))>0&&ids.includes(+x.id)){pre[idx]=1;ids.splice(ids.indexOf(+x.id),1);}});
      setSvcRedeem(pre);setGiftCard(found);setGiftCardMsg('');return;
    }
    if(found.balance<=0){setGiftCardMsg('⚠️ Sin saldo disponible');setGiftCard(null);return;}
    setGiftCard(found);setGiftCardMsg('');
    setGiftAmt(Math.min(found.balance, basePrice+prodTotal+svcTotal).toFixed(2));
  };
  const prodTotal=soldProds.reduce((s,i)=>s+i.price*i.qty,0);
  const svcTotal=extraSvcs.reduce((s,i)=>s+i.price*i.qty,0);
  const total=basePrice+prodTotal+svcTotal+tipAmt;

  // Tarjeta regalo: la parte cubierta por la tarjeta ya está cobrada (se registró al activarla) → no se vuelve a cobrar
  const giftIsSvc=!!giftCard&&giftCard.giftType==='services';
  const svcRedeemList=giftIsSvc?(giftCard.services||[]).map((x,idx)=>({idx,name:x.name,price:parseFloat(x.price)||0,count:Math.min(svcRedeem[idx]||0,Math.max(0,(x.qty||0)-(x.used||0)))})).filter(x=>x.count>0):[];
  const svcRedeemValue=svcRedeemList.reduce((n,x)=>n+x.price*x.count,0);
  const maxGift=Math.max(0,total-tipAmt);
  const giftAmtNum=!useGiftCard||!giftCard?0:(giftIsSvc?Math.min(svcRedeemValue,maxGift):Math.min(parseFloat(giftAmt)||0,giftCard.balance||0,maxGift));
  // Señal ya cobrada (citas de domingo)
  const depList=apptList.filter(a=>a.deposito&&(parseFloat(a.deposito_monto)||0)>0);
  const depTotal=depList.reduce((n,a)=>n+(parseFloat(a.deposito_monto)||0),0);
  const depMethod=depPayMethod(depList[0]?.depositMethod);
  const depApplied=Math.max(0,Math.min(depTotal,r2(maxGift-giftAmtNum)));
  const toCharge=Math.max(0,r2(total-giftAmtNum-depApplied));

  // Al pasar a cobrar, sold = productos + servicios extra (para las transacciones)
  const payList=split?PMETS.map(m=>({method:m.id,label:m.label,amount:r2(parseFloat(splitAmts[m.id])||0)})).filter(x=>x.amount>0):[];
  const paidSum=r2(payList.reduce((n,x)=>n+x.amount,0));
  const splitLeft=r2(toCharge-paidSum);
  const splitOk=!split||toCharge<=0.004||(payList.length>0&&Math.abs(splitLeft)<0.01);
  const submit=()=>{
    if(!splitOk){alert(splitLeft>0?`Faltan ${fmt(splitLeft)} por repartir entre los métodos de pago.`:`Te pasas ${fmt(-splitLeft)}: los métodos suman más que el importe a cobrar.`);return;}
    const useSplit=split&&toCharge>0.004&&payList.length>1;
    const single=split&&toCharge>0.004&&payList.length===1?payList[0].method:method;
    onDone({method:useSplit?'mixto':single,payments:useSplit?payList.map(({method,amount})=>({method,amount})):null,sold:soldProds,extraSvcs,tip:tipAmt,notes,total,
    giftCard:useGiftCard&&giftCard?{...giftCard,usedAmount:giftAmtNum,redeemUnits:svcRedeemList.map(({idx,count})=>({idx,count}))}:null,
    deposit:depApplied>0?{amount:depApplied,method:depMethod}:null});
  };

  const rowStyle={display:'flex',alignItems:'center',gap:8,padding:'7px 0',borderBottom:`1px solid ${A.bd}`};
  const qtyBtn=(onClick,label,gold)=>(<button onClick={onClick} style={{width:24,height:24,border:`1px solid ${gold?A.gold+'44':A.bd}`,background:gold?`${A.gold}10`:A.sf2,color:gold?A.gold:A.text,borderRadius:5,cursor:'pointer',fontSize:14,lineHeight:1,display:'flex',alignItems:'center',justifyContent:'center'}}>{label}</button>);

  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.82)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)'}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:20,padding:26,width:520,maxHeight:'92vh',overflowY:'auto'}}>

        {/* Cabecera */}
        <div style={{display:'flex',justifyContent:'space-between',marginBottom:18}}>
          <div>
            <div style={{fontFamily:"'Playfair Display',serif",fontSize:19}}>{isMulti?`Cobrar ${multiCount} citas juntas`:'Cerrar Cita'}</div>
            <div style={{fontSize:12,color:A.muted,marginTop:2}}>{appt.clientName} · {appt.time}</div>
          </div>
          <button onClick={onClose} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={18}/></button>
        </div>

        {/* Servicio(s) */}
        {isMulti?(
          <div style={{background:A.sf2,borderRadius:10,padding:'10px 14px',marginBottom:16,borderLeft:`3px solid ${A.gold}`}}>
            <div style={{fontSize:11,color:A.gold,fontWeight:600,letterSpacing:.5,textTransform:'uppercase',marginBottom:8}}>{multiCount} servicios incluidos</div>
            {(appt._multiAppts||[appt]).map((a,i)=>(
              <div key={a.id||i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',paddingBottom:i<(appt._multiAppts||[appt]).length-1?6:0,marginBottom:i<(appt._multiAppts||[appt]).length-1?6:0,borderBottom:i<(appt._multiAppts||[appt]).length-1?`1px dashed ${A.bd}`:'none'}}>
                <div><div style={{fontSize:13,fontWeight:600,color:A.text}}>{a.serviceName}</div><div style={{fontSize:11,color:A.muted}}>{a.time} · {a.staffName}</div></div>
                <span style={{fontSize:13,fontWeight:700,color:A.gold}}>{fmt(a.price)}</span>
              </div>
            ))}
            <div style={{display:'flex',justifyContent:'space-between',borderTop:`1px solid ${A.gold}30`,paddingTop:8,marginTop:6}}>
              <span style={{fontSize:12,color:A.muted}}>Subtotal servicios</span>
              <span style={{fontSize:15,fontWeight:700,color:A.gold}}>{fmt(basePrice)}</span>
            </div>
          </div>
        ):(
          <div style={{background:A.sf2,borderRadius:10,padding:'10px 14px',marginBottom:16,borderLeft:`3px solid ${A.gold}`}}>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
              <div>
                <div style={{fontSize:13,fontWeight:600,color:A.text}}>{appt.serviceName}</div>
                <div style={{fontSize:11,color:A.muted,marginTop:2}}>Servicio · {appt.staffName}</div>
              </div>
              <span style={{fontSize:15,fontWeight:700,color:A.gold}}>{fmt(appt.price)}</span>
            </div>
          </div>
        )}

        {/* Precio editable para Airbnb */}
        {isAirbnb&&!isMulti&&(
          <div style={{background:`rgba(255,90,31,0.08)`,border:`1px solid rgba(255,90,31,0.3)`,borderRadius:10,padding:'12px 14px',marginBottom:16}}>
            <div style={{fontSize:11,color:'#FF5A1F',fontWeight:700,letterSpacing:.5,textTransform:'uppercase',marginBottom:8}}>🏠 Reserva Airbnb — Confirma el precio</div>
            <div style={{display:'flex',gap:10,alignItems:'center'}}>
              <div style={{flex:1}}>
                <label style={{fontSize:11,color:A.muted,display:'block',marginBottom:4}}>IMPORTE A COBRAR (€)</label>
                <input type="number" value={editablePrice} onChange={e=>setEditablePrice(parseFloat(e.target.value)||0)} min="0" step="0.01" style={{...inp,fontSize:16,fontWeight:700,textAlign:'right'}}/>
              </div>
              <div style={{textAlign:'center'}}>
                {[60,80,100,120,140,160].map(v=><button key={v} onClick={()=>setEditablePrice(v)} style={{display:'block',width:56,padding:'4px 0',marginBottom:4,border:`1px solid ${editablePrice===v?A.gold:A.bd}`,borderRadius:6,background:editablePrice===v?`${A.gold}20`:'transparent',color:editablePrice===v?A.gold:A.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{v}€</button>)}
              </div>
            </div>
          </div>
        )}

        {/* Tarjeta regalo */}
        <AFld label="¿La clienta tiene tarjeta regalo?" ch={
          <div>
            <div style={{display:'flex',gap:8,marginBottom:useGiftCard?12:0}}>
              <button onClick={()=>{setUseGiftCard(false);setGiftCard(null);setGiftCode('');setGiftCardMsg('');}} style={{flex:1,padding:'9px',borderRadius:9,border:`1px solid ${!useGiftCard?A.gold:A.bd}`,background:!useGiftCard?`${A.gold}15`:'transparent',color:!useGiftCard?A.gold:A.muted,cursor:'pointer',fontSize:12,fontWeight:600,fontFamily:'inherit'}}>No</button>
              <button onClick={()=>setUseGiftCard(true)} style={{flex:1,padding:'9px',borderRadius:9,border:`1px solid ${useGiftCard?A.gold:A.bd}`,background:useGiftCard?`${A.gold}15`:'transparent',color:useGiftCard?A.gold:A.muted,cursor:'pointer',fontSize:12,fontWeight:600,fontFamily:'inherit'}}>🎁 Sí, tiene tarjeta regalo</button>
            </div>
            {useGiftCard&&<div>
              <div style={{display:'flex',gap:8,marginBottom:8}}>
                <input value={giftCode} onChange={e=>{setGiftCode(e.target.value.toUpperCase());setGiftCardMsg('');setGiftCard(null);}} onKeyDown={e=>e.key==='Enter'&&findGiftCard()} placeholder="SC-XXXX-XXXX" style={{...inp,flex:1,fontFamily:'monospace',letterSpacing:2,fontSize:13}}/>
                <ABtn ch="Validar" onClick={findGiftCard} sz="sm"/>
              </div>
              {giftCardMsg&&<div style={{fontSize:12,padding:'6px 10px',borderRadius:8,background:giftCardMsg.startsWith('❌')||giftCardMsg.startsWith('⚠️')?`${A.terra}15`:`${A.teal}15`,color:giftCardMsg.startsWith('❌')||giftCardMsg.startsWith('⚠️')?A.terra:A.teal,marginBottom:8}}>{giftCardMsg}</div>}
              {giftCard&&<div style={{background:A.sf2,borderRadius:10,padding:12,marginBottom:8}}>
                <div style={{display:'flex',justifyContent:'space-between',marginBottom:8}}>
                  <div><div style={{fontFamily:'monospace',color:A.gold,fontWeight:700,fontSize:12}}>{giftCard.code}</div><div style={{fontSize:11,color:A.muted,marginTop:2}}>{giftCard.recipientName||giftCard.buyerName} · {giftIsSvc?<>Servicios pendientes: <strong style={{color:A.gold}}>{svcLeft(giftCard)}</strong></>:<>Saldo: <strong style={{color:A.gold}}>{fmt(giftCard.balance)}</strong></>}</div></div>
                </div>
                <div style={{fontSize:11,color:A.teal,background:`${A.teal}12`,borderRadius:7,padding:'6px 9px',marginBottom:8}}>✓ Esta tarjeta ya está cobrada: aquí solo se valida, no se vuelve a cobrar.</div>
                {giftIsSvc?(
                  <div>
                    <div style={{fontSize:10,color:A.muted,marginBottom:6,letterSpacing:.5,textTransform:'uppercase'}}>Servicios a canjear hoy</div>
                    {(giftCard.services||[]).map((x,idx)=>{const left=Math.max(0,(x.qty||0)-(x.used||0));const n=svcRedeem[idx]||0;return(
                      <div key={idx} style={{display:'flex',alignItems:'center',gap:8,padding:'6px 0',borderTop:idx?`1px solid ${A.bd}`:'none',opacity:left>0?1:.4}}>
                        <div style={{flex:1,minWidth:0}}><div style={{fontSize:13,color:A.text}}>{x.name}</div><div style={{fontSize:10,color:A.muted}}>{left} pendiente{left!==1?'s':''} de {x.qty}</div></div>
                        {qtyBtn(()=>setSvcRedeem(p=>({...p,[idx]:Math.max(0,(p[idx]||0)-1)})),'−',false)}
                        <span style={{fontSize:13,minWidth:18,textAlign:'center',fontWeight:700}}>{n}</span>
                        {qtyBtn(()=>setSvcRedeem(p=>({...p,[idx]:Math.min(left,(p[idx]||0)+1)})),'+',true)}
                      </div>);})}
                    {svcRedeemList.length===0&&<div style={{fontSize:11,color:A.gold,marginTop:6}}>Elige qué servicio(s) de la tarjeta usa hoy.</div>}
                  </div>
                ):(
                  <div style={{display:'flex',gap:8,alignItems:'flex-end'}}>
                    <div style={{flex:1}}><label style={{fontSize:10,color:A.muted,display:'block',marginBottom:4,letterSpacing:.5,textTransform:'uppercase'}}>Importe a descontar (€)</label><input type="number" value={giftAmt} onChange={e=>setGiftAmt(e.target.value)} max={giftCard.balance} style={{...inp,fontSize:14}}/></div>
                  </div>
                )}
                {giftAmtNum>0&&!giftIsSvc&&<div style={{marginTop:8,fontSize:12,color:A.muted}}>Saldo restante tras canjeo: <strong style={{color:giftAmtNum>=giftCard.balance?A.terra:A.teal}}>{fmt(giftCard.balance-giftAmtNum)}</strong></div>}
                {giftIsSvc&&svcRedeemList.length>0&&<div style={{marginTop:8,fontSize:12,color:A.muted}}>Servicios pendientes tras canjeo: <strong style={{color:A.teal}}>{svcLeft(giftCard)-svcRedeemList.reduce((n,x)=>n+x.count,0)}</strong></div>}
              </div>}
            </div>}
          </div>
        }/>

        {/* Método de pago */}
        <AFld label={(useGiftCard&&giftCard&&giftAmtNum>0)||depApplied>0?"Método de pago del resto":"Método de pago"} ch={
          <div>
          {!split&&<div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
            {PMETS.map(({id,label,I})=>(
              <button key={id} onClick={()=>setMethod(id)} style={{flex:1,minWidth:78,padding:'9px 6px',borderRadius:9,border:`1px solid ${method===id?A.gold:A.bd}`,background:method===id?`${A.gold}15`:'transparent',color:method===id?A.gold:A.muted,cursor:'pointer',fontSize:11,fontWeight:600,display:'flex',alignItems:'center',justifyContent:'center',gap:4,fontFamily:"'Nunito',sans-serif"}}>
                <I size={13}/>{label}
              </button>
            ))}
          </div>}
          {split&&<div style={{background:A.sf2,borderRadius:10,padding:'10px 12px',border:`1px solid ${A.gold}33`}}>
            <div style={{fontSize:11,color:A.muted,marginBottom:8}}>Escribe cuánto paga con cada método. Pulsa «resto» para completar lo que falta.</div>
            {PMETS.map(({id,label,I})=>(
              <div key={id} style={{display:'flex',alignItems:'center',gap:8,marginBottom:6}}>
                <div style={{width:98,display:'flex',alignItems:'center',gap:6,fontSize:12,color:A.text}}><I size={13} style={{color:A.gold}}/>{label}</div>
                <input type="number" min="0" step="0.01" placeholder="0.00" data-testid={`split-${id}`} value={splitAmts[id]??''} onChange={e=>setSplitAmts(p=>({...p,[id]:e.target.value}))} style={{...inp,flex:1,padding:'7px 10px'}}/>
                <button type="button" onClick={()=>setSplitAmts(p=>{const others=r2(PMETS.filter(m=>m.id!==id).reduce((n,m)=>n+(parseFloat(p[m.id])||0),0));return {...p,[id]:Math.max(0,r2(toCharge-others)).toFixed(2)};})} style={{background:'none',border:`1px solid ${A.bd}`,color:A.gold,borderRadius:7,padding:'6px 9px',fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>resto</button>
              </div>
            ))}
            <div style={{display:'flex',justifyContent:'space-between',fontSize:12,marginTop:8,paddingTop:8,borderTop:`1px solid ${A.bd}`}}>
              <span style={{color:A.muted}}>Repartido {fmt(paidSum)} de {fmt(toCharge)}</span>
              <span style={{fontWeight:700,color:Math.abs(splitLeft)<0.01?A.teal:A.terra}}>{Math.abs(splitLeft)<0.01?'✓ Cuadra':splitLeft>0?`Faltan ${fmt(splitLeft)}`:`Te pasas ${fmt(-splitLeft)}`}</span>
            </div>
          </div>}
          <button type="button" onClick={()=>{setSplit(v=>!v);setSplitAmts({});}} style={{marginTop:8,background:'none',border:'none',color:A.gold,fontSize:12,cursor:'pointer',fontFamily:'inherit',padding:0,textDecoration:'underline'}}>{split?'← Pagar con un solo método':'➗ Dividir el pago en varios métodos'}</button>
          </div>
        }/>

        {/* Servicios adicionales */}
        <AFld label="✨ Servicios adicionales (opcional)" ch={<>
          <select style={inp} onChange={e=>{const sv=(D.services||[]).find(s=>s.id===+e.target.value);if(sv)addSvc(sv);e.target.value='';}}>
            <option value="">Añadir servicio...</option>
            {(D.services||[]).filter(s=>s.active&&s.id!==appt.serviceId).map(s=>(
              <option key={s.id} value={s.id}>{s.name} — {fmt(s.price)}</option>
            ))}
          </select>
          {extraSvcs.map(item=>(
            <div key={item.id} style={rowStyle}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:13,fontWeight:600,color:A.text}}>{item.name}</div>
                <div style={{fontSize:11,color:A.gold}}>{fmt(item.price)} / ud</div>
              </div>
              {qtyBtn(()=>adjSvc(item.id,-1),'−',false)}
              <span style={{fontSize:13,minWidth:20,textAlign:'center',fontWeight:700}}>{item.qty}</span>
              {qtyBtn(()=>adjSvc(item.id,+1),'+',true)}
              <span style={{color:A.gold,fontSize:13,fontWeight:700,minWidth:56,textAlign:'right'}}>{fmt(item.price*item.qty)}</span>
              <button onClick={()=>setExtraSvcs(s=>s.filter(i=>i.id!==item.id))} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={12}/></button>
            </div>
          ))}
        </>}/>

        {/* Productos */}
        <AFld label="📦 Productos vendidos (opcional)" ch={<>
          <select style={inp} onChange={e=>{const p=(D.products||[]).find(p=>p.id===+e.target.value);if(p)addP(p);e.target.value='';}}>
            <option value="">Añadir producto...</option>
            {(D.products||[]).filter(p=>p.stock>0).map(p=>(
              <option key={p.id} value={p.id}>{p.name} — {fmt(p.price)} (stock: {p.stock})</option>
            ))}
          </select>
          {soldProds.map(item=>(
            <div key={item.id} style={rowStyle}>
              <span style={{flex:1,fontSize:13}}>{item.name}</span>
              {qtyBtn(()=>adjP(item.id,-1),'−',false)}
              <span style={{fontSize:13,minWidth:20,textAlign:'center',fontWeight:700}}>{item.qty}</span>
              {qtyBtn(()=>adjP(item.id,+1),'+',true)}
              <span style={{color:A.gold,fontSize:13,fontWeight:700,minWidth:56,textAlign:'right'}}>{fmt(item.price*item.qty)}</span>
              <button onClick={()=>setSoldProds(s=>s.filter(i=>i.id!==item.id))} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={12}/></button>
            </div>
          ))}
        </>}/>

        {/* Propina y notas */}
        <div style={{display:'flex',gap:10}}>
          <AFld label="Propina" ch={<input style={inp} type="number" value={tip} onChange={e=>setTip(e.target.value)} placeholder="0.00" min="0"/>}/>
        </div>
        <AFld label="Notas del servicio" ch={<textarea style={{...inp,resize:'none'}} value={notes} onChange={e=>setNotes(e.target.value)} rows={2} placeholder="Observaciones, tratamiento aplicado..."/>}/>

        {/* Desglose total */}
        <div style={{background:`${A.gold}10`,border:`1px solid ${A.gold}25`,borderRadius:10,padding:'12px 14px',marginBottom:14}}>
          <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.muted,marginBottom:3}}>
            <span>{isMulti?`${multiCount} servicios`:appt.serviceName}</span><span>{fmt(basePrice)}</span>
          </div>
          {extraSvcs.map(i=>(
            <div key={i.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.muted,marginBottom:3}}>
              <span>✨ {i.name}{i.qty>1?` x${i.qty}`:''}</span><span>{fmt(i.price*i.qty)}</span>
            </div>
          ))}
          {soldProds.map(i=>(
            <div key={i.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.muted,marginBottom:3}}>
              <span>📦 {i.name} x{i.qty}</span><span>{fmt(i.price*i.qty)}</span>
            </div>
          ))}
          {tipAmt>0&&(
            <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.muted,marginBottom:3}}>
              <span>Propina</span><span>{fmt(tipAmt)}</span>
            </div>
          )}
          {useGiftCard&&giftCard&&giftAmtNum>0&&(
            <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.teal,marginBottom:3}}>
              <span>🎁 Tarjeta regalo ya cobrada ({giftCard.code})</span><span>-{fmt(giftAmtNum)}</span>
            </div>
          )}
          {depApplied>0&&(
            <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:A.teal,marginBottom:3}}>
              <span>☀️ Señal ya cobrada ({DEP_LABEL[depList[0]?.depositMethod]||'señal'})</span><span>-{fmt(depApplied)}</span>
            </div>
          )}
          <div style={{display:'flex',justifyContent:'space-between',fontSize:18,fontWeight:700,color:A.gold,borderTop:`1px solid ${A.gold}30`,paddingTop:8,marginTop:6}}>
            <span>Total</span>
            <span style={{fontFamily:"'Playfair Display',serif",fontSize:22}}>{fmt(total)}</span>
          </div>
          {(giftAmtNum>0||depApplied>0)&&toCharge>0&&(
            <div style={{fontSize:13,color:A.muted,textAlign:'right',marginTop:4}}>A cobrar ahora: <strong style={{color:A.gold}}>{fmt(toCharge)}</strong></div>
          )}
          {(giftAmtNum>0||depApplied>0)&&toCharge<=0&&(
            <div style={{fontSize:13,color:A.teal,textAlign:'right',marginTop:4,fontWeight:600}}>✓ Ya cobrado: no hay nada más que cobrar</div>
          )}
        </div>

        <ABtn ch={<><Check size={14}/>{(giftAmtNum>0||depApplied>0)?(toCharge>0?`Cerrar cita y cobrar ${fmt(toCharge)}`:'Cerrar cita (ya cobrada)'):`Cobrar ${fmt(total)}`}</>} onClick={submit} sx={{width:'100%',justifyContent:'center',padding:'12px'}}/>
      </div>
    </div>
  );
}

function AdminDash({D}){
  const t=tod(),mo=t.slice(0,7);
  const todayA=(D.appointments||[]).filter(a=>a.date===t);
  const inc=(D.transactions||[]).filter(x=>x.type==='income'&&x.date.startsWith(mo)).reduce((s,x)=>s+x.amount,0);
  const exp=(D.transactions||[]).filter(x=>x.type==='expense'&&x.date.startsWith(mo)).reduce((s,x)=>s+x.amount,0);
  const todayInc=(D.transactions||[]).filter(x=>x.date===t&&x.type==='income').reduce((s,x)=>s+x.amount,0);
  const low=(D.inventory||[]).filter(i=>i.quantity<=i.minQuantity);
  const pending=(D.orders||[]).filter(o=>o.status==='pending');
  return(<div style={{display:'flex',flexDirection:'column',gap:18}}>
    {(()=>{
      const compMes=(D.appointments||[]).filter(a=>a.date.startsWith(mo)&&a.status==='completed');
      const ticketMedio=compMes.length>0?compMes.reduce((s,a)=>s+a.price,0)/compMes.length:0;
      const ticketHoy=todayA.filter(a=>a.status==='completed');
      const ticketHoyVal=ticketHoy.length>0?ticketHoy.reduce((s,a)=>s+a.price,0)/ticketHoy.length:0;
      return(
        <div style={{display:'flex',gap:14,flexWrap:'wrap'}}>
          <AKpi label="Ingresos hoy" value={fmt(todayInc)} icon={TrendingUp} color={A.gold} sub={`${todayA.length} citas`}/>
          <AKpi label="Citas hoy" value={todayA.length} icon={Calendar} color={A.teal} sub={`${todayA.filter(a=>a.status==='confirmed').length} confirmadas`}/>
          <AKpi label="Ticket medio mes" value={fmt(ticketMedio)} icon={Star} color={A.gold} sub={`${compMes.length} citas completadas`}/>
          <AKpi label="Pedidos web" value={pending.length} icon={Package} color="#9B7FD4" sub="pendientes"/>
          <AKpi label="Balance mes" value={fmt(inc-exp)} icon={DollarSign} color={inc>=exp?A.teal:A.terra} sub={`${fmt(inc)} ingresado`}/>
        </div>
      );
    })()}
    {/* Widget objetivo comercial */}
    {(()=>{
      const com=D.comercial||{};const obj=com.objetivos||{};const mes=tod().slice(0,7);
      const ing=(D.transactions||[]).filter(t=>t.type==='income'&&t.date.startsWith(mes)).reduce((s,t)=>s+t.amount,0);
      const meta=obj.objetivo_mensual||4609;const pct=Math.min(100,(ing/meta)*100);
      const col=semaforo(ing,meta);const fase=com.fase_actual||'A';
      return(<ABox sx={{marginBottom:16,borderLeft:`3px solid ${col}`}} ch={<>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
          <div><div style={{fontFamily:"'Playfair Display',serif",fontSize:14}}>Objetivo mensual · Fase {fase}</div><div style={{fontSize:11,color:A.muted,marginTop:2}}>Palanca activa: {com.palanca_activa||'visitas'} · Consecutivos: {com.meses_cumplidos_seguidos||0}/{obj.meses_consecutivos||2}</div></div>
          <div style={{textAlign:'right'}}><div style={{fontSize:16,fontWeight:700,color:col}}>{fmt(ing)}</div><div style={{fontSize:11,color:A.muted}}>{fmt(meta)}</div></div>
        </div>
        <div style={{height:8,background:A.sf2,borderRadius:4,overflow:'hidden'}}><div style={{height:'100%',width:`${pct}%`,background:col,borderRadius:4,transition:'width .4s'}}/></div>
        <div style={{fontSize:11,color:col,marginTop:4,textAlign:'right'}}>{pct.toFixed(0)}% del objetivo</div>
      </>}/> );
    })()}
    <div style={{display:'grid',gridTemplateColumns:'1.4fr 1fr',gap:14}}>
      <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>Agenda de Hoy</div>{todayA.length===0?<div style={{color:A.muted,fontSize:13,textAlign:'center',padding:'30px 0'}}>Sin citas para hoy</div>:todayA.sort((a,b)=>a.time.localeCompare(b.time)).map(a=><div key={a.id} style={{display:'flex',alignItems:'center',gap:10,padding:10,background:A.sf2,borderRadius:9,marginBottom:8}}><div style={{background:`${A.gold}20`,color:A.gold,padding:'5px 9px',borderRadius:7,fontSize:12,fontWeight:700,flexShrink:0}}>{a.time}</div><div style={{flex:1,minWidth:0}}><div style={{fontSize:13,fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{a.clientName}</div><div style={{fontSize:11,color:A.muted}}>{a.serviceName}{a.source==='web'&&<span style={{color:'#9B7FD4',marginLeft:5}}>🌐web</span>}</div></div><ABadge status={a.status}/><div style={{color:A.gold,fontSize:13,fontWeight:700,flexShrink:0}}>{fmt(a.price)}</div></div>)}</>}/>
      <div style={{display:'flex',flexDirection:'column',gap:14}}>
        {low.length>0&&<ABox sx={{border:`1px solid ${A.terra}33`}} ch={<><div style={{color:A.terra,fontSize:13,fontWeight:600,marginBottom:8,display:'flex',alignItems:'center',gap:6}}><AlertTriangle size={13}/>Stock bajo ({low.length})</div>{low.map(i=><div key={i.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,padding:'3px 0',borderBottom:`1px solid ${A.bd}`}}><span>{i.name}</span><span style={{color:A.terra,fontWeight:700}}>{i.quantity} {i.unit}</span></div>)}</>}/>}
        {pending.length>0&&<ABox sx={{border:'1px solid rgba(155,127,212,0.2)'}} ch={<><div style={{fontSize:13,fontWeight:600,color:'#9B7FD4',marginBottom:8}}>📦 Pedidos ({pending.length})</div>{pending.slice(0,3).map(o=><div key={o.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,padding:'3px 0',borderBottom:`1px solid ${A.bd}`}}><span>{o.clientName}</span><span style={{color:A.gold,fontWeight:700}}>{fmt(o.total)}</span></div>)}</>}/>}
        <ABox sx={{flex:1}} ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:14,marginBottom:10}}>Últimos movimientos</div>{(D.transactions||[]).slice(-5).reverse().map(tx=><div key={tx.id} style={{display:'flex',justifyContent:'space-between',padding:'6px 0',borderBottom:`1px solid ${A.bd}`}}><div style={{minWidth:0,flex:1}}><div style={{fontSize:12,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{tx.description}</div><div style={{fontSize:10,color:A.muted}}>{tx.date}</div></div><span style={{fontSize:12,fontWeight:700,color:tx.type==='income'?A.teal:A.terra,flexShrink:0,marginLeft:8}}>{tx.type==='income'?'+':'-'}{fmt(tx.amount)}</span></div>)}</>}/>
      </div>
    </div>
  </div>);
}


function MultiCobroModal({appt,allAppts,onCobrarSingle,onCobrarMulti,onClose}){
  const G=ADM.gold;
  const cobrables=(allAppts||[]).filter(a=>a.clientId===appt.clientId&&a.date===appt.date&&(a.status==='confirmed'||a.status==='pending')&&a.id!==appt.id);
  const [selected,setSelected]=useState(cobrables.map(a=>a.id));
  if(cobrables.length===0){onCobrarSingle();return null;}
  const toggle=id=>setSelected(s=>s.includes(id)?s.filter(x=>x!==id):[...s,id]);
  const selectedAppts=[appt,...cobrables.filter(a=>selected.includes(a.id))];
  const total=selectedAppts.reduce((s,a)=>s+a.price,0);
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.82)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)',padding:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:ADM.sf,border:`1px solid ${ADM.bd}`,borderRadius:20,padding:26,width:480,maxHeight:'88vh',overflowY:'auto'}}>
        <div style={{display:'flex',justifyContent:'space-between',marginBottom:18}}>
          <div><div style={{fontFamily:"'Playfair Display',serif",fontSize:19,color:ADM.text}}>Cobro de citas</div><div style={{fontSize:12,color:ADM.muted,marginTop:2}}>{appt.clientName} tiene varias citas hoy</div></div>
          <button onClick={onClose} style={{background:'none',border:'none',color:ADM.muted,cursor:'pointer'}}><X size={18}/></button>
        </div>
        <div style={{background:`${G}10`,border:`1px solid ${G}30`,borderRadius:12,padding:'12px 14px',marginBottom:12}}>
          <div style={{fontSize:10,color:G,letterSpacing:1,textTransform:'uppercase',marginBottom:6,fontWeight:600}}>Cita principal</div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}><div><div style={{fontWeight:600,fontSize:14,color:ADM.text}}>{appt.serviceName}</div><div style={{fontSize:12,color:ADM.muted,marginTop:2}}>{appt.time} · {appt.staffName}</div></div><span style={{fontFamily:"'Playfair Display',serif",fontSize:16,color:G,fontWeight:700}}>{fmt(appt.price)}</span></div>
        </div>
        <div style={{fontSize:12,color:ADM.muted,marginBottom:8,fontWeight:600}}>Otras citas de hoy para cobrar juntas:</div>
        {cobrables.map(a=>{const sel=selected.includes(a.id);return(
          <div key={a.id} onClick={()=>toggle(a.id)} style={{display:'flex',alignItems:'center',gap:12,padding:'12px 14px',border:`2px solid ${sel?G:ADM.bd}`,borderRadius:12,background:sel?`${G}10`:ADM.sf2,cursor:'pointer',marginBottom:8}}>
            <div style={{width:22,height:22,borderRadius:'50%',border:`2px solid ${sel?G:ADM.bd}`,background:sel?G:'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>{sel&&<Check size={12} style={{color:'#fff'}}/>}</div>
            <div style={{flex:1}}><div style={{fontWeight:600,fontSize:13,color:sel?G:ADM.text}}>{a.serviceName}</div><div style={{fontSize:11,color:ADM.muted}}>{a.time} · {a.staffName}</div></div>
            <span style={{fontFamily:"'Playfair Display',serif",fontSize:15,color:sel?G:ADM.muted,fontWeight:700}}>{fmt(a.price)}</span>
          </div>
        );})}
        <div style={{background:`${G}10`,border:`1px solid ${G}25`,borderRadius:12,padding:'12px 16px',margin:'14px 0',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <span style={{fontSize:13,color:ADM.muted}}>{selectedAppts.length} servicio{selectedAppts.length!==1?'s':''}</span>
          <span style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:G,fontWeight:700}}>{fmt(total)}</span>
        </div>
        <div style={{display:'flex',gap:10}}>
          <ABtn ch="Solo esta cita" onClick={onCobrarSingle} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
          <ABtn ch={<><Check size={14}/>Cobrar {selectedAppts.length} citas — {fmt(total)}</>} onClick={()=>onCobrarMulti(selectedAppts)} sx={{flex:2,justifyContent:'center'}}/>
        </div>
      </div>
    </div>
  );
}

function AdminAgenda({D,commit,setModal,ask}){
  const [date,setDate]=useState(tod());
  const [cierre,setCierre]=useState(null);
  const [cierreMulti,setCierreMulti]=useState(null);
  const [multiSelector,setMultiSelector]=useState(null);
  const [lastCobro,setLastCobro]=useState(null);
  const [syncMsg,setSyncMsg]=useState('');
  const [syncing,setSyncing]=useState(false);
  const [view,setView]=useState('dia'); // dia | semana | mes
  const [nlog,setNlog]=useState(undefined); // registro de avisos enviados (null = función no disponible)
  const [nmsg,setNmsg]=useState('');
  useEffect(()=>{let on=true;const f=async()=>{const r=await notifyFn({action:'log'});if(on)setNlog(r&&r.ok?r.log:null);};f();const id=setInterval(f,60000);return()=>{on=false;clearInterval(id);};},[]);
  const mailSent=a=>nlog?{c:nlog[`c:${a.id}|${a.createdAt||''}`],r:nlog[`r:${a.id}|${a.date}|${a.time}`]}:{};
  const resend=async(a,kind)=>{setNmsg('Enviando…');const r=await notifyFn({action:kind,apptId:a.id,force:true});setNmsg(r.ok?'✅ Email enviado a la clienta':`⚠️ ${r.skipped||r.error||'No se pudo enviar'}`);setTimeout(()=>setNmsg(''),5000);const l=await notifyFn({action:'log'});setNlog(l&&l.ok?l.log:null);};
  const sendWa=(a,kind)=>{const ph=waPhone(a.phone||(D.clients||[]).find(c=>c.id===a.clientId)?.phone);if(!ph){alert('Esta clienta no tiene teléfono.');return;}
    window.open(`https://wa.me/${ph}?text=${encodeURIComponent(waText(a,kind,D.settings))}`,'_blank');
    commit({...D,appointments:(D.appointments||[]).map(x=>x.id===a.id?{...x,wa:{...(x.wa||{}),[kind]:new Date().toISOString()}}:x)});};
  const tomorrow=addDays(tod(),1);
  const tomorrowList=(D.appointments||[]).filter(a=>a.date===tomorrow&&(a.status==='pending'||a.status==='confirmed')).sort((a,b)=>(a.time||'').localeCompare(b.time||''));
  const byTime=(a,b)=>(a.time||'').localeCompare(b.time||'');
  const apptsOf=ds=>(D.appointments||[]).filter(a=>a.date===ds).sort(byTime);
  const appts=apptsOf(date);
  const go=dir=>{
    if(view==='dia')setDate(addDays(date,dir));
    else if(view==='semana')setDate(addDays(date,7*dir));
    else{const d=new Date(date+'T12:00:00');setDate(ymd(new Date(d.getFullYear(),d.getMonth()+dir,1)));}
  };
  const editAppt=a=>setModal({entity:'appointments',item:a});
  const markDeposit=id=>commit({...D,appointments:(D.appointments||[]).map(a=>a.id===id?{...a,deposito:true}:a)});
  const updSt=(id,status)=>commit({...D,appointments:(D.appointments||[]).map(a=>a.id===id?{...a,status}:a)});
  const del=id=>ask(()=>commit({...D,appointments:(D.appointments||[]).filter(a=>a.id!==id)}),'¿Eliminar esta cita?');
  const cobrarMulti=(appts,{method,payments,sold,extraSvcs,tip,notes,total,giftCard,deposit})=>{
    const today=tod();const giftUsed=giftCard?.usedAmount||0;const cn=appts[0].clientName;
    const lines=[
      ...appts.map(a=>({desc:`${a.serviceName} — ${a.clientName}`,amount:+a.price||0,category:'Servicios',staffId:a.staffId})),
      ...(extraSvcs||[]).map(it=>({desc:`${it.name}${it.qty>1?` x${it.qty}`:''} — ${cn}`,amount:it.price*it.qty,category:'Servicios',staffId:appts[0].staffId})),
      ...sold.map(it=>({desc:`${it.name} x${it.qty} — ${cn}`,amount:it.price*it.qty,category:'Productos',staffId:appts[0].staffId})),
      ...(tip>0?[{desc:`Propina — ${cn}`,amount:tip,category:'Servicios',noDiscount:true}]:[]),
    ];
    const txs=buildIncomeTxs({lines,gift:giftUsed,deposit,method,payments,date:today,id0:nid(D.transactions||[])});
    const updA=(D.appointments||[]).map(a=>appts.find(x=>x.id===a.id)?{...a,status:'completed',notes}:a);
    const updP=(D.products||[]).map(p=>{const s=sold.find(x=>x.id===p.id);return s?{...p,stock:Math.max(0,p.stock-s.qty)}:p;});
    const updC=(D.clients||[]).map(c=>c.id===appts[0].clientId?{...c,visits:(c.visits||0)+appts.length,totalSpent:(c.totalSpent||0)+total,lastVisit:today}:c);
    const updGC=applyGiftCardUse(D.giftCards,giftCard,giftUsed,today,`Citas — ${cn}`);
    commit({...D,appointments:updA,transactions:[...(D.transactions||[]),...txs],products:updP,clients:updC,giftCards:updGC});
    setLastCobro({items:[...appts.map(a=>({desc:a.serviceName,qty:1,price:a.price})),...(extraSvcs||[]).map(s=>({desc:`✨ ${s.name}`,qty:s.qty,price:s.price})),...sold.map(s=>({desc:`📦 ${s.name}`,qty:s.qty,price:s.price}))],method:methodText(method,payments),tip,total,clientName:cn,date:today,staffName:appts[0].staffName,appt:appts[0]});
    setCierreMulti(null);setMultiSelector(null);
  };
  const cobrar=({method,payments,sold,extraSvcs,tip,notes,total,giftCard,deposit})=>{
    const today=tod();
    const giftUsed=giftCard?.usedAmount||0;
    const extraSum=(extraSvcs||[]).reduce((n,i)=>n+i.price*i.qty,0);
    const prodSum=sold.reduce((n,i)=>n+i.price*i.qty,0);
    // importe del servicio de la cita (incluye el precio editado de las reservas Airbnb)
    const baseAmt=Math.max(0,r2(total-extraSum-prodSum-tip));
    const cn=cierre.clientName;
    const lines=[
      {desc:`${cierre.serviceName} — ${cn}`,amount:baseAmt,category:'Servicios',staffId:cierre.staffId},
      ...(extraSvcs||[]).map(it=>({desc:`${it.name}${it.qty>1?` x${it.qty}`:''} — ${cn}`,amount:it.price*it.qty,category:'Servicios',staffId:cierre.staffId})),
      ...sold.map(it=>({desc:`${it.name} x${it.qty} — ${cn}`,amount:it.price*it.qty,category:'Productos',staffId:cierre.staffId})),
      ...(tip>0?[{desc:`Propina — ${cn}`,amount:tip,category:'Servicios',noDiscount:true,staffId:cierre.staffId}]:[]),
    ];
    // Si la tarjeta regalo / la señal cubren el importe, NO se registra ingreso nuevo (ya se cobró antes)
    const txs=buildIncomeTxs({lines,gift:giftUsed,deposit,method,payments,date:today,id0:nid(D.transactions||[])});
    const updA=(D.appointments||[]).map(a=>a.id===cierre.id?{...a,status:'completed',notes,price:baseAmt}:a);
    const updP=(D.products||[]).map(p=>{const s=sold.find(x=>x.id===p.id);return s?{...p,stock:Math.max(0,p.stock-s.qty)}:p;});
    const updC=(D.clients||[]).map(c=>c.id===cierre.clientId?{...c,visits:(c.visits||0)+1,totalSpent:(c.totalSpent||0)+total,lastVisit:today}:c);
    const updGiftCards=applyGiftCardUse(D.giftCards,giftCard,giftUsed,today,`Cita ${cierre.serviceName} — ${cn}`);
    commit({...D,appointments:updA,transactions:[...(D.transactions||[]),...txs],products:updP,clients:updC,giftCards:updGiftCards});
    setLastCobro({
      items:[
        {desc:cierre.serviceName,qty:1,price:baseAmt},
        ...(extraSvcs||[]).map(s=>({desc:`✨ ${s.name}`,qty:s.qty,price:s.price})),
        ...sold.map(s=>({desc:`📦 ${s.name}`,qty:s.qty,price:s.price})),
      ],
      method:methodText(method,payments),tip,total,clientName:cn,date:today,staffName:cierre.staffName,appt:cierre
    });
    setCierre(null);
  };
  return(<div style={{display:'flex',gap:16}}>
    <div style={{width:218,flexShrink:0}}>
      <AdminCal appts={D.appointments} sel={date} onSel={setDate}/>
      <div style={{marginTop:10,display:'flex',flexDirection:'column',gap:6}}>
        <ABtn ch={<><Plus size={12}/>Nueva Cita</>} onClick={()=>setModal({entity:'appointments',item:null})} sz="sm" sx={{width:'100%',justifyContent:'center'}}/>
        {hasAirbnbSync(D)&&<button onClick={async()=>{setSyncing(true);setSyncMsg('');const r=await syncAirbnbAuto(D,commit);setSyncMsg(r.msg);setSyncing(false);setTimeout(()=>setSyncMsg(''),5000);}} disabled={syncing} style={{width:'100%',padding:'7px',border:`1px solid rgba(155,127,212,0.4)`,borderRadius:8,background:'rgba(155,127,212,0.1)',color:'#9B7FD4',fontSize:11,fontWeight:600,cursor:syncing?'wait':'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:5}}>{syncing?'Sincronizando...':'🏠 Sync Airbnb'}</button>}
        {nmsg&&<div style={{fontSize:11,padding:'6px 8px',borderRadius:6,background:nmsg.startsWith('✅')?`${A.teal}15`:`${A.terra}15`,color:nmsg.startsWith('✅')?A.teal:A.terra}}>{nmsg}</div>}
        {syncMsg&&<div style={{fontSize:11,padding:'6px 8px',borderRadius:6,background:syncMsg.startsWith('✅')?`${A.teal}15`:`${A.terra}15`,color:syncMsg.startsWith('✅')?A.teal:A.terra}}>{syncMsg}</div>}
      </div>
      <ABox sx={{marginTop:10,padding:12}} ch={<>
        <div style={{fontSize:10,color:A.muted,marginBottom:8,letterSpacing:1}}>AVISOS DE MAÑANA</div>
        {tomorrowList.length===0?<div style={{fontSize:11,color:A.muted}}>Sin citas mañana</div>:tomorrowList.map(a=>{const sent=a.wa?.remind;const em=mailSent(a);return(
          <div key={a.id} style={{display:'flex',alignItems:'center',gap:6,marginBottom:7}}>
            <div style={{flex:1,minWidth:0,fontSize:11,lineHeight:1.3}}><div style={{color:A.text,fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{a.time} · {a.clientName}</div><div style={{color:A.muted}}>{em.r?'✉️ email enviado':'✉️ email pendiente'}</div></div>
            <button onClick={()=>sendWa(a,'remind')} title="Enviar recordatorio por WhatsApp" style={{background:sent?`${A.teal}22`:'transparent',border:`1px solid ${sent?A.teal:A.bd}`,color:sent?A.teal:A.gold,borderRadius:7,padding:'4px 7px',fontSize:11,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>{sent?'✓ 💬':'💬 Enviar'}</button>
          </div>);})}
        <div style={{fontSize:10,color:nlog===null?A.terra:A.muted,marginTop:6}}>{nlog===undefined?'…':nlog===null?'✉️ Email automático: sin conectar':'✉️ Email automático: activo'}</div>
      </>}/>
      <ABox sx={{marginTop:10,padding:12}} ch={<><div style={{fontSize:10,color:A.muted,marginBottom:8,letterSpacing:1}}>LEYENDA</div>{Object.entries(SC).map(([k,color])=><div key={k} style={{display:'flex',alignItems:'center',gap:7,fontSize:11,color:A.muted,marginBottom:4}}><div style={{width:8,height:8,borderRadius:'50%',background:color}}/>{SL[k]}</div>)}</>}/>
    </div>
    <div style={{flex:1,minWidth:0}}>
      {/* Barra de vistas */}
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:10,marginBottom:14}}>
        <div>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,color:A.text}}>
            {view==='dia'&&new Date(date+'T12:00').toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}
            {view==='semana'&&`Semana del ${new Date(weekStart(date)+'T12:00').toLocaleDateString('es-ES',{day:'numeric',month:'short'})} al ${new Date(addDays(weekStart(date),6)+'T12:00').toLocaleDateString('es-ES',{day:'numeric',month:'short',year:'numeric'})}`}
            {view==='mes'&&new Date(date+'T12:00').toLocaleDateString('es-ES',{month:'long',year:'numeric'})}
          </div>
          {view==='dia'&&<div style={{fontSize:12,color:A.muted,marginTop:2}}>{appts.length} cita{appts.length!==1?'s':''}</div>}
        </div>
        <div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}>
          <ABtn sz="sm" v="ghost" ch={<ChevronLeft size={13}/>} onClick={()=>go(-1)}/>
          <ABtn sz="sm" v="ghost" ch="Hoy" onClick={()=>setDate(tod())}/>
          <ABtn sz="sm" v="ghost" ch={<ChevronRight size={13}/>} onClick={()=>go(1)}/>
          <span style={{width:6}}/>
          {[['dia','Día'],['semana','Semana'],['mes','Mes']].map(([k,l])=><ABtn key={k} sz="sm" v={view===k?'primary':'ghost'} ch={l} onClick={()=>setView(k)}/>)}
        </div>
      </div>

      {/* VISTA DÍA */}
      {view==='dia'&&(appts.length===0?<ABox ch={<div style={{textAlign:'center',padding:'50px 0',color:A.muted}}>No hay citas este día</div>}/>:
      appts.map(a=><ABox key={a.id} sx={{display:'flex',alignItems:'center',gap:14,flexWrap:'wrap',borderLeft:`3px solid ${SC[a.status]||A.bd}`,paddingLeft:16,marginBottom:10}} ch={<>
        <div style={{textAlign:'center',minWidth:50}}><div style={{fontFamily:"'Playfair Display',serif",fontSize:17,color:A.gold,fontWeight:700}}>{a.time}</div><div style={{fontSize:10,color:A.muted}}>{a.duration}min</div></div>
        <div style={{flex:1,minWidth:120}}><div style={{fontWeight:600,fontSize:14}}>{a.clientName}</div><div style={{fontSize:12,color:A.muted,marginTop:2}}>{a.serviceName}{a.people>1&&<span style={{marginLeft:6,background:`${A.gold}22`,color:A.gold,borderRadius:8,padding:'1px 7px',fontWeight:700}}>👥 {a.people} personas</span>}</div>{a.notes&&<div style={{fontSize:11,color:A.gold,marginTop:2,fontStyle:'italic'}}>📝 {a.notes}</div>}<div style={{fontSize:11,color:A.muted,marginTop:2}}>👤 {a.staffName}{a.source==='web'&&<span style={{color:'#9B7FD4',marginLeft:6}}>🌐 web · {a.email}</span>}{a.heardFrom&&<span style={{color:A.muted,marginLeft:6}}>📣 {heardLabel(a.heardFrom,a.heardFromOther)}</span>}{a.source==='airbnb'&&<span style={{background:'rgba(255,90,31,0.12)',color:'#FF5A1F',marginLeft:6,fontSize:10,padding:'1px 6px',borderRadius:10,fontWeight:700}}>🏠 Airbnb</span>}</div>
          {(()=>{const em=mailSent(a);const bits=[em.c&&'✉️ Confirmación enviada',em.r&&'⏰ Recordatorio enviado',a.wa?.confirm&&'💬 WhatsApp confirmación',a.wa?.remind&&'💬 WhatsApp recordatorio'].filter(Boolean);return bits.length?<div style={{marginTop:4,fontSize:10,color:A.muted}}>{bits.join(' · ')}</div>:null;})()}
          {a.depositRequired&&<div style={{marginTop:4,fontSize:11,fontWeight:700,color:a.deposito?A.teal:A.gold}}>☀️ Domingo · señal {fmt(a.deposito_monto)} {a.deposito?'cobrada':'pendiente'}{a.depositMethod?` · ${DEP_LABEL[a.depositMethod]||a.depositMethod}`:''}</div>}</div>
        <div style={{display:'flex',flexDirection:'column',alignItems:'flex-end',gap:6}}>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,color:A.gold}}>{fmt(a.price)}</div>
          <ABadge status={a.status}/>
          <div style={{display:'flex',gap:5,flexWrap:'wrap',justifyContent:'flex-end'}}>
            {a.status==='pending'&&<ABtn sz="sm" ch={<><Check size={11}/>Confirmar</>} onClick={()=>updSt(a.id,'confirmed')}/>}
            {a.depositRequired&&!a.deposito&&a.status!=='cancelled'&&<ABtn sz="sm" v="secondary" ch="💶 Señal cobrada" onClick={()=>markDeposit(a.id)}/>}
            {(a.status==='confirmed'||a.status==='pending')&&<ABtn sz="sm" v="success" ch="💳 Cobrar" onClick={()=>{const otras=(D.appointments||[]).filter(x=>x.clientId===a.clientId&&x.date===a.date&&(x.status==='confirmed'||x.status==='pending')&&x.id!==a.id);if(otras.length>0)setMultiSelector(a);else setCierre(a);}}/>}
            {a.status==='completed'&&<ABtn sz="sm" v="ghost" ch={<><FileText size={11}/>Factura</>} onClick={()=>setLastCobro({items:[{desc:a.serviceName,qty:1,price:a.price}],method:'—',tip:0,total:a.price,clientName:a.clientName,date:a.date,staffName:a.staffName,appt:a})}/>}
            <ABtn sz="sm" v="ghost" ch={<><Edit2 size={11}/>Editar</>} onClick={()=>editAppt(a)}/>
            {(a.status==='confirmed'||a.status==='pending')&&<ABtn sz="sm" v="ghost" ch="💬 WhatsApp" onClick={()=>sendWa(a,a.date<=addDays(tod(),1)?'remind':'confirm')}/>}
            {(a.status==='confirmed'||a.status==='pending')&&a.source!=='airbnb'&&<ABtn sz="sm" v="ghost" ch="✉️ Reenviar" onClick={()=>resend(a,a.date<=addDays(tod(),1)?'remind':'confirm')}/>}
            {a.status!=='cancelled'&&a.status!=='completed'&&<ABtn sz="sm" v="ghost" ch={<><X size={11}/>Cancelar</>} onClick={()=>updSt(a.id,'cancelled')}/>}
            <ABtn sz="sm" v="danger" ch={<Trash2 size={11}/>} onClick={()=>del(a.id)}/>
          </div>
        </div>
      </>}/>))}

      {/* VISTA SEMANA */}
      {view==='semana'&&(()=>{
        const days=Array.from({length:7},(_,i)=>addDays(weekStart(date),i));
        return(<div style={{overflowX:'auto'}}><div style={{display:'grid',gridTemplateColumns:'repeat(7,minmax(108px,1fr))',gap:8,minWidth:7*108+48}}>
          {days.map(ds=>{
            const list=apptsOf(ds).filter(a=>a.status!=='cancelled');
            const isT=ds===tod();
            return(<div key={ds} style={{background:A.sf,border:`1px solid ${isT?A.gold:A.bd}`,borderRadius:10,padding:8,minHeight:180}}>
              <div onClick={()=>{setDate(ds);setView('dia');}} style={{cursor:'pointer',marginBottom:8,paddingBottom:6,borderBottom:`1px solid ${A.bd}`}}>
                <div style={{fontSize:10,color:A.muted,textTransform:'uppercase',letterSpacing:1}}>{new Date(ds+'T12:00').toLocaleDateString('es-ES',{weekday:'short'})}</div>
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline'}}><span style={{fontFamily:"'Playfair Display',serif",fontSize:17,color:isT?A.gold:A.text,fontWeight:700}}>{new Date(ds+'T12:00').getDate()}</span><span style={{fontSize:10,color:A.muted}}>{list.length} cita{list.length!==1?'s':''}</span></div>
              </div>
              {list.length===0&&<div style={{fontSize:11,color:A.muted,textAlign:'center',paddingTop:14,opacity:.6}}>—</div>}
              {list.map(a=><div key={a.id} onClick={()=>editAppt(a)} title="Abrir y editar" style={{borderLeft:`3px solid ${SC[a.status]||A.bd}`,background:A.sf2,borderRadius:6,padding:'5px 7px',marginBottom:5,cursor:'pointer'}}>
                <div style={{fontSize:11,color:A.gold,fontWeight:700}}>{a.time}{a.staffName?<span style={{color:A.muted,fontWeight:400}}> · {a.staffName}</span>:null}</div>
                <div style={{fontSize:12,color:A.text,fontWeight:600,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{a.clientName}</div>
                <div style={{fontSize:10,color:A.muted,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{a.serviceName}</div>
                {a.depositRequired&&!a.deposito&&<div style={{fontSize:9,color:A.gold,fontWeight:700}}>☀️ señal pendiente</div>}
              </div>)}
            </div>);
          })}
        </div></div>);
      })()}

      {/* VISTA MES */}
      {view==='mes'&&(()=>{
        const d0=new Date(date+'T12:00:00');const yr=d0.getFullYear(),mo=d0.getMonth();
        const first=(new Date(yr,mo,1).getDay()+6)%7,dim=new Date(yr,mo+1,0).getDate();
        const cells=[];for(let i=0;i<first;i++)cells.push(null);
        for(let d=1;d<=dim;d++)cells.push(`${yr}-${String(mo+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`);
        return(<div style={{overflowX:'auto'}}><div style={{display:'grid',gridTemplateColumns:'repeat(7,minmax(96px,1fr))',gap:6,minWidth:7*96+36}}>
          {['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'].map(n=><div key={n} style={{textAlign:'center',fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',padding:'2px 0'}}>{n}</div>)}
          {cells.map((ds,i)=>{
            if(!ds)return <div key={`e${i}`}/>;
            const list=apptsOf(ds).filter(a=>a.status!=='cancelled');const isT=ds===tod();
            return(<div key={ds} onClick={()=>{setDate(ds);setView('dia');}} style={{background:A.sf,border:`1px solid ${isT?A.gold:ds===date?`${A.gold}66`:A.bd}`,borderRadius:8,padding:6,minHeight:96,cursor:'pointer'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:4}}><span style={{fontSize:12,fontWeight:isT?700:500,color:isT?A.gold:A.text}}>{+ds.slice(8)}</span>{list.length>0&&<span style={{fontSize:9,background:`${A.gold}20`,color:A.gold,borderRadius:10,padding:'1px 6px',fontWeight:700}}>{list.length}</span>}</div>
              {list.slice(0,3).map(a=><div key={a.id} onClick={e=>{e.stopPropagation();editAppt(a);}} title={`${a.time} · ${a.clientName} · ${a.serviceName}`} style={{fontSize:10,color:A.text,background:A.sf2,borderLeft:`2px solid ${SC[a.status]||A.bd}`,borderRadius:4,padding:'1px 4px',marginBottom:2,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}><span style={{color:A.gold}}>{a.time}</span> {a.clientName}</div>)}
              {list.length>3&&<div style={{fontSize:9,color:A.muted}}>+{list.length-3} más</div>}
            </div>);
          })}
        </div></div>);
      })()}
    </div>
    {cierre&&<CierreModal appt={cierre} D={D} onClose={()=>setCierre(null)} onDone={cobrar}/>}
    {cierreMulti&&<CierreModal appt={{...cierreMulti[0],_multiAppts:cierreMulti}} D={D} onClose={()=>{setCierreMulti(null);setMultiSelector(null);}} onDone={(data)=>cobrarMulti(cierreMulti,data)} multiCount={cierreMulti.length} multiTotal={cierreMulti.reduce((s,a)=>s+a.price,0)}/>}
    {multiSelector&&<MultiCobroModal appt={multiSelector} allAppts={D.appointments||[]} onClose={()=>setMultiSelector(null)} onCobrarSingle={()=>{setCierre(multiSelector);setMultiSelector(null);}} onCobrarMulti={(appts)=>{setCierreMulti(appts);setMultiSelector(null);}}/>}
    {lastCobro&&<FacturaModal cierreData={lastCobro} D={D} onClose={()=>setLastCobro(null)}/>}
  </div>);
}

function AdminClientes({D,commit,setModal,ask}){
  const [q,setQ]=useState('');const [sel,setSel]=useState(null);
  const list=(D.clients||[]).filter(c=>c.name.toLowerCase().includes(q.toLowerCase())||c.email?.includes(q)||c.phone?.includes(q));
  const cl=sel?(D.clients||[]).find(c=>c.id===sel):null;
  const cAppts=cl?(D.appointments||[]).filter(a=>a.clientId===cl.id):[];
  return(<div style={{display:'flex',gap:16}}>
    <div style={{flex:1,minWidth:0}}>
      <AHead title="Clientes" action={<ABtn ch={<><Plus size={13}/>Nuevo</>} onClick={()=>setModal({entity:'clients',item:null})}/>}/>
      <div style={{position:'relative',marginBottom:14}}><Search size={13} style={{position:'absolute',left:11,top:'50%',transform:'translateY(-50%)',color:A.muted}}/><input style={{...inp,paddingLeft:32}} placeholder="Buscar..." value={q} onChange={e=>setQ(e.target.value)}/></div>
      {list.map(c=><ABox key={c.id} sx={{display:'flex',alignItems:'center',gap:12,cursor:'pointer',marginBottom:8,border:sel===c.id?`1px solid ${A.gold}44`:`1px solid ${A.bd}`}} ch={<>
        <div style={{width:40,height:40,borderRadius:'50%',background:`${A.gold}20`,display:'flex',alignItems:'center',justifyContent:'center',color:A.gold,fontFamily:"'Playfair Display',serif",fontSize:16,fontWeight:700,flexShrink:0}} onClick={()=>setSel(sel===c.id?null:c.id)}>{c.name[0]}</div>
        <div style={{flex:1,minWidth:0,cursor:'pointer'}} onClick={()=>setSel(sel===c.id?null:c.id)}><div style={{fontWeight:600}}>{c.name}{c.notes?.includes('VIP')&&<Star size={11} style={{color:A.gold,marginLeft:5}}/>}</div><div style={{fontSize:12,color:A.muted,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{c.email} · {c.phone}</div></div>
        <div style={{textAlign:'right',flexShrink:0}}><div style={{fontSize:13,color:A.gold,fontWeight:700}}>{fmt(c.totalSpent)}</div><div style={{fontSize:11,color:A.muted}}>{c.visits} visitas</div></div>
        <div style={{display:'flex',gap:4}}><ABtn sz="sm" v="ghost" ch={<Edit2 size={11}/>} onClick={e=>{e.stopPropagation();setModal({entity:'clients',item:c});}}/><ABtn sz="sm" v="danger" ch={<Trash2 size={11}/>} onClick={e=>{e.stopPropagation();ask(()=>{commit({...D,clients:(D.clients||[]).filter(x=>x.id!==c.id)});if(sel===c.id)setSel(null);},'¿Eliminar esta clienta?');}}/></div>
      </>}/>)}
      {list.length===0&&<ABox ch={<div style={{textAlign:'center',padding:'30px 0',color:A.muted}}>Sin resultados</div>}/>}
    </div>
    {cl&&<ABox sx={{width:260,flexShrink:0,alignSelf:'flex-start'}} ch={<><div style={{textAlign:'center',marginBottom:14}}><div style={{width:52,height:52,borderRadius:'50%',background:`${A.gold}20`,display:'flex',alignItems:'center',justifyContent:'center',color:A.gold,fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,margin:'0 auto 8px'}}>{cl.name[0]}</div><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,fontWeight:600}}>{cl.name}</div></div>{[['Email',cl.email],['Teléfono',cl.phone],['Visitas',cl.visits],['Total',fmt(cl.totalSpent)],['Última visita',cl.lastVisit||'—'],['Nos conoció por',heardLabel(cl.heardFrom,cl.heardFromOther)||'—']].map(([k,v])=><div key={k} style={{display:'flex',justifyContent:'space-between',fontSize:12,padding:'5px 0',borderBottom:`1px solid ${A.bd}`}}><span style={{color:A.muted}}>{k}</span><span style={{fontWeight:500}}>{v}</span></div>)}{cl.notes&&<div style={{background:A.sf2,borderRadius:8,padding:9,fontSize:12,color:A.muted,marginTop:10}}>📝 {cl.notes}</div>}{cl.notes&&<div style={{background:A.sf2,borderRadius:8,padding:9,fontSize:12,color:A.muted,marginTop:10}}>📝 {cl.notes}</div>}
<ClientAlerts client={cl} D={D} commit={commit}/>{cAppts.length>0&&<><div style={{fontSize:11,color:A.muted,marginTop:12,marginBottom:6}}>Historial ({cAppts.length})</div>{cAppts.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5).map(a=><div key={a.id} style={{display:'flex',justifyContent:'space-between',fontSize:11,padding:'4px 0',borderBottom:`1px solid ${A.bd}`}}><div><div style={{color:A.text}}>{a.serviceName}</div><div style={{color:A.muted}}>{a.date}</div></div><span style={{color:A.gold,fontWeight:700}}>{fmt(a.price)}</span></div>)}</>}<ClientDocs client={cl} D={D} commit={commit}/></>}/>}
  </div>);
}

function AdminServicios({D,commit,setModal,ask}){
  const cats=[...new Set((D.services||[]).map(s=>s.category))];
  return(<div><AHead title="Servicios" action={<ABtn ch={<><Plus size={13}/>Nuevo</>} onClick={()=>setModal({entity:'services',item:null})}/>}/>{cats.map(cat=><div key={cat} style={{marginBottom:22}}><div style={{fontSize:10,color:A.gold,letterSpacing:2,marginBottom:10,textTransform:'uppercase'}}>{cat}</div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(240px,1fr))',gap:12}}>{(D.services||[]).filter(s=>s.category===cat).map(s=><ABox key={s.id} sx={{opacity:s.active?1:0.5}} ch={<><div style={{display:'flex',justifyContent:'space-between',marginBottom:6}}><div style={{fontWeight:600,fontSize:13,flex:1}}>{s.name}{s.webVisible===false&&<span style={{marginLeft:6,fontSize:9,background:`${A.gold}20`,color:A.gold,border:`1px solid ${A.gold}40`,borderRadius:10,padding:'1px 7px',fontWeight:700,textTransform:'uppercase',verticalAlign:'middle'}}>fuera de carta</span>}</div><div style={{display:'flex',gap:4}}><ABtn sz="sm" v="ghost" ch={<Edit2 size={10}/>} onClick={()=>setModal({entity:'services',item:s})}/><ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>ask(()=>commit({...D,services:(D.services||[]).filter(x=>x.id!==s.id)}),'¿Eliminar este servicio?')}/></div></div><div style={{fontSize:11,color:A.muted,marginBottom:10,lineHeight:1.5}}>{s.description}</div><div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}><div>{(s.variants||[]).length>0?<div>{s.variants.map(v=><div key={v.id} style={{fontSize:12,color:A.muted,marginBottom:2}}><span style={{color:A.gold,fontWeight:700}}>{fmt(v.price)}</span> {v.name}</div>)}</div>:<span style={{color:A.gold,fontFamily:"'Playfair Display',serif",fontSize:16,fontWeight:700}}>{fmt(s.price)}</span>}<span style={{fontSize:11,color:A.muted,marginLeft:6}}>{s.duration}min</span></div><ABtn sz="sm" v={s.active?'secondary':'ghost'} ch={s.active?'Activo':'Inactivo'} onClick={()=>commit({...D,services:(D.services||[]).map(x=>x.id===s.id?{...x,active:!x.active}:x)})}/></div></>}/>)}</div></div>)}</div>);
}

function AdminProductos({D,commit,setModal,ask}){
  return(<div><AHead title="Productos" action={<ABtn ch={<><Plus size={13}/>Nuevo</>} onClick={()=>setModal({entity:'products',item:null})}/>}/><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(210px,1fr))',gap:14}}>{(D.products||[]).map(p=><ABox key={p.id} ch={<>{p.image?<div style={{height:100,borderRadius:10,overflow:'hidden',marginBottom:10,background:A.sf2}}><img src={p.image} alt={p.name} style={{width:'100%',height:'100%',objectFit:'cover'}}/></div>:<div style={{fontSize:28,textAlign:'center',marginBottom:10,background:A.sf2,borderRadius:10,padding:'14px 0'}}>{EMOJIS[p.category]||'📦'}</div>}<div style={{fontWeight:600,fontSize:13,marginBottom:3}}>{p.name}</div><div style={{fontSize:11,color:A.muted,marginBottom:10}}>{p.description}</div><div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10}}><span style={{color:A.gold,fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700}}>{fmt(p.price)}</span><span style={{fontSize:11,background:p.stock>5?`${A.teal}15`:`${A.terra}15`,color:p.stock>5?A.teal:A.terra,padding:'2px 8px',borderRadius:20}}>Stock: {p.stock}</span></div><div style={{display:'flex',gap:6}}><ABtn sz="sm" v="secondary" ch={<><Edit2 size={10}/>Editar</>} onClick={()=>setModal({entity:'products',item:p})} sx={{flex:1}}/><ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>ask(()=>commit({...D,products:(D.products||[]).filter(x=>x.id!==p.id)}),'¿Eliminar este producto?')}/></div></>}/>)}</div></div>);
}

function AdminInventario({D,commit,setModal,ask}){
  const adj=(id,d)=>commit({...D,inventory:(D.inventory||[]).map(i=>i.id===id?{...i,quantity:Math.max(0,i.quantity+d)}:i)});
  const low=(D.inventory||[]).filter(i=>i.quantity<=i.minQuantity);
  return(<div><AHead title="Inventario" action={<ABtn ch={<><Plus size={13}/>Añadir</>} onClick={()=>setModal({entity:'inventory',item:null})}/>}/>{low.length>0&&<ABox sx={{border:`1px solid ${A.terra}33`,marginBottom:16,background:`${A.terra}08`}} ch={<><div style={{color:A.terra,fontSize:13,fontWeight:600,marginBottom:6,display:'flex',alignItems:'center',gap:6}}><AlertTriangle size={13}/>Stock bajo — {low.length} ítem{low.length>1?'s':''}</div>{low.map(i=><div key={i.id} style={{fontSize:11,color:A.muted}}>· {i.name}: {i.quantity}/{i.minQuantity} {i.unit}</div>)}</>}/>}<div style={{display:'flex',flexDirection:'column',gap:8}}>{(D.inventory||[]).map(i=>{const isL=i.quantity<=i.minQuantity,pct=Math.min(100,(i.quantity/Math.max(i.minQuantity*2,1))*100);return(<ABox key={i.id} sx={{display:'flex',alignItems:'center',gap:14,border:isL?`1px solid ${A.terra}33`:`1px solid ${A.bd}`}} ch={<><div style={{flex:1,minWidth:0}}><div style={{display:'flex',gap:6,alignItems:'center'}}><span style={{fontWeight:600,fontSize:13}}>{i.name}</span>{isL&&<AlertTriangle size={12} style={{color:A.terra}}/>}</div><div style={{fontSize:11,color:A.muted,marginTop:2}}>{i.category}</div></div><div style={{textAlign:'center',minWidth:80}}><div style={{fontSize:10,color:A.muted,marginBottom:3}}>Mín {i.minQuantity}</div><div style={{fontSize:14,color:isL?A.terra:A.text,fontWeight:700}}>{i.quantity} {i.unit}</div></div><div style={{width:80}}><div style={{height:5,background:A.sf2,borderRadius:3,overflow:'hidden'}}><div style={{height:'100%',width:`${pct}%`,background:isL?A.terra:A.teal,borderRadius:3}}/></div></div><div style={{display:'flex',gap:4}}><button onClick={()=>adj(i.id,-1)} style={{width:26,height:26,border:`1px solid ${A.bd}`,background:A.sf2,color:A.text,borderRadius:6,cursor:'pointer',fontSize:14}}>−</button><button onClick={()=>adj(i.id,+1)} style={{width:26,height:26,border:`1px solid ${A.gold}44`,background:`${A.gold}10`,color:A.gold,borderRadius:6,cursor:'pointer',fontSize:14}}>+</button></div><ABtn sz="sm" v="ghost" ch={<Edit2 size={11}/>} onClick={()=>setModal({entity:'inventory',item:i})}/></>}/>);})}</div></div>);
}

function AdminProveedores({D,commit,setModal,ask}){
  return(<div><AHead title="Proveedores" action={<ABtn ch={<><Plus size={13}/>Nuevo</>} onClick={()=>setModal({entity:'suppliers',item:null})}/>}/><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(290px,1fr))',gap:14}}>{(D.suppliers||[]).map(s=><ABox key={s.id} ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:3,fontWeight:600}}>{s.name}</div><div style={{fontSize:12,color:A.gold,marginBottom:10}}>{s.contact}</div>{[['Email',s.email],['Tel',s.phone],['Productos',s.products],['Pago',s.paymentTerms]].map(([k,v])=><div key={k} style={{display:'flex',gap:8,fontSize:12,marginBottom:5}}><span style={{color:A.muted,minWidth:55}}>{k}:</span><span>{v||'—'}</span></div>)}{s.notes&&<div style={{background:A.sf2,borderRadius:8,padding:8,fontSize:11,color:A.muted,marginTop:8,marginBottom:10}}>{s.notes}</div>}<div style={{display:'flex',gap:6,marginTop:10}}><ABtn sz="sm" v="secondary" ch={<><Edit2 size={10}/>Editar</>} onClick={()=>setModal({entity:'suppliers',item:s})} sx={{flex:1}}/><ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>ask(()=>commit({...D,suppliers:(D.suppliers||[]).filter(x=>x.id!==s.id)}),'¿Eliminar este proveedor?')}/></div></>}/>)}</div></div>);
}

function AdminCaja({D,commit,setModal}){
  const [filter,setFilter]=useState('all');const [dr,setDr]=useState('month');
  const [arqueo,setArqueo]=useState(false);
  const [aperturaOpen,setAperturaOpen]=useState(false);
  const [delTx,setDelTx]=useState(null);
  const [delCode,setDelCode]=useState('');
  const [delErr,setDelErr]=useState(false);
  const confirmDelTx=()=>{
    if(delCode===DELETE_CODE){commit({...D,transactions:(D.transactions||[]).filter(t=>t.id!==delTx)});setDelTx(null);setDelCode('');setDelErr(false);}
    else{setDelErr(true);setTimeout(()=>setDelErr(false),1500);}
  };
  const hoy=tod();
  const aperturaHoy=(D.aperturas||[]).filter(a=>a.fecha===hoy).sort((a,b)=>b.ts-a.ts)[0]||null;
  const cierreHoy=(D.cierres||[]).filter(c=>c.fecha===hoy).sort((a,b)=>(b.ts||0)-(a.ts||0))[0]||null;
  const mo=tod().slice(0,7);
  const fl=(D.transactions||[]).filter(t=>{const tOk=filter==='all'||t.type===filter;let dOk=true;if(dr==='today')dOk=t.date===tod();else if(dr==='month')dOk=t.date.startsWith(mo);else if(dr==='week'){const d=new Date(t.date),w=new Date();w.setDate(w.getDate()-7);dOk=d>=w;}return tOk&&dOk;}).sort((a,b)=>b.date.localeCompare(a.date));
  const inc=fl.filter(t=>t.type==='income').reduce((s,t)=>s+t.amount,0);
  const exp=fl.filter(t=>t.type==='expense').reduce((s,t)=>s+t.amount,0);
  if(arqueo)return <ArqueoModal D={D} commit={commit} onClose={()=>setArqueo(false)}/>;
  if(aperturaOpen)return <AperturaModal D={D} commit={commit} onClose={()=>setAperturaOpen(false)}/>;
  return(<div>
    {delTx&&(<div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)'}}><div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:16,padding:28,width:340,textAlign:'center'}}><div style={{fontSize:32,marginBottom:12}}>🗑</div><div style={{fontFamily:"'Playfair Display',serif",fontSize:17,color:A.text,marginBottom:6}}>Eliminar movimiento</div><div style={{fontSize:13,color:A.muted,marginBottom:18}}>Introduce el código para eliminar.</div><input type="password" value={delCode} onChange={e=>{setDelCode(e.target.value);setDelErr(false);}} onKeyDown={e=>e.key==='Enter'&&confirmDelTx()} placeholder="Código" autoFocus style={{width:'100%',padding:'12px',background:A.sf2,border:`2px solid ${delErr?A.terra:delCode?A.gold:A.bd}`,borderRadius:10,color:A.text,fontSize:18,fontFamily:"'Nunito',sans-serif",outline:'none',textAlign:'center',letterSpacing:4,marginBottom:8}}/>{delErr&&<div style={{fontSize:12,color:A.terra,marginBottom:8}}>Código incorrecto</div>}<div style={{display:'flex',gap:10,marginTop:10}}><button onClick={()=>{setDelTx(null);setDelCode('');}} style={{flex:1,padding:'10px',border:`1px solid ${A.bd}`,borderRadius:10,background:'transparent',color:A.muted,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Cancelar</button><button onClick={confirmDelTx} style={{flex:1,padding:'10px',border:'none',borderRadius:10,background:A.terra,color:'#fff',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Eliminar</button></div></div></div>)}
    <div style={{display:'flex',gap:10,marginBottom:16}}>
      <div style={{flex:1,background:aperturaHoy?`${A.teal}12`:`${A.terra}12`,border:`1px solid ${aperturaHoy?A.teal:A.terra}33`,borderRadius:12,padding:'12px 16px',display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10}}>
        <div><div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',marginBottom:3}}>Estado de caja hoy</div><div style={{fontSize:15,fontWeight:700,color:aperturaHoy?A.teal:A.terra}}>{aperturaHoy?`🟢 Abierta desde ${aperturaHoy.hora}`:'🔴 Sin abrir'}</div>{aperturaHoy&&<div style={{fontSize:11,color:A.muted,marginTop:2}}>Saldo inicial: {fmt(aperturaHoy.fondoTotal||0)}{aperturaHoy.nota&&` · ${aperturaHoy.nota}`}</div>}{cierreHoy&&<div style={{fontSize:11,color:A.muted,marginTop:2}}>Cerrada a las {cierreHoy.hora}</div>}</div>
        <div style={{display:'flex',gap:8}}>{!aperturaHoy&&<ABtn ch="🔓 Abrir caja" onClick={()=>setAperturaOpen(true)} v="secondary" sz="sm"/>}{aperturaHoy&&!cierreHoy&&<ABtn ch="💰 Cerrar caja" onClick={()=>setArqueo(true)} v="secondary" sz="sm"/>}</div>
      </div>
    </div>
    <AHead title="Caja & Contabilidad" action={<div style={{display:'flex',gap:8}}><ABtn ch={<><Plus size={13}/>Movimiento</>} onClick={()=>setModal({entity:'transactions',item:null})}/>{!aperturaHoy?<ABtn ch="🔓 Abrir caja" onClick={()=>setAperturaOpen(true)} v="secondary"/>:(!cierreHoy&&<ABtn ch="💰 Cerrar caja" onClick={()=>setArqueo(true)} v="secondary"/>)}</div>}/>
    <div style={{display:'flex',gap:14,marginBottom:18,flexWrap:'wrap'}}><AKpi label="Ingresos" value={fmt(inc)} icon={TrendingUp} color={A.teal}/><AKpi label="Gastos" value={fmt(exp)} icon={DollarSign} color={A.terra}/><AKpi label="Balance" value={fmt(inc-exp)} icon={Star} color={inc>=exp?A.gold:A.terra}/></div>
    <div style={{display:'flex',gap:8,marginBottom:14,flexWrap:'wrap'}}><div style={{display:'flex',gap:6}}>{['all','income','expense'].map(f=><ABtn key={f} sz="sm" v={filter===f?'primary':'ghost'} ch={f==='all'?'Todo':f==='income'?'Ingresos':'Gastos'} onClick={()=>setFilter(f)}/>)}</div><div style={{display:'flex',gap:6}}>{[['today','Hoy'],['week','Semana'],['month','Mes'],['all','Todo']].map(([k,l])=><ABtn key={k} sz="sm" v={dr===k?'secondary':'ghost'} ch={l} onClick={()=>setDr(k)}/>)}</div></div>
    <ABox ch={fl.length===0?<div style={{textAlign:'center',padding:'30px 0',color:A.muted}}>Sin movimientos</div>:fl.map((t,i)=><div key={t.id} style={{display:'flex',alignItems:'center',gap:14,padding:'10px 0',borderBottom:i<fl.length-1?`1px solid ${A.bd}`:'none'}}><div style={{width:34,height:34,borderRadius:9,background:t.type==='income'?`${A.teal}20`:`${A.terra}20`,display:'flex',alignItems:'center',justifyContent:'center',color:t.type==='income'?A.teal:A.terra,fontSize:16,flexShrink:0}}>{t.type==='income'?'↑':'↓'}</div><div style={{flex:1,minWidth:0}}><div style={{fontSize:13,fontWeight:500,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{t.description}</div><div style={{fontSize:11,color:A.muted}}>{t.category} · {t.method} · {t.date}</div></div><div style={{display:'flex',alignItems:'center',gap:8,flexShrink:0}}><div style={{fontSize:14,fontWeight:700,color:t.type==='income'?A.teal:A.terra}}>{t.type==='income'?'+':'-'}{fmt(t.amount)}</div><button onClick={()=>{setDelTx(t.id);setDelCode('');}} title="Eliminar" style={{background:'none',border:`1px solid ${A.terra}33`,borderRadius:7,padding:'4px 6px',cursor:'pointer',color:A.terra,display:'flex',alignItems:'center',opacity:0.6}} onMouseOver={e=>e.currentTarget.style.opacity='1'} onMouseOut={e=>e.currentTarget.style.opacity='0.6'}><Trash2 size={12}/></button></div></div>)}/>
  </div>);
}

function AdminPersonal({D,commit,setModal,ask}){
  const cols=[A.gold,A.teal,A.terra,'#9B7FD4'];
  return(<div><AHead title="Equipo" action={<ABtn ch={<><Plus size={13}/>Nuevo</>} onClick={()=>setModal({entity:'staff',item:null})}/>}/><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(250px,1fr))',gap:14}}>{(D.staff||[]).map((s,i)=>{const col=cols[i%cols.length],comp=(D.appointments||[]).filter(a=>a.staffId===s.id&&a.status==='completed'),earned=comp.reduce((sum,a)=>sum+a.price,0);return(<ABox key={s.id} sx={{opacity:s.active?1:0.6}} ch={<><div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}><div style={{width:46,height:46,borderRadius:'50%',background:`${col}20`,border:`2px solid ${col}44`,display:'flex',alignItems:'center',justifyContent:'center',color:col,fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700,flexShrink:0}}>{s.name[0]}</div><div><div style={{fontWeight:600,fontSize:14}}>{s.name}</div><div style={{fontSize:12,color:col,marginTop:1}}>{s.role}</div></div></div><div style={{fontSize:12,color:A.muted,display:'flex',flexDirection:'column',gap:3,marginBottom:12}}><div>✉ {s.email}</div><div>📞 {s.phone}</div><div>🕐 {s.schedule}</div><div style={{color:A.text}}>📅 {comp.length} completadas · {fmt(earned)}</div><div style={{color:A.gold}}>💰 Comisión ({s.commission||10}%): {fmt(earned*(s.commission||10)/100)}</div></div><div style={{display:'flex',gap:5}}><ABtn sz="sm" v="ghost" ch={<><Edit2 size={10}/>Editar</>} onClick={()=>setModal({entity:'staff',item:s})} sx={{flex:1}}/><ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>ask(()=>commit({...D,staff:(D.staff||[]).filter(x=>x.id!==s.id)}),'¿Eliminar esta empleada?')}/></div></>}/>);})}</div></div>);
}

function AdminPedidos({D,commit}){
  const orders=D.orders||[];
  const mark=(id,st)=>commit({...D,orders:orders.map(o=>o.id===id?{...o,status:st}:o)});
  const STS={pending:{label:'Pendiente',color:A.gold},processing:{label:'En proceso',color:A.teal},completed:{label:'Completado',color:'#555'},cancelled:{label:'Cancelado',color:A.terra}};
  return(<div><AHead title="Pedidos de la Web"/>{orders.length===0?<ABox ch={<div style={{textAlign:'center',padding:'50px 0',color:A.muted}}>Sin pedidos todavía. Aparecerán aquí cuando las clientas compren en la web.</div>}/>:<div style={{display:'flex',flexDirection:'column',gap:10}}>{[...orders].sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||'')).map(o=>{const st=STS[o.status]||STS.pending;return(<ABox key={o.id} ch={<><div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:10}}><div><div style={{fontWeight:600,fontSize:14}}>{o.clientName}</div><div style={{fontSize:12,color:A.muted}}>{o.email} · {o.phone} · {o.createdAt}</div></div><div style={{textAlign:'right'}}><div style={{color:A.gold,fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700}}>{fmt(o.total)}</div><span style={{background:`${st.color}20`,color:st.color,borderRadius:20,padding:'2px 9px',fontSize:11,fontWeight:600}}>{st.label}</span></div></div><div style={{marginBottom:10}}>{(o.items||[]).map((it,i)=><div key={i} style={{fontSize:12,color:A.muted,padding:'3px 0',borderBottom:`1px solid ${A.bd}`}}>{it.name} x{it.qty} — {fmt(it.price*it.qty)}</div>)}</div><div style={{display:'flex',gap:6}}>{o.status==='pending'&&<ABtn sz="sm" ch={<><Check size={11}/>Procesar</>} onClick={()=>mark(o.id,'processing')}/>}{o.status==='processing'&&<ABtn sz="sm" v="success" ch={<><Check size={11}/>Completado</>} onClick={()=>mark(o.id,'completed')}/>}{o.status!=='cancelled'&&o.status!=='completed'&&<ABtn sz="sm" v="danger" ch={<><X size={11}/>Cancelar</>} onClick={()=>mark(o.id,'cancelled')}/>}</div></>}/>);})} </div>}</div>);
}

function AdminModal({modal,setModal,D,commit}){
  const {entity,item}=modal;const close=()=>setModal(null);
  const save=(key,arr,extra)=>{commit({...D,[key]:arr,...(extra||{})});close();};
  const NAMES={services:'Servicio',products:'Producto',appointments:'Cita',clients:'Cliente',inventory:'Ítem',suppliers:'Proveedor',staff:'Empleado',transactions:'Movimiento',resources:'Recurso'};
  const Forms={services:SvcF,products:ProdF,appointments:ApptF,clients:ClientF,inventory:InvF,suppliers:SuppF,staff:StaffF,transactions:TxF,resources:ResourceF};
  const Form=Forms[entity];if(!Form)return null;
  return(<div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:100,backdropFilter:'blur(3px)'}} onClick={e=>e.target===e.currentTarget&&close()}><div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:16,padding:26,width:entity==='appointments'?560:460,maxWidth:'94vw',maxHeight:'88vh',overflowY:'auto',position:'relative'}}><button onClick={close} style={{position:'absolute',top:14,right:14,background:'transparent',border:'none',color:A.muted,cursor:'pointer'}}><X size={17}/></button><div style={{fontFamily:"'Playfair Display',serif",fontSize:18,marginBottom:20}}>{item?'Editar':'Nuevo'} {NAMES[entity]}</div><Form item={item} D={D} save={save}/></div></div>);
}
function SvcF({item,D,save}){
  const[f,setF]=useState(item||{name:'',duration:60,price:0,category:'Hammam',description:'',active:true,allowedResources:[],variants:[],webVisible:true});
  const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));
  const toggleRes=id=>setF(p=>({...p,allowedResources:(p.allowedResources||[]).includes(id)?(p.allowedResources||[]).filter(x=>x!==id):[...(p.allowedResources||[]),id]}));
  const addVariant=()=>setF(p=>({...p,variants:[...(p.variants||[]),{id:Date.now(),name:'',price:p.price||0}]}));
  const updVariant=(id,k,v)=>setF(p=>({...p,variants:(p.variants||[]).map(vr=>vr.id===id?{...vr,[k]:v}:vr)}));
  const delVariant=id=>setF(p=>({...p,variants:(p.variants||[]).filter(vr=>vr.id!==id)}));
  const s=()=>{if(!f.name)return;const clean={...f,price:+f.price,duration:+f.duration,variants:(f.variants||[]).filter(v=>v.name.trim()).map(v=>({...v,price:+v.price}))};const arr=item?(D.services||[]).map(x=>x.id===item.id?{...clean,id:item.id}:x):[...(D.services||[]),{...clean,id:nid(D.services||[])}];save('services',arr);};
  const resources=D.resources||[];
  return(<div>
    <AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/>
    <div style={{display:'flex',gap:10}}><AFld label="Precio €" ch={<input style={inp} type="number" value={f.price} onChange={F('price')}/>}/><AFld label="Duración min" ch={<input style={inp} type="number" value={f.duration} onChange={F('duration')}/>}/></div>
    <AFld label="Categoría" ch={<select style={inp} value={f.category} onChange={F('category')}>{['Hammam','Cabello','Masaje','Facial','Especial'].map(c=><option key={c}>{c}</option>)}</select>}/>
    <AFld label="Descripción" ch={<textarea style={{...inp,resize:'none'}} value={f.description} onChange={F('description')} rows={2}/>}/>
    <div style={{marginBottom:12}}>
      <label style={{fontSize:11,color:A.muted,display:'block',marginBottom:5,letterSpacing:.5,textTransform:'uppercase'}}>💰 Variantes de precio</label>
      <div style={{fontSize:11,color:A.muted,marginBottom:10}}>Añade variantes si el precio varía según tipo.</div>
      {(f.variants||[]).map(vr=>(<div key={vr.id} style={{display:'flex',gap:8,alignItems:'center',marginBottom:8}}><input value={vr.name} onChange={e=>updVariant(vr.id,'name',e.target.value)} placeholder="Ej. Cabello corto, liso..." style={{...inp,flex:2}}/><div style={{display:'flex',alignItems:'center',gap:4,flex:1}}><input type="number" value={vr.price} onChange={e=>updVariant(vr.id,'price',e.target.value)} style={{...inp,textAlign:'right'}} min="0"/><span style={{fontSize:12,color:A.muted,flexShrink:0}}>€</span></div><button onClick={()=>delVariant(vr.id)} style={{background:'none',border:`1px solid ${A.terra}44`,borderRadius:7,padding:'6px 8px',cursor:'pointer',color:A.terra,display:'flex',alignItems:'center'}}><X size={12}/></button></div>))}
      <button onClick={addVariant} style={{width:'100%',padding:'8px',border:`2px dashed ${A.gold}44`,borderRadius:9,background:`${A.gold}08`,color:A.gold,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:6}}><Plus size={12}/> Añadir variante</button>
    </div>
    <AFld label="👥 Personas que una terapeuta atiende a la vez (grupos)" ch={<div><input style={inp} type="number" min="1" max="10" value={f.perStaff||1} onChange={e=>setF(p=>({...p,perStaff:Math.max(1,Math.min(10,parseInt(e.target.value)||1))}))}/><div style={{fontSize:11,color:A.muted,marginTop:4,lineHeight:1.5}}>Cada persona recibe el servicio completo. Si no hay terapeutas libres suficientes a la vez, la web reserva turnos seguidos. Pon 1 si cada persona necesita su terapeuta.</div></div>}/>
    <AFld label="🛏 Recursos permitidos" ch={<div><div style={{fontSize:11,color:A.muted,marginBottom:8}}>Qué recursos puede usar este servicio.</div>{resources.length===0&&<div style={{fontSize:12,color:A.muted}}>No hay recursos. Añádelos en la pestaña Recursos.</div>}<div style={{display:'flex',flexWrap:'wrap',gap:8}}>{resources.filter(r=>r.active).map(r=>{const sel=(f.allowedResources||[]).includes(r.id);return(<button key={r.id} onClick={()=>toggleRes(r.id)} style={{padding:'7px 13px',border:`2px solid ${sel?r.color||A.gold:A.bd}`,borderRadius:20,background:sel?`${r.color||A.gold}18`:'transparent',color:sel?r.color||A.gold:A.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:6}}>{sel&&<Check size={11}/>}{r.name}</button>);})}</div>{(f.allowedResources||[]).length===0&&resources.length>0&&<div style={{fontSize:11,color:A.terra,marginTop:6}}>⚠️ Sin recursos asignados</div>}</div>}/>
    <div style={{marginBottom:16,background:f.webVisible!==false?`${A.teal}10`:`${A.gold}10`,border:`1px solid ${f.webVisible!==false?A.teal:A.gold}33`,borderRadius:10,padding:'12px 14px'}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
        <div><div style={{fontSize:13,fontWeight:600,color:f.webVisible!==false?A.teal:A.gold}}>{f.webVisible!==false?'🌐 Visible en la web':'🔒 Fuera de carta'}</div><div style={{fontSize:11,color:A.muted,marginTop:3}}>{f.webVisible!==false?'Las clientas pueden reservarlo online':'Solo desde el panel interno'}</div></div>
        <button onClick={()=>setF(p=>({...p,webVisible:p.webVisible===false}))} style={{padding:'8px 14px',border:`2px solid ${f.webVisible!==false?A.teal:A.gold}`,borderRadius:20,background:f.webVisible!==false?`${A.teal}15`:`${A.gold}15`,color:f.webVisible!==false?A.teal:A.gold,cursor:'pointer',fontSize:12,fontWeight:700,fontFamily:'inherit',flexShrink:0}}>{f.webVisible!==false?'Ocultar':'Mostrar en web'}</button>
      </div>
    </div>
    <ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/>
  </div>);
}
function ProdF({item,D,save}){
  const[f,setF]=useState(item||{name:'',price:0,stock:0,category:'Cabello',sku:'',description:'',active:true,image:null});
  const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));
  const s=()=>{if(!f.name)return;const arr=item?(D.products||[]).map(x=>x.id===item.id?{...f,id:item.id,price:+f.price,stock:+f.stock}:x):[...(D.products||[]),{...f,id:nid(D.products||[]),price:+f.price,stock:+f.stock}];save('products',arr);};
  const uploadImg=()=>{const fi=document.createElement('input');fi.type='file';fi.accept='image/*';fi.onchange=e=>{const file=e.target.files[0];if(!file)return;if(file.size>2*1024*1024){alert('Máx 2MB');return;}const reader=new FileReader();reader.onload=ev=>setF(p=>({...p,image:ev.target.result}));reader.readAsDataURL(file);};fi.click();};
  return(<div>
    <AFld label="Imagen" ch={<div style={{display:'flex',gap:12,alignItems:'flex-start'}}><div style={{width:80,height:80,borderRadius:12,border:`2px dashed ${f.image?A.gold:A.bd}`,background:A.sf2,overflow:'hidden',flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer'}} onClick={uploadImg}>{f.image?<img src={f.image} alt="p" style={{width:'100%',height:'100%',objectFit:'cover'}}/>:<div style={{textAlign:'center',color:A.muted}}><div style={{fontSize:24}}>📷</div><div style={{fontSize:10}}>Subir</div></div>}</div><div style={{flex:1}}><ABtn ch="📷 Elegir" onClick={uploadImg} v="ghost" sz="sm" sx={{marginBottom:6}}/>{f.image&&<ABtn ch={<><X size={11}/>Quitar</>} onClick={()=>setF(p=>({...p,image:null}))} v="danger" sz="sm"/>}<div style={{fontSize:11,color:A.muted,marginTop:6}}>JPG/PNG · Máx 2MB</div></div></div>}/>
    <AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/>
    <div style={{display:'flex',gap:10}}><AFld label="Precio €" ch={<input style={inp} type="number" value={f.price} onChange={F('price')}/>}/><AFld label="Stock" ch={<input style={inp} type="number" value={f.stock} onChange={F('stock')}/>}/></div>
    <div style={{display:'flex',gap:10}}><AFld label="Categoría" ch={<select style={inp} value={f.category} onChange={F('category')}>{['Cabello','Hammam','Cuerpo','Facial'].map(c=><option key={c}>{c}</option>)}</select>}/><AFld label="SKU" ch={<input style={inp} value={f.sku} onChange={F('sku')}/>}/></div>
    <AFld label="Descripción" ch={<textarea style={{...inp,resize:'none'}} value={f.description} onChange={F('description')} rows={2}/>}/>
    <ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/>
  </div>);
}
// Buscador de clientes: por nombre, teléfono, email o notas. También permite crear un cliente nuevo al momento.
function ClientPicker({D,value,onChange}){
  const [q,setQ]=useState('');
  const [mode,setMode]=useState(value.newClient?'new':'search');
  const nq=normTxt(q).trim();
  const digits=q.replace(/\D/g,'');
  const active=nq.length>=2||digits.length>=3;
  const results=!active?[]:(D.clients||[]).filter(c=>
    normTxt(c.name).includes(nq)||normTxt(c.email).includes(nq)||normTxt(c.notes).includes(nq)||
    (digits.length>=3&&(c.phone||'').replace(/\D/g,'').includes(digits))
  ).slice(0,6);
  const chosen=value.clientId?(D.clients||[]).find(c=>c.id===+value.clientId):null;
  const nc=value.newClient||{name:'',phone:'',email:''};
  const setNew=(k,v)=>onChange({clientId:'',clientName:k==='name'?v:nc.name,newClient:{...nc,[k]:v}});
  const nd=(nc.phone||'').replace(/\D/g,'');
  const dup=mode==='new'?(D.clients||[]).find(c=>(nd.length>=6&&(c.phone||'').replace(/\D/g,'')===nd)||(nc.email&&c.email&&c.email.toLowerCase()===nc.email.trim().toLowerCase())):null;
  if(chosen)return(
    <div style={{display:'flex',alignItems:'center',gap:10,padding:'9px 12px',border:`1px solid ${ADM.gold}44`,borderRadius:10,background:`${ADM.gold}0D`}}>
      <div style={{width:32,height:32,borderRadius:'50%',background:`${ADM.gold}25`,color:ADM.gold,display:'flex',alignItems:'center',justifyContent:'center',fontWeight:700,flexShrink:0}}>{(chosen.name||'?')[0]}</div>
      <div style={{flex:1,minWidth:0}}><div style={{fontSize:13,fontWeight:600,color:ADM.text}}>{chosen.name}{(chosen.alerts||[]).some(a=>a.active)?' ⚠️':''}</div><div style={{fontSize:11,color:ADM.muted,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{[chosen.phone,chosen.email].filter(Boolean).join(' · ')||'Sin datos de contacto'}</div></div>
      <button type="button" onClick={()=>onChange({clientId:'',clientName:'',newClient:null})} style={{background:'none',border:`1px solid ${ADM.bd}`,borderRadius:7,padding:'4px 9px',color:ADM.muted,fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>Cambiar</button>
    </div>
  );
  if(mode==='new')return(
    <div style={{border:`1px solid ${ADM.teal}44`,borderRadius:10,padding:10,background:`${ADM.teal}0A`}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
        <span style={{fontSize:11,color:ADM.teal,fontWeight:700,letterSpacing:.5,textTransform:'uppercase'}}>➕ Cliente nuevo</span>
        <button type="button" onClick={()=>{setMode('search');onChange({clientId:'',clientName:'',newClient:null});}} style={{background:'none',border:'none',color:ADM.muted,fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>← Buscar existente</button>
      </div>
      <input style={{...inp,marginBottom:8}} placeholder="Nombre y apellidos *" value={nc.name} onChange={e=>setNew('name',e.target.value)}/>
      <div style={{display:'flex',gap:8}}>
        <input style={inp} placeholder="Teléfono" value={nc.phone} onChange={e=>setNew('phone',e.target.value)}/>
        <input style={inp} type="email" placeholder="Email" value={nc.email} onChange={e=>setNew('email',e.target.value)}/>
      </div>
      {dup&&<div style={{marginTop:8,fontSize:12,color:ADM.gold,background:`${ADM.gold}12`,borderRadius:8,padding:'7px 10px',display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}><span>Ya existe: <strong>{dup.name}</strong> con ese teléfono/email.</span><button type="button" onClick={()=>onChange({clientId:dup.id,clientName:dup.name,newClient:null})} style={{background:ADM.gold,border:'none',borderRadius:6,padding:'4px 9px',color:'#0A0A0A',fontWeight:700,fontSize:11,cursor:'pointer',fontFamily:'inherit'}}>Usar ese</button></div>}
    </div>
  );
  return(
    <div>
      <div style={{position:'relative'}}>
        <Search size={13} style={{position:'absolute',left:11,top:'50%',transform:'translateY(-50%)',color:ADM.muted}}/>
        <input style={{...inp,paddingLeft:32}} placeholder="Buscar por nombre, teléfono o email..." value={q} onChange={e=>setQ(e.target.value)}/>
      </div>
      {active&&<div style={{border:`1px solid ${ADM.bd}`,borderRadius:10,marginTop:6,overflow:'hidden'}}>
        {results.map(c=><div key={c.id} onClick={()=>{onChange({clientId:c.id,clientName:c.name,newClient:null});setQ('');}} style={{padding:'8px 12px',cursor:'pointer',borderBottom:`1px solid ${ADM.bd}`,background:ADM.sf2}}>
          <div style={{fontSize:13,color:ADM.text,fontWeight:600}}>{c.name}{(c.alerts||[]).some(a=>a.active)?' ⚠️':''}</div>
          <div style={{fontSize:11,color:ADM.muted}}>{[c.phone,c.email].filter(Boolean).join(' · ')||'Sin datos de contacto'}</div>
        </div>)}
        {results.length===0&&<div style={{padding:'9px 12px',fontSize:12,color:ADM.muted,background:ADM.sf2}}>Sin resultados para “{q}”.</div>}
        <div onClick={()=>{setMode('new');onChange({clientId:'',clientName:q.replace(/\d/g,'').trim(),newClient:{name:/\d/.test(q)?'':q.trim(),phone:/^[\d\s+()-]+$/.test(q.trim())?q.trim():'',email:q.includes('@')?q.trim():''}});}} style={{padding:'9px 12px',cursor:'pointer',color:ADM.teal,fontSize:12,fontWeight:700,background:`${ADM.teal}10`}}>➕ Añadir “{q.trim()}” como cliente nuevo</div>
      </div>}
      {!active&&<button type="button" onClick={()=>{setMode('new');onChange({clientId:'',clientName:'',newClient:{name:'',phone:'',email:''}});}} style={{marginTop:6,background:'none',border:'none',color:ADM.teal,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',padding:0}}>➕ Cliente nuevo</button>}
    </div>
  );
}

function ApptF({item,D,save}){
  const mkSvc=(s,variantId)=>{const vr=(s.variants||[]).find(v=>v.id===variantId)||((s.variants||[])[0]||null);return {id:s.id,name:s.name,price:vr?vr.price:s.price,duration:s.duration,variantId:vr?.id||null,variantName:vr?.name||null};};
  const empty=()=>({clientId:'',clientName:'',newClient:null,serviceId:'',serviceName:'',services:[],staffId:'',staffName:'',date:tod(),time:'10:00',duration:60,price:0,status:'pending',notes:'',source:'admin',deposito:false,deposito_monto:0});
  const initRow=it=>{
    const sv=(it.services&&it.services.length)?it.services.map(x=>({...x})):(it.serviceId?[{id:it.serviceId,name:it.serviceName,price:+it.price||0,duration:+it.duration||60,variantId:it.variantId||null,variantName:it.variantName||null}]:[]);
    return {...it,newClient:null,services:sv};
  };
  const [rows,setRows]=useState(item?[initRow(item)]:[empty()]);
  const [saved,setSaved]=useState(false);

  // recalcula nombre, precio y duración a partir de la lista de servicios
  const recompute=r=>{const sv=r.services||[];return {...r,serviceId:sv[0]?.id||'',serviceName:sv.map(x=>x.name).join(' + '),variantId:sv[0]?.variantId||null,variantName:sv[0]?.variantName||null,price:r2(sv.reduce((n,x)=>n+(+x.price||0),0)),duration:sv.reduce((n,x)=>n+(+x.duration||0),0)||60};};
  const autoRes=r=>{if(!r.date||!r.time||!r.serviceId)return r;const svc=(D.services||[]).find(s=>s.id===+r.serviceId);if(!svc)return r;const res=autoAssignResource(svc,r.date,r.time,r.duration||svc.duration,(D.appointments||[]).filter(a=>!item||a.id!==item.id),D.resources||[]);return {...r,resourceId:res?.id||null,resourceName:res?.name||null,segs:null};};
  const upd=(i,k,v)=>setRows(r=>r.map((x,j)=>j===i?{...x,[k]:v}:x));
  const updAuto=(i,k,v)=>setRows(r=>r.map((x,j)=>j===i?((k==='date'||k==='time')?autoRes({...x,[k]:v}):{...x,[k]:v}):x));
  const setClient=(i,v)=>setRows(r=>r.map((x,j)=>j===i?{...x,...v}:x));
  const addSvc=(i,id)=>{const s=(D.services||[]).find(s=>s.id===+id);if(!s)return;setRows(r=>r.map((x,j)=>j===i?autoRes(recompute({...x,services:[...(x.services||[]),mkSvc(s)]})):x));};
  const delSvc=(i,k)=>setRows(r=>r.map((x,j)=>j===i?autoRes(recompute({...x,services:(x.services||[]).filter((_,n)=>n!==k)})):x));
  const setVariant=(i,k,vid)=>setRows(r=>r.map((x,j)=>{if(j!==i)return x;const sv=(x.services||[]).map((y,n)=>{if(n!==k)return y;const s=(D.services||[]).find(s=>s.id===+y.id);return s?mkSvc(s,vid):y;});return recompute({...x,services:sv});}));
  const selSt=(i,e)=>{const s=(D.staff||[]).find(s=>s.id===+e.target.value);if(s)setRows(r=>r.map((x,j)=>j===i?{...x,staffId:s.id,staffName:s.name}:x));};
  const addRow=()=>setRows(r=>{const l=r[r.length-1]||{};return [...r,{...empty(),clientId:l.clientId||'',clientName:l.clientName||'',newClient:l.newClient||null,date:l.date||tod(),staffId:l.staffId||'',staffName:l.staffName||''}];});
  const delRow=i=>setRows(r=>r.filter((_,j)=>j!==i));
  const copiarFecha=i=>{const fecha=rows[0]?.date;if(!fecha)return;setRows(r=>r.map((x,j)=>j===i?{...x,date:fecha}:x));};

  const guardar=()=>{
    for(const r of rows){
      const hasClient=r.clientId||(r.newClient&&r.newClient.name&&r.newClient.name.trim());
      if(!hasClient||!(r.services||[]).length||!r.staffId)return alert('Cada cita necesita cliente, al menos un servicio y terapeuta.');
    }
    // Crear los clientes nuevos (una sola vez aunque salgan en varias citas)
    let clients=[...(D.clients||[])];const made={};
    const final=rows.map(r=>{
      if(r.clientId||!r.newClient)return r;
      const n=r.newClient;const key=`${(n.phone||'').replace(/\D/g,'')}|${(n.email||'').trim().toLowerCase()}|${normTxt(n.name)}`;
      if(!made[key]){const c={id:nid(clients),name:n.name.trim(),email:(n.email||'').trim(),phone:(n.phone||'').trim(),visits:0,totalSpent:0,notes:'',lastVisit:'',createdAt:tod(),documents:[],source:'admin'};made[key]=c;clients=[...clients,c];}
      return {...r,clientId:made[key].id,clientName:made[key].name};
    }).map(({newClient,...r},i)=>({...r,price:+r.price,duration:+r.duration,...((item&&i===0)?{}:{createdAt:r.createdAt||new Date().toISOString()})}));
    const base=nid(D.appointments||[]);
    let arr;
    if(item){
      const updated=(D.appointments||[]).map(a=>a.id===item.id?{...final[0],id:item.id}:a);
      const extras=final.slice(1).map((r,i)=>({...r,id:nid(updated)+i}));
      arr=[...updated,...extras];
    } else {
      arr=[...(D.appointments||[]),...final.map((r,i)=>({...r,id:base+i}))];
    }
    save('appointments',arr,Object.keys(made).length?{clients}:undefined);
    // Confirmación por email inmediata para las citas nuevas (si no, la tarea programada la envía en <10 min)
    const nuevas=arr.filter(x=>x.createdAt&&!x.noNotify&&!(D.appointments||[]).some(o=>o.id===x.id));
    if(nuevas.length)setTimeout(()=>nuevas.forEach(x=>notifyFn({action:'confirm',apptId:x.id})),2500);
    setSaved(true);
  };

  return(
    <div>
      {rows.map((f,i)=>{
        const alerts=f.clientId?((D.clients||[]).find(c=>c.id===+f.clientId)?.alerts||[]).filter(a=>a.active):[];
        return(
        <div key={i} style={{background:i%2===0?ADM.sf2:'transparent',borderRadius:10,padding:12,marginBottom:12,border:`1px solid ${ADM.bd}`,position:'relative'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10}}>
            <div style={{fontSize:12,fontWeight:700,color:ADM.gold,letterSpacing:.5}}>{item&&i===0?'EDITAR CITA':`CITA ${i+1}`}</div>
            <div style={{display:'flex',gap:6}}>
              {i>0&&rows[0].date&&<button onClick={()=>copiarFecha(i)} title="Copiar fecha de la cita 1" style={{background:'none',border:`1px solid ${ADM.bd}`,borderRadius:7,padding:'3px 8px',cursor:'pointer',color:ADM.muted,fontSize:10,fontFamily:'inherit'}}>Copiar fecha</button>}
              {rows.length>1&&<button onClick={()=>delRow(i)} style={{background:'none',border:`1px solid ${ADM.terra}44`,borderRadius:7,padding:'3px 8px',cursor:'pointer',color:ADM.terra,fontSize:11,fontFamily:'inherit'}}>✕ Eliminar</button>}
            </div>
          </div>

          <AFld label="Cliente" ch={<ClientPicker D={D} value={{clientId:f.clientId,clientName:f.clientName,newClient:f.newClient}} onChange={v=>setClient(i,v)}/>}/>
          {alerts.length>0&&<div style={{marginBottom:10}}>{alerts.map(a=>{const t=ALERT_TYPES[a.type]||ALERT_TYPES.nota;return(<div key={a.id} style={{display:'flex',alignItems:'center',gap:8,padding:'8px 12px',borderRadius:8,background:`${t.color}18`,border:`1px solid ${t.color}55`,marginBottom:5}}><span style={{fontSize:15}}>{t.label.split(' ')[0]}</span><span style={{fontSize:12,fontWeight:700,color:t.color}}>{a.text}</span></div>);})}</div>}

          <AFld label={`Servicios${(f.services||[]).length>1?` (${f.services.length})`:''}`} ch={<div>
            {(f.services||[]).map((sv,k)=>{
              const svc=(D.services||[]).find(s=>s.id===+sv.id);const variants=svc?.variants||[];
              return(<div key={k} style={{border:`1px solid ${ADM.bd}`,borderRadius:9,padding:'8px 10px',marginBottom:6,background:ADM.sf}}>
                <div style={{display:'flex',alignItems:'center',gap:8}}>
                  <div style={{flex:1,minWidth:0}}><div style={{fontSize:13,color:ADM.text,fontWeight:600}}>{sv.name}</div><div style={{fontSize:11,color:ADM.muted}}>{sv.duration} min</div></div>
                  <span style={{fontSize:13,color:ADM.gold,fontWeight:700}}>{fmt(sv.price)}</span>
                  <button type="button" onClick={()=>delSvc(i,k)} title="Quitar servicio" style={{background:'none',border:`1px solid ${ADM.terra}44`,borderRadius:6,padding:'3px 6px',cursor:'pointer',color:ADM.terra,display:'flex'}}><X size={11}/></button>
                </div>
                {variants.length>0&&<div style={{display:'flex',gap:5,flexWrap:'wrap',marginTop:7}}>{variants.map(v=>(<button type="button" key={v.id} onClick={()=>setVariant(i,k,v.id)} style={{padding:'4px 10px',border:`1.5px solid ${sv.variantId===v.id?ADM.gold:ADM.bd}`,borderRadius:16,background:sv.variantId===v.id?`${ADM.gold}15`:'transparent',color:sv.variantId===v.id?ADM.gold:ADM.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{v.name} — {fmt(v.price)}</button>))}</div>}
              </div>);
            })}
            <select style={inp} value="" onChange={e=>{if(e.target.value)addSvc(i,e.target.value);}}>
              <option value="">{(f.services||[]).length?'➕ Añadir otro servicio...':'Seleccionar servicio...'}</option>
              {(D.services||[]).filter(x=>x.active).map(x=><option key={x.id} value={x.id}>{x.name} — {fmt(x.price)}</option>)}
            </select>
          </div>}/>
          {f.resourceId&&<div style={{background:ADM.sf2,borderRadius:8,padding:'8px 12px',marginBottom:10,display:'flex',alignItems:'center',gap:8,border:`1px solid ${ADM.gold}33`}}><span>🛏</span><div><div style={{fontSize:12,fontWeight:600,color:ADM.gold}}>{f.resourceName}</div><div style={{fontSize:10,color:ADM.muted}}>Asignado automáticamente</div></div></div>}
          <AFld label="Terapeuta" ch={<select style={inp} onChange={e=>selSt(i,e)} value={f.staffId}><option value="">Seleccionar terapeuta...</option>{(D.staff||[]).filter(x=>x.active||x.id===f.staffId).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>}/>

          <div style={{display:'flex',gap:10}}>
            <AFld label="Fecha" ch={<input style={inp} type="date" value={f.date} onChange={e=>updAuto(i,'date',e.target.value)}/>}/>
            <AFld label="Hora" ch={<input style={inp} type="time" value={f.time} onChange={e=>updAuto(i,'time',e.target.value)}/>}/>
          </div>
          <div style={{display:'flex',gap:10}}>
            <AFld label="Duración (min)" ch={<input style={inp} type="number" value={f.duration} onChange={e=>upd(i,'duration',e.target.value)} min="15" step="5"/>}/>
            <AFld label="Precio € (total)" ch={<input style={inp} type="number" value={f.price} onChange={e=>upd(i,'price',e.target.value)}/>}/>
          </div>
          <AFld label="Estado" ch={<select style={inp} value={f.status} onChange={e=>upd(i,'status',e.target.value)}>{Object.entries(SL).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>}/>

          {f.depositRequired&&<div style={{fontSize:12,color:ADM.gold,background:`${ADM.gold}10`,borderRadius:8,padding:'8px 10px',marginBottom:10}}>☀️ Cita de domingo — señal del 50% pedida: <strong>{fmt(f.deposito_monto)}</strong>{f.depositMethod?` · ${DEP_LABEL[f.depositMethod]||f.depositMethod}`:''}</div>}
          <div style={{display:'flex',gap:10}}>
            <AFld label="Anticipo / señal cobrada" ch={<div style={{display:'flex',alignItems:'center',gap:8,paddingTop:6}}><label style={{display:'flex',alignItems:'center',gap:6,cursor:'pointer',fontSize:13,color:ADM.text}}><input type="checkbox" checked={f.deposito||false} onChange={e=>upd(i,'deposito',e.target.checked)} style={{width:16,height:16,accentColor:ADM.gold}}/>Sí, cobrada</label></div>}/>
            {f.deposito&&<AFld label="Importe anticipo €" ch={<input style={inp} type="number" value={f.deposito_monto||''} onChange={e=>upd(i,'deposito_monto',e.target.value)} min="0" placeholder="0"/>}/>}
          </div>
          {f.deposito&&<div style={{fontSize:11,color:ADM.muted,marginTop:-6,marginBottom:10}}>Al cerrar la cita se descuenta este anticipo: no se cobra dos veces.</div>}
          <AFld label="Notas" ch={<textarea style={{...inp,resize:'none'}} value={f.notes} onChange={e=>upd(i,'notes',e.target.value)} rows={2} placeholder="Observaciones, peticiones especiales..."/>}/>
          <label style={{display:'flex',alignItems:'center',gap:8,fontSize:12,color:ADM.muted,cursor:'pointer'}}><input type="checkbox" checked={!f.noNotify} onChange={e=>upd(i,'noNotify',!e.target.checked)}/>✉️ Enviar confirmación y recordatorio por email (si la clienta tiene email)</label>
        </div>);
      })}

        <button onClick={addRow} style={{width:'100%',padding:'10px',border:`2px dashed ${ADM.gold}55`,borderRadius:10,background:`${ADM.gold}08`,color:ADM.gold,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',marginBottom:14,display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
          <Plus size={14}/> Añadir otra cita (otro día u otra hora)
        </button>

      <div style={{background:`${ADM.gold}10`,border:`1px solid ${ADM.gold}25`,borderRadius:10,padding:'10px 14px',marginBottom:14}}>
        <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:ADM.muted,marginBottom:3}}>
          <span>{rows.length} cita{rows.length!==1?'s':''} a guardar</span>
          <span style={{color:ADM.gold,fontWeight:700}}>{fmt(rows.reduce((s,r)=>s+(+r.price||0),0))} total</span>
        </div>
      </div>

      <ABtn ch={saved?<><Check size={13}/>¡Guardado!</>:<><Check size={13}/>{item?(rows.length>1?`Guardar cambios y ${rows.length-1} cita${rows.length>2?'s':''} nueva${rows.length>2?'s':''}`:'Guardar cambios'):(rows.length>1?`Guardar ${rows.length} citas`:'Guardar Cita')}</>} onClick={guardar} v={saved?'success':'primary'} sx={{width:'100%',justifyContent:'center'}}/>
    </div>
  );
}
function ClientF({item,D,save}){const[f,setF]=useState(item||{name:'',email:'',phone:'',visits:0,totalSpent:0,notes:'',lastVisit:'',createdAt:tod()});const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));const s=()=>{if(!f.name)return;const arr=item?(D.clients||[]).map(c=>c.id===item.id?{...f,id:item.id}:c):[...(D.clients||[]),{...f,id:nid(D.clients||[])}];save('clients',arr);};return(<div><AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/><div style={{display:'flex',gap:10}}><AFld label="Email" ch={<input style={inp} type="email" value={f.email} onChange={F('email')}/>}/><AFld label="Teléfono" ch={<input style={inp} value={f.phone} onChange={F('phone')}/>}/></div><AFld label="¿Dónde nos conoció?" ch={<select style={inp} value={f.heardFrom||''} onChange={F('heardFrom')}><option value="">— Sin indicar —</option>{HEARD_OPTS.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>}/>{f.heardFrom==='otro'&&<AFld label="Detalle" ch={<input style={inp} value={f.heardFromOther||''} onChange={F('heardFromOther')}/>}/>}<AFld label="Notas/Alergias" ch={<textarea style={{...inp,resize:'none'}} value={f.notes} onChange={F('notes')} rows={2}/>}/><ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/></div>);}
function InvF({item,D,save}){const[f,setF]=useState(item||{name:'',category:'Materia Prima',quantity:0,minQuantity:5,unit:'uds',cost:0,supplierId:null});const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));const s=()=>{if(!f.name)return;const e={...f,quantity:+f.quantity,minQuantity:+f.minQuantity,cost:+f.cost};const arr=item?(D.inventory||[]).map(i=>i.id===item.id?{...e,id:item.id}:i):[...(D.inventory||[]),{...e,id:nid(D.inventory||[])}];save('inventory',arr);};return(<div><AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/><div style={{display:'flex',gap:10}}><AFld label="Categoría" ch={<select style={inp} value={f.category} onChange={F('category')}>{['Materia Prima','Consumibles','Equipamiento','Otros'].map(c=><option key={c}>{c}</option>)}</select>}/><AFld label="Unidad" ch={<input style={inp} value={f.unit} onChange={F('unit')}/>}/></div><div style={{display:'flex',gap:10}}><AFld label="Cantidad" ch={<input style={inp} type="number" value={f.quantity} onChange={F('quantity')}/>}/><AFld label="Mínimo" ch={<input style={inp} type="number" value={f.minQuantity} onChange={F('minQuantity')}/>}/><AFld label="Coste/ud" ch={<input style={inp} type="number" value={f.cost} onChange={F('cost')}/>}/></div><AFld label="Proveedor" ch={<select style={inp} value={f.supplierId||''} onChange={e=>setF(p=>({...p,supplierId:+e.target.value||null}))}><option value="">Sin proveedor</option>{(D.suppliers||[]).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>}/><ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/></div>);}
function SuppF({item,D,save}){const[f,setF]=useState(item||{name:'',contact:'',email:'',phone:'',products:'',paymentTerms:'30 días',notes:''});const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));const s=()=>{if(!f.name)return;const arr=item?(D.suppliers||[]).map(x=>x.id===item.id?{...f,id:item.id}:x):[...(D.suppliers||[]),{...f,id:nid(D.suppliers||[])}];save('suppliers',arr);};return(<div><AFld label="Empresa" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/><div style={{display:'flex',gap:10}}><AFld label="Contacto" ch={<input style={inp} value={f.contact} onChange={F('contact')}/>}/><AFld label="Teléfono" ch={<input style={inp} value={f.phone} onChange={F('phone')}/>}/></div><AFld label="Email" ch={<input style={inp} type="email" value={f.email} onChange={F('email')}/>}/><div style={{display:'flex',gap:10}}><AFld label="Productos" ch={<input style={inp} value={f.products} onChange={F('products')}/>}/><AFld label="Pago" ch={<input style={inp} value={f.paymentTerms} onChange={F('paymentTerms')}/>}/></div><AFld label="Notas" ch={<textarea style={{...inp,resize:'none'}} value={f.notes} onChange={F('notes')} rows={2}/>}/><ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/></div>);}
function StaffF({item,D,save}){
  const DEFAULT_SCHED={0:{active:false,start:'10:00',end:'21:00'},1:{active:true,start:'10:00',end:'21:00'},2:{active:true,start:'10:00',end:'21:00'},3:{active:true,start:'10:00',end:'21:00'},4:{active:true,start:'10:00',end:'21:00'},5:{active:true,start:'10:00',end:'21:00'},6:{active:true,start:'10:00',end:'14:00'}};
  const [f,setF]=useState(item||{name:'',role:'',email:'',phone:'',schedule:'L-V 10-21h',active:true,commission:10,weeklySchedule:DEFAULT_SCHED,assignedServices:[]});
  const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));
  const DAYS=['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];
  const updDay=(d,k,v)=>setF(p=>({...p,weeklySchedule:{...(p.weeklySchedule||DEFAULT_SCHED),[d]:{...(p.weeklySchedule?.[d]||{active:true,start:'10:00',end:'21:00'}),[k]:v}}}));
  const toggleSvc=id=>setF(p=>({...p,assignedServices:(p.assignedServices||[]).includes(id)?(p.assignedServices||[]).filter(x=>x!==id):[...(p.assignedServices||[]),id]}));
  const s=()=>{if(!f.name)return;const arr=item?(D.staff||[]).map(x=>x.id===item.id?{...f,id:item.id,commission:+f.commission}:x):[...(D.staff||[]),{...f,id:nid(D.staff||[]),commission:+f.commission}];save('staff',arr);};
  const sched=f.weeklySchedule||DEFAULT_SCHED;
  return(<div>
    <AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')}/>}/>
    <AFld label="Rol" ch={<input style={inp} value={f.role} onChange={F('role')}/>}/>
    <div style={{display:'flex',gap:10}}><AFld label="Email" ch={<input style={inp} type="email" value={f.email} onChange={F('email')}/>}/><AFld label="Teléfono" ch={<input style={inp} value={f.phone} onChange={F('phone')}/>}/></div>
    <div style={{display:'flex',gap:10}}><AFld label="Comisión %" ch={<input style={inp} type="number" value={f.commission} onChange={F('commission')} min="0" max="50"/>}/></div>
    <div style={{marginBottom:14}}>
      <label style={{fontSize:11,color:A.muted,display:'block',marginBottom:8,letterSpacing:.5,textTransform:'uppercase'}}>📅 Horario semanal</label>
      <div style={{border:`1px solid ${A.bd}`,borderRadius:10,overflow:'hidden'}}>
        {DAYS.map((day,d)=>{const ds=sched[d]||{active:false,start:'10:00',end:'21:00'};return(
          <div key={d} style={{display:'flex',alignItems:'center',gap:10,padding:'9px 12px',borderBottom:d<6?`1px solid ${A.bd}`:'none',background:ds.active?'transparent':A.sf2}}>
            <label style={{display:'flex',alignItems:'center',gap:6,cursor:'pointer',minWidth:42}}>
              <input type="checkbox" checked={ds.active} onChange={e=>updDay(d,'active',e.target.checked)} style={{width:15,height:15,accentColor:A.gold}}/>
              <span style={{fontSize:12,fontWeight:600,color:ds.active?A.text:A.muted}}>{day}</span>
            </label>
            {ds.active?(
              <div style={{display:'flex',alignItems:'center',gap:6,flex:1}}>
                <input type="time" value={ds.start} onChange={e=>updDay(d,'start',e.target.value)} style={{...inp,width:'auto',flex:1,padding:'4px 8px',fontSize:12}}/>
                <span style={{fontSize:11,color:A.muted}}>–</span>
                <input type="time" value={ds.end} onChange={e=>updDay(d,'end',e.target.value)} style={{...inp,width:'auto',flex:1,padding:'4px 8px',fontSize:12}}/>
              </div>
            ):(
              <span style={{fontSize:11,color:A.muted,flex:1}}>No trabaja</span>
            )}
          </div>
        );})}
      </div>
    </div>
    <div style={{marginBottom:14}}>
      <label style={{fontSize:11,color:A.muted,display:'block',marginBottom:6,letterSpacing:.5,textTransform:'uppercase'}}>✨ Servicios que puede realizar</label>
      <div style={{fontSize:11,color:A.muted,marginBottom:8}}>Sin selección → disponible para todos los servicios.</div>
      <div style={{display:'flex',flexWrap:'wrap',gap:6}}>
        {(D.services||[]).filter(sv=>sv.active).map(sv=>{const sel=(f.assignedServices||[]).includes(sv.id);return(
          <button key={sv.id} onClick={()=>toggleSvc(sv.id)} style={{padding:'6px 12px',border:`2px solid ${sel?A.gold:A.bd}`,borderRadius:20,background:sel?`${A.gold}15`:'transparent',color:sel?A.gold:A.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:5}}>
            {sel&&<Check size={10}/>}{sv.name}
          </button>
        );})}
      </div>
      {(f.assignedServices||[]).length===0&&<div style={{fontSize:11,color:A.gold,marginTop:6}}>Sin restricción — disponible para todos los servicios</div>}
    </div>
    <ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/>
  </div>);
}
function TxF({item,D,save}){const[f,setF]=useState(item||{date:tod(),type:'income',category:'Servicios',description:'',amount:0,method:'tarjeta'});const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));const CATS={income:['Servicios','Productos','Otros ingresos'],expense:['Proveedores','Personal','Gastos fijos','Marketing','Otros']};const s=()=>{if(!f.description||!f.amount)return;const arr=item?(D.transactions||[]).map(t=>t.id===item.id?{...f,id:item.id,amount:+f.amount}:t):[...(D.transactions||[]),{...f,id:nid(D.transactions||[]),amount:+f.amount}];save('transactions',arr);};return(<div><div style={{display:'flex',gap:10}}><AFld label="Tipo" ch={<select style={inp} value={f.type} onChange={F('type')}><option value="income">Ingreso</option><option value="expense">Gasto</option></select>}/><AFld label="Fecha" ch={<input style={inp} type="date" value={f.date} onChange={F('date')}/>}/></div><div style={{display:'flex',gap:10}}><AFld label="Categoría" ch={<select style={inp} value={f.category} onChange={F('category')}>{(CATS[f.type]||[]).map(c=><option key={c}>{c}</option>)}</select>}/><AFld label="Método" ch={<select style={inp} value={f.method} onChange={F('method')}>{['tarjeta','efectivo','bizum','transferencia','domiciliación'].map(m=><option key={m}>{m}</option>)}</select>}/></div><AFld label="Descripción" ch={<input style={inp} value={f.description} onChange={F('description')}/>}/><AFld label="Importe €" ch={<input style={inp} type="number" value={f.amount} onChange={F('amount')}/>}/><ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/></div>);}

// ═══════════════════════════════════════════════════════════════════════════════
// PANTALLA LOGIN ADMIN
// ═══════════════════════════════════════════════════════════════════════════════
// Botón para instalar el panel como app (solo sale si el navegador lo permite y aún no está instalado)
function InstallPanelButton(){
  const [ev,setEv]=useState(()=>window.__panelInstall||null);
  useEffect(()=>{
    const on=()=>setEv(window.__panelInstall||null);
    const off=()=>{window.__panelInstall=null;setEv(null);};
    on();
    window.addEventListener('panel-install',on);
    window.addEventListener('appinstalled',off);
    return()=>{window.removeEventListener('panel-install',on);window.removeEventListener('appinstalled',off);};
  },[]);
  if(!ev)return null;
  const install=async()=>{ev.prompt();await ev.userChoice;window.__panelInstall=null;setEv(null);};
  return <button onClick={install} style={{width:'100%',background:'transparent',border:`1px solid ${ADM.gold}`,borderRadius:12,padding:'11px',color:ADM.gold,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:"'Nunito',sans-serif",marginTop:6}}>Instalar en este dispositivo</button>;
}

function LoginScreen({onLogin, onCancel}) {
  const [pass, setPass] = useState('');
  const [err, setErr] = useState(false);
  const try_ = () => { if(pass===ADMIN_PASS){onLogin();}else{setErr(true);setTimeout(()=>setErr(false),1500);} };
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.85)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(8px)'}}>
      <div style={{background:ADM.sf,border:`1px solid ${ADM.bd}`,borderRadius:20,padding:36,width:340,textAlign:'center'}}>
        <div style={{width:56,height:56,borderRadius:'50%',background:`${ADM.gold}18`,display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 18px'}}><Lock size={24} style={{color:ADM.gold}}/></div>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:ADM.text,marginBottom:6}}>Panel de Gestión</div>
        <div style={{fontSize:13,color:ADM.muted,marginBottom:24}}>Introduce la contraseña para acceder</div>
        <input type="password" value={pass} onChange={e=>setPass(e.target.value)} onKeyDown={e=>e.key==='Enter'&&try_()} placeholder="Contraseña" autoFocus style={{width:'100%',padding:'12px 14px',background:ADM.sf2,border:`2px solid ${err?ADM.terra:pass?ADM.gold:ADM.bd}`,borderRadius:12,color:ADM.text,fontSize:15,fontFamily:"'Nunito',sans-serif",outline:'none',textAlign:'center',letterSpacing:3,marginBottom:10,transition:'border-color .2s'}}/>
        {err&&<div style={{fontSize:12,color:ADM.terra,marginBottom:10}}>Contraseña incorrecta</div>}
        <button onClick={try_} style={{width:'100%',background:ADM.gold,color:'#0A0A0A',border:'none',borderRadius:12,padding:'12px',fontSize:14,fontWeight:700,cursor:'pointer',fontFamily:'inherit',marginBottom:10}}>Entrar</button>
        {onCancel?<button onClick={onCancel} style={{background:'none',border:'none',color:ADM.muted,fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>Cancelar</button>:<InstallPanelButton/>}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
// RECURSOS — cabinas, sillas, zonas
// ═══════════════════════════════════════════════════════════════════════════════
function AdminRecursos({D,commit,setModal,ask}){
  const types=['cabina','silla','zona','otro'];
  const typeLabel={cabina:'🛏 Cabina',silla:'💺 Silla',zona:'🌿 Zona',otro:'📦 Otro'};
  const del=id=>ask(()=>commit({...D,resources:(D.resources||[]).filter(r=>r.id!==id)}),'¿Eliminar este recurso?');
  const toggle=id=>commit({...D,resources:(D.resources||[]).map(r=>r.id===id?{...r,active:!r.active}:r)});
  const grouped=types.reduce((acc,t)=>{acc[t]=(D.resources||[]).filter(r=>r.type===t);return acc;},{});
  return(
    <div>
      <AHead title="Recursos & Espacios" action={<ABtn ch={<><Plus size={13}/>Nuevo recurso</>} onClick={()=>setModal({entity:'resources',item:null})}/>}/>
      <div style={{display:'flex',gap:10,marginBottom:20,flexWrap:'wrap'}}>
        {types.map(t=>{const rs=grouped[t];if(!rs.length)return null;return(
          <div key={t} style={{fontSize:12,background:A.sf2,padding:'6px 12px',borderRadius:20,color:A.muted}}>{typeLabel[t]}: <strong style={{color:A.text}}>{rs.filter(r=>r.active).length}/{rs.length} activos</strong></div>
        );})}
      </div>
      {types.map(t=>{
        const rs=grouped[t];if(!rs.length)return null;
        return(
          <div key={t} style={{marginBottom:24}}>
            <div style={{fontSize:10,color:A.gold,letterSpacing:2,marginBottom:12,textTransform:'uppercase'}}>{typeLabel[t]}</div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(220px,1fr))',gap:12}}>
              {rs.map(r=>(
                <ABox key={r.id} sx={{opacity:r.active?1:0.5,borderTop:`3px solid ${r.color||A.gold}`}} ch={<>
                  <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:8}}>
                    <div>
                      <div style={{fontWeight:600,fontSize:14,color:A.text}}>{r.name}</div>
                      <div style={{fontSize:11,color:A.muted,marginTop:3}}>{r.description}</div>
                    </div>
                    <div style={{display:'flex',gap:4}}>
                      <ABtn sz="sm" v="ghost" ch={<Edit2 size={10}/>} onClick={()=>setModal({entity:'resources',item:r})}/>
                      <ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>del(r.id)}/>
                    </div>
                  </div>
                  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginTop:10}}>
                    <span style={{fontSize:11,background:r.active?`${A.teal}15`:`${A.terra}15`,color:r.active?A.teal:A.terra,padding:'3px 10px',borderRadius:20,fontWeight:600}}>{r.active?'Disponible':'Inactivo'}</span>
                    <ABtn sz="sm" v={r.active?'secondary':'ghost'} ch={r.active?'Desactivar':'Activar'} onClick={()=>toggle(r.id)}/>
                  </div>
                </>}/>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
function ResourceF({item,D,save}){
  const[f,setF]=useState(item||{name:'',type:'cabina',description:'',active:true,color:'#2A7A6F',capacity:1});
  const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));
  const s=()=>{if(!f.name)return;const arr=item?(D.resources||[]).map(x=>x.id===item.id?{...f,id:item.id}:x):[...(D.resources||[]),{...f,id:nid(D.resources||[])}];save('resources',arr);};
  const COLORS=['#2A7A6F','#C9A96E','#C4622D','#9B7FD4','#5B9BD4','#E07B54','#6BAA75'];
  return(<div>
    <AFld label="Nombre" ch={<input style={inp} value={f.name} onChange={F('name')} placeholder="Ej. Cabina VIP"/>}/>
    <AFld label="Tipo" ch={<select style={inp} value={f.type} onChange={F('type')}>{[['cabina','Cabina'],['silla','Silla'],['zona','Zona'],['otro','Otro']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>}/>
    <AFld label="Descripción" ch={<input style={inp} value={f.description} onChange={F('description')} placeholder="Uso o características"/>}/>
    <AFld label="🧹 Minutos de limpieza tras cada uso" ch={<div><input style={inp} type="number" min="0" max="120" step="5" value={f.cleanMin||0} onChange={e=>setF(p=>({...p,cleanMin:Math.max(0,Math.min(120,parseInt(e.target.value)||0))}))}/><div style={{fontSize:11,color:A.muted,marginTop:4,lineHeight:1.5}}>La web deja este margen libre después de cada reserva en este espacio.</div></div>}/>
    <AFld label="👥 Personas que caben a la vez (pareja / grupo)" ch={<div><input style={inp} type="number" min="1" max="12" value={f.capacity||1} onChange={e=>setF(p=>({...p,capacity:Math.max(1,Math.min(12,parseInt(e.target.value)||1))}))}/><div style={{fontSize:11,color:A.muted,marginTop:4,lineHeight:1.5}}>Una reserva ocupa el espacio entero: dos desconocidos nunca coinciden. Pon 1 si solo puede entrar una persona; 2 o más si una pareja o grupo puede compartirlo (ej. hammam).</div></div>}/>
    <AFld label="Color identificador" ch={<div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{COLORS.map(c=><button key={c} onClick={()=>setF(p=>({...p,color:c}))} style={{width:28,height:28,borderRadius:'50%',background:c,border:`3px solid ${f.color===c?A.text:'transparent'}`,cursor:'pointer'}}/> )}</div>}/>
    <ABtn ch={<><Check size={13}/>Guardar</>} onClick={s} sx={{width:'100%',justifyContent:'center'}}/>
  </div>);
}

// ═══════════════════════════════════════════════════════════════════════════════
// ARQUEO / CIERRE DE CAJA
// ═══════════════════════════════════════════════════════════════════════════════

function AperturaModal({D,commit,onClose}){
  const t=tod();
  const hora=new Date().toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'});
  const [fondos,setFondos]=useState({efectivo:'50',tarjeta:'0',bizum:'0',transferencia:'0'});
  const [nota,setNota]=useState('');
  const setF=k=>e=>setFondos(p=>({...p,[k]:e.target.value}));
  const total=Object.values(fondos).reduce((s,v)=>s+(parseFloat(v)||0),0);
  const MROWS=[['💵','Efectivo','efectivo'],['💳','Tarjeta','tarjeta'],['📱','Bizum','bizum'],['🏦','Transferencia','transferencia']];
  const abrir=()=>{
    const ap={id:nid(D.aperturas||[]),fecha:t,hora,ts:Date.now(),
      fondos:{efectivo:parseFloat(fondos.efectivo)||0,tarjeta:parseFloat(fondos.tarjeta)||0,bizum:parseFloat(fondos.bizum)||0,transferencia:parseFloat(fondos.transferencia)||0},
      fondoTotal:total,nota:nota.trim()};
    commit({...D,aperturas:[...(D.aperturas||[]),ap]});
    onClose();
  };
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.85)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)'}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:20,padding:28,width:500,maxHeight:'90vh',overflowY:'auto'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:20}}>
          <div><div style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:A.text}}>🔓 Apertura de Caja</div><div style={{fontSize:12,color:A.muted,marginTop:3}}>{new Date().toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})} · {hora}</div></div>
          <button onClick={onClose} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={18}/></button>
        </div>
        <div style={{fontSize:12,color:A.muted,marginBottom:14}}>Registra el saldo al iniciar el turno.</div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 140px',gap:12,padding:'6px 0',marginBottom:4}}>
          <div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase'}}>Método</div>
          <div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',textAlign:'center'}}>Saldo</div>
        </div>
        {MROWS.map(([ico,label,key])=>(
          <div key={key} style={{display:'grid',gridTemplateColumns:'1fr 140px',gap:12,alignItems:'center',padding:'10px 0',borderBottom:`1px solid ${A.bd}`}}>
            <div style={{fontSize:13,color:A.text,display:'flex',alignItems:'center',gap:8}}><span style={{fontSize:18}}>{ico}</span>{label}</div>
            <div style={{display:'flex',alignItems:'center',gap:6}}>
              <input type="number" value={fondos[key]} onChange={setF(key)} min="0" style={{...inp,textAlign:'right',padding:'7px 10px',fontSize:14}}/>
              <span style={{fontSize:12,color:A.muted,flexShrink:0}}>€</span>
            </div>
          </div>
        ))}
        <div style={{background:`${A.gold}10`,border:`1px solid ${A.gold}25`,borderRadius:10,padding:'12px 16px',margin:'16px 0',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <span style={{fontSize:13,color:A.muted}}>Saldo total</span>
          <span style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:A.gold,fontWeight:700}}>{fmt(total)}</span>
        </div>
        <AFld label="Notas (opcional)" ch={<input style={inp} value={nota} onChange={e=>setNota(e.target.value)} placeholder="Ej. Turno mañana · Amina"/>}/>
        <div style={{display:'flex',gap:10,marginTop:6}}>
          <ABtn ch="Cancelar" onClick={onClose} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
          <ABtn ch={<><Check size={14}/>Abrir Caja</>} onClick={abrir} sx={{flex:2,justifyContent:'center'}}/>
        </div>
      </div>
    </div>
  );
}

function ArqueoModal({D,commit,onClose}){
  const t=tod();

// Apertura de hoy
const aperturaHoy=(D.aperturas||[])
  .filter(a=>a.fecha===t)
  .sort((a,b)=>(b.ts||0)-(a.ts||0))[0]||null;

const fondoInicial=aperturaHoy?.fondos?.efectivo||0;

// Movimientos de hoy
const txsHoy=(D.transactions||[])
  .filter(x=>x.date===t&&x.type==='income');

const gastosHoy=(D.transactions||[])
  .filter(x=>x.date===t&&x.type==='expense');
  const totalGastos=gastosHoy.reduce(
  (s,x)=>s+(Number(x.amount)||0),
  0
);

// INGRESOS separados por método
const byMethod={
  tarjeta:0,
  efectivo:0,
  bizum:0,
  transferencia:0,
  otro:0
};

txsHoy.forEach(tx=>{
  const k=byMethod.hasOwnProperty(tx.method)?tx.method:'otro';
  byMethod[k]+=Number(tx.amount)||0;
});

// GASTOS separados por método
const gastosByMethod={
  tarjeta:0,
  efectivo:0,
  bizum:0,
  transferencia:0,
  otro:0
};

gastosHoy.forEach(g=>{
  const k=gastosByMethod.hasOwnProperty(g.method)?g.method:'otro';
  gastosByMethod[k]+=Number(g.amount)||0;
});

// EFECTIVO REAL ESPERADO EN CAJA
const efectivoSistema=
  fondoInicial+
  byMethod.efectivo-
  gastosByMethod.efectivo;

// Totales de los métodos no físicos
const totalSistema=
  byMethod.tarjeta+
  byMethod.efectivo+
  byMethod.bizum+
  byMethod.transferencia+
  byMethod.otro-
  (
    gastosByMethod.tarjeta+
    gastosByMethod.efectivo+
    gastosByMethod.bizum+
    gastosByMethod.transferencia+
    gastosByMethod.otro
  );

// Lo que se introduce manualmente al hacer el arqueo
const [conteo,setConteo]=useState({
  tarjeta:byMethod.tarjeta.toFixed(2),
  efectivo:efectivoSistema.toFixed(2),
  bizum:byMethod.bizum.toFixed(2),
  transferencia:byMethod.transferencia.toFixed(2)
});

const [notas,setNotas]=useState('');

const totalContado=Object.values(conteo)
  .reduce((s,v)=>s+(parseFloat(v)||0),0);

const diferencia=
  Math.round(((parseFloat(conteo.efectivo)||0)-efectivoSistema)*100)/100;

  const cerrar=()=>{
  const cierre={
    id:nid(D.cierres||[]),
    fecha:t,
    hora:new Date().toLocaleTimeString('es-ES',{
      hour:'2-digit',
      minute:'2-digit'
    }),
    ts:Date.now(),

    // Fondo con el que se abrió la caja
    fondoInicial,

    // Ingresos separados
    sistema:byMethod,

    // Gastos separados
    gastos:gastosByMethod,

    // Dinero esperado físicamente en caja
    efectivoSistema,

    // Dinero contado físicamente
    efectivoContado:+conteo.efectivo||0,

    // Diferencia real de caja
    diferenciaEfectivo:diferencia,

    // Se mantienen estos datos para compatibilidad
    contado:{
      tarjeta:+conteo.tarjeta||0,
      efectivo:+conteo.efectivo||0,
      bizum:+conteo.bizum||0,
      transferencia:+conteo.transferencia||0
    },

    totalSistema,
    totalContado,
    diferencia,
    notas,
    transacciones:txsHoy.length
  };

  commit({
    ...D,
    cierres:[...(D.cierres||[]),cierre]
  });

  onClose();
    };

  const MROW=(label,ico,method)=>(
    <div style={{display:'grid',gridTemplateColumns:'1fr 120px 120px',gap:12,alignItems:'center',padding:'10px 0',borderBottom:`1px solid ${A.bd}`}}>
      <div style={{fontSize:13,color:A.text,display:'flex',alignItems:'center',gap:7}}><span style={{fontSize:16}}>{ico}</span>{label}</div>
      <div style={{textAlign:'right',fontSize:13,color:A.gold,fontWeight:700}}>{fmt(byMethod[method]||0)}</div>
      <div><input type="number" value={conteo[method]} onChange={e=>setConteo(p=>({...p,[method]:e.target.value}))} style={{...inp,textAlign:'right',padding:'6px 8px'}}/></div>
    </div>
  );

  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.85)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)'}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:20,padding:28,width:540,maxHeight:'90vh',overflowY:'auto'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:20}}>
          <div>
            <div style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:A.text}}>Arqueo de Caja</div>
            <div style={{fontSize:12,color:A.muted,marginTop:3}}>{new Date().toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</div>
          </div>
        <button onClick={onClose} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={18}/></button>
        </div>

        {/* Servicio(s) */}

        <div style={{background:A.sf2,borderRadius:10,padding:'10px 14px',marginBottom:18,display:'flex',gap:20,flexWrap:'wrap'}}>
         <div style={{fontSize:12,color:A.muted}}>Transacciones hoy: <strong style={{color:A.text}}>{txsHoy.length}</strong></div>
          <div style={{fontSize:12,color:A.muted}}>Total ingresos: <strong style={{color:A.gold}}>{fmt(Object.values(byMethod).reduce((a,b)=>a+b,0))}</strong></div>
          {totalGastos>0&&<div style={{fontSize:12,color:A.muted}}>Gastos restados: <strong style={{color:A.terra}}>-{fmt(totalGastos)}</strong></div>}
          <div style={{fontSize:12,color:A.muted}}>Total sistema: <strong style={{color:A.gold}}>{fmt(totalSistema)}</strong></div>
        </div>

        <div style={{marginBottom:6}}>
          <div style={{display:'grid',gridTemplateColumns:'1fr 120px 120px',gap:12,padding:'6px 0',marginBottom:4}}>
            <div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase'}}>Método</div>
            <div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',textAlign:'right'}}>Sistema</div>
            <div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',textAlign:'center'}}>Contado</div>
          </div>
          {MROW('Tarjeta bancaria','💳','tarjeta')}
          {MROW('Efectivo','💵','efectivo')}
          {MROW('Bizum','📱','bizum')}
          {MROW('Transferencia','🏦','transferencia')}
        </div>

        <div style={{background:diferencia===0?`${A.teal}15`:diferencia>0?`${A.gold}15`:`${A.terra}15`,border:`1px solid ${diferencia===0?A.teal:diferencia>0?A.gold:A.terra}40`,borderRadius:10,padding:'12px 16px',margin:'16px 0'}}>
          <div style={{display:'flex',justifyContent:'space-between',marginBottom:6}}>
            <span style={{fontSize:13,color:A.muted}}>Total sistema</span>
            <span style={{fontSize:13,color:A.text,fontWeight:600}}>{fmt(totalSistema)}</span>
          </div>
          <div style={{display:'flex',justifyContent:'space-between',marginBottom:6}}>
            <span style={{fontSize:13,color:A.muted}}>Total contado</span>
            <span style={{fontSize:13,color:A.text,fontWeight:600}}>{fmt(totalContado)}</span>
          </div>
          <div style={{display:'flex',justifyContent:'space-between',paddingTop:8,borderTop:`1px solid ${A.bd}`}}>
            <span style={{fontSize:14,fontWeight:700,color:A.text}}>Diferencia</span>
            <span style={{fontSize:16,fontWeight:700,fontFamily:"'Playfair Display',serif",color:diferencia===0?A.teal:diferencia>0?A.gold:A.terra}}>
              {diferencia>0?'+':''}{fmt(diferencia)}
              {diferencia===0?' ✓':diferencia>0?' (sobrante)':' (falta)'}
            </span>
          </div>
        </div>

        <AFld label="Notas del cierre" ch={<textarea style={{...inp,resize:'none'}} value={notas} onChange={e=>setNotas(e.target.value)} rows={2} placeholder="Observaciones, incidencias..."/>}/>

        <div style={{display:'flex',gap:10}}>
          <ABtn ch="Cancelar" onClick={onClose} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
          <ABtn ch={<><Check size={14}/>Cerrar Caja</>} onClick={cerrar} sx={{flex:2,justifyContent:'center'}}/>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURACIÓN — Google Business, ajustes generales
// ═══════════════════════════════════════════════════════════════════════════════

function BackupPanel({D,commit}){
  const [restoreMsg,setRestoreMsg]=useState('');
  const [restoreOk,setRestoreOk]=useState(null);
  const [driveStatus,setDriveStatus]=useState(()=>!!getDriveToken());
  const [driveConnecting,setDriveConnecting]=useState(false);
  const [calStatus,setCalStatus]=useState(()=>!!getCalendarToken());
  const [calConnecting,setCalConnecting]=useState(false);
  const [calMsg,setCalMsg]=useState('');
  const [syncing,setSyncing]=useState(false);
  const [driveLastBackup,setDriveLastBackup]=useState(()=>{
    const t=localStorage.getItem('sc:gdrive_last');
    return t?new Date(Number(t)).toLocaleString('es-ES'):null;
  });

  const clientId=D?.settings?.googleClientId||'';

  const exportBackup=()=>{
    const blob=new Blob([JSON.stringify({data:D,exportedAt:new Date().toISOString(),version:'sc:v6'},null,2)],{type:'application/json'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=`ShinyCandle_backup_${new Date().toISOString().split('T')[0]}.json`;
    a.click();URL.revokeObjectURL(a.href);
  };

  const importBackup=()=>{
    const fi=document.createElement('input');fi.type='file';fi.accept='.json';
    fi.onchange=e=>{
      const file=e.target.files[0];if(!file)return;
      const reader=new FileReader();
      reader.onload=ev=>{
        try{
          const parsed=JSON.parse(ev.target.result);
          const d=parsed.data||parsed;
          if(!d.services&&!d.clients){setRestoreMsg('❌ Archivo no válido');setRestoreOk(false);return;}
          commit(d);
          setRestoreMsg(`✅ Datos restaurados (${new Date(parsed.exportedAt||Date.now()).toLocaleDateString('es-ES')})`);
          setRestoreOk(true);setTimeout(()=>{setRestoreMsg('');setRestoreOk(null);},4000);
        }catch(err){setRestoreMsg('❌ Error al leer el archivo');setRestoreOk(false);}
      };
      reader.readAsText(file);
    };
    fi.click();
  };

  const localBackup=()=>{
    try{
      const b=localStorage.getItem('sc:backup');
      if(!b){setRestoreMsg('⚠️ No hay backup local disponible');setRestoreOk(false);setTimeout(()=>{setRestoreMsg('');setRestoreOk(null);},3000);return;}
      const parsed=JSON.parse(b);
      commit(parsed.data);
      setRestoreMsg(`✅ Restaurado del ${new Date(parsed.ts).toLocaleString('es-ES')}`);
      setRestoreOk(true);setTimeout(()=>{setRestoreMsg('');setRestoreOk(null);},4000);
    }catch(e){setRestoreMsg('❌ Error al leer backup local');setRestoreOk(false);}
  };

  const handleConnectDrive=async()=>{
    if(!clientId){setRestoreMsg('⚠️ Primero añade tu Google Client ID en la sección de abajo');setRestoreOk(false);setTimeout(()=>setRestoreMsg(''),4000);return;}
    setDriveConnecting(true);
    try{
      await connectDrive(clientId);
      setDriveStatus(true);
      // Hacer backup inmediato
      const ok=await backupToDrive(D,clientId);
      if(ok){const t=new Date().toLocaleString('es-ES');setDriveLastBackup(t);}
      setRestoreMsg('✅ Google Drive conectado. Backup automático activo.');
      setRestoreOk(true);setTimeout(()=>{setRestoreMsg('');setRestoreOk(null);},4000);
    }catch(e){
      setRestoreMsg('❌ Error al conectar Google Drive. Comprueba el Client ID.');
      setRestoreOk(false);setTimeout(()=>setRestoreMsg(''),4000);
    }
    setDriveConnecting(false);
  };

  const handleManualDrive=async()=>{
    if(!clientId||!getDriveToken()){handleConnectDrive();return;}
    const ok=await backupToDrive(D,clientId);
    if(ok){const t=new Date().toLocaleString('es-ES');setDriveLastBackup(t);setRestoreMsg('✅ Backup subido a Google Drive');setRestoreOk(true);}
    else{setRestoreMsg('❌ Error al subir. Reconecta Google Drive.');setRestoreOk(false);}
    setTimeout(()=>{setRestoreMsg('');setRestoreOk(null);},3500);
  };

  const disconnectDrive=()=>{
    localStorage.removeItem('sc:gdrive_token');
    localStorage.removeItem('sc:gdrive_connected');
    localStorage.removeItem('sc:gdrive_last');
    setDriveStatus(false);setDriveLastBackup(null);
    setRestoreMsg('Google Drive desconectado');setRestoreOk(null);
    setTimeout(()=>setRestoreMsg(''),2500);
  };

  const localDate=(()=>{try{const b=localStorage.getItem('sc:backup');return b?new Date(JSON.parse(b).ts).toLocaleString('es-ES'):null;}catch(e){return null;}})();

  return(
    <ABox sx={{marginBottom:16,border:`1px solid ${A.teal}33`}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:4,color:A.text}}>🔒 Copias de seguridad</div>
      <div style={{fontSize:12,color:A.muted,marginBottom:16,lineHeight:1.7}}>
        <strong style={{color:A.text}}>3 capas de protección:</strong> Supabase (nube) · Navegador (local) · Google Drive (automático)
      </div>

      {/* Google Drive */}
      <div style={{background:driveStatus?`${A.teal}12`:`${A.gold}08`,border:`1px solid ${driveStatus?A.teal:A.gold}33`,borderRadius:12,padding:'14px 16px',marginBottom:14}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',flexWrap:'wrap',gap:10,marginBottom:driveStatus?8:12}}>
          <div>
            <div style={{fontSize:14,fontWeight:700,color:driveStatus?A.teal:A.text,display:'flex',alignItems:'center',gap:8}}>
              <span style={{fontSize:18}}>🗂</span>
              {driveStatus?'Google Drive conectado ✓':'Google Drive — backup automático'}
            </div>
            <div style={{fontSize:11,color:A.muted,marginTop:3,lineHeight:1.6}}>
              {driveStatus
                ?`Backup automático cada 30 min mientras usas el panel${driveLastBackup?` · Último: ${driveLastBackup}`:''}`
                :'Conecta tu Google Drive y los datos se copiarán automáticamente cada vez que uses el panel.'}
            </div>
          </div>
          {driveStatus
            ?<div style={{display:'flex',gap:6}}>
              <button onClick={handleManualDrive} style={{padding:'7px 12px',background:`${A.teal}20`,border:`1px solid ${A.teal}44`,borderRadius:8,color:A.teal,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>↑ Subir ahora</button>
              <button onClick={disconnectDrive} style={{padding:'7px 12px',background:'transparent',border:`1px solid ${A.bd}`,borderRadius:8,color:A.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Desconectar</button>
            </div>
            :<button onClick={handleConnectDrive} disabled={driveConnecting} style={{padding:'10px 18px',background:A.gold,border:'none',borderRadius:10,color:'#fff',fontSize:13,fontWeight:700,cursor:driveConnecting?'wait':'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>
              {driveConnecting?'Conectando...':'Conectar Google Drive'}
            </button>
          }
        </div>
        {!driveStatus&&!clientId&&(
          <div style={{fontSize:11,color:A.gold,background:`${A.gold}12`,borderRadius:8,padding:'8px 10px',marginTop:4}}>
            ⚠️ Antes de conectar, añade tu Google Client ID en "Configuración Google" más abajo.
          </div>
        )}
      </div>

      {/* Google Calendar — Airbnb */}
      <div style={{background:calStatus?`${A.teal}12`:`rgba(155,127,212,0.08)`,border:`1px solid ${calStatus?A.teal:'rgba(155,127,212,0.3)'}`,borderRadius:12,padding:'14px 16px',marginBottom:14}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',flexWrap:'wrap',gap:10,marginBottom:calStatus?8:10}}>
          <div>
            <div style={{fontSize:14,fontWeight:700,color:calStatus?A.teal:'#9B7FD4',display:'flex',alignItems:'center',gap:8}}>
              <span style={{fontSize:18}}>🏠</span>
              {calStatus?'Google Calendar conectado ✓':'Sincronización Airbnb → Agenda'}
            </div>
            <div style={{fontSize:11,color:A.muted,marginTop:3,lineHeight:1.6}}>
              {calStatus?`Lee tu Google Calendar "${D.settings?.airbnbCalendarName||'chorouk elkawkab'}" e importa reservas de Airbnb automáticamente.`:'Conecta Google Calendar para importar reservas de Airbnb directamente a la agenda.'}
            </div>
          </div>
          {calStatus
            ?<div style={{display:'flex',gap:6}}>
              <button onClick={async()=>{setSyncing(true);setCalMsg('');const r=await syncAirbnbCalendar(D,commit);setCalMsg(r.msg);setSyncing(false);}} disabled={syncing} style={{padding:'7px 12px',background:`${A.teal}20`,border:`1px solid ${A.teal}44`,borderRadius:8,color:A.teal,fontSize:11,fontWeight:600,cursor:syncing?'wait':'pointer',fontFamily:'inherit'}}>
                {syncing?'Sincronizando...':'🔄 Sincronizar ahora'}
              </button>
              <button onClick={()=>{localStorage.removeItem('sc:gcal_token');setCalStatus(false);setCalMsg('');}} style={{padding:'7px 12px',background:'transparent',border:`1px solid ${A.bd}`,borderRadius:8,color:A.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Desconectar</button>
            </div>
            :<button onClick={async()=>{if(!clientId){setCalMsg('⚠️ Primero añade el Google Client ID en Configuración');return;}setCalConnecting(true);try{await connectCalendar(clientId);setCalStatus(true);setCalMsg('✅ Conectado. Pulsa Sincronizar para importar reservas.');setCalConnecting(false);}catch(e){setCalMsg('❌ Error al conectar. Comprueba el Client ID.');setCalConnecting(false);}}} disabled={calConnecting} style={{padding:'10px 18px',background:'#9B7FD4',border:'none',borderRadius:10,color:'#fff',fontSize:13,fontWeight:700,cursor:calConnecting?'wait':'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>
                {calConnecting?'Conectando...':'Conectar Google Calendar'}
              </button>
          }
        </div>
        {calMsg&&<div style={{fontSize:12,padding:'8px 10px',borderRadius:8,background:calMsg.startsWith('✅')?`${A.teal}15`:calMsg.startsWith('⚠️')?`${A.gold}15`:`${A.terra}15`,color:calMsg.startsWith('✅')?A.teal:calMsg.startsWith('⚠️')?A.gold:A.terra,marginTop:4}}>{calMsg}</div>}
      </div>

      {/* Manual */}
      <div style={{display:'flex',gap:10,flexWrap:'wrap',marginBottom:12}}>
        <button onClick={exportBackup} style={{flex:1,minWidth:150,padding:'10px 14px',background:`${A.teal}15`,border:`1px solid ${A.teal}44`,borderRadius:10,color:A.teal,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
          📥 Exportar JSON
        </button>
        <button onClick={importBackup} style={{flex:1,minWidth:150,padding:'10px 14px',background:`${A.gold}10`,border:`1px solid ${A.gold}44`,borderRadius:10,color:A.gold,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:6}}>
          📤 Restaurar archivo
        </button>
      </div>

      {/* Backup local */}
      {localDate&&(
        <div style={{background:A.sf2,borderRadius:10,padding:'10px 14px',marginBottom:10,display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <div><div style={{fontSize:12,fontWeight:600,color:A.text}}>💾 Backup local disponible</div><div style={{fontSize:11,color:A.muted}}>Guardado: {localDate}</div></div>
          <button onClick={localBackup} style={{padding:'7px 14px',background:`${A.terra}15`,border:`1px solid ${A.terra}44`,borderRadius:8,color:A.terra,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Restaurar</button>
        </div>
      )}

      {restoreMsg&&(
        <div style={{padding:'10px 14px',borderRadius:10,background:restoreOk===true?`${A.teal}15`:restoreOk===false?`${A.terra}15`:`${A.gold}10`,color:restoreOk===true?A.teal:restoreOk===false?A.terra:A.gold,fontSize:13,fontWeight:600}}>
          {restoreMsg}
        </div>
      )}
    </>}/>
  );
}

function AdminConfig({D,commit}){
  const [form,setForm]=useState({googlePlaceId:(D.settings?.googlePlaceId)||'',googleApiKey:(D.settings?.googleApiKey)||'',googleClientId:(D.settings?.googleClientId)||'',airbnbCalendarName:(D.settings?.airbnbCalendarName)||'chorouk elkawkab',airbnbIcalUrl:(D.settings?.airbnbIcalUrl)||'',depositPaymentLink:(D.settings?.depositPaymentLink)||'',notifyConfirm:D.settings?.notifyConfirm!==false,notifyReminder:D.settings?.notifyReminder!==false,xmasMode:(D.settings?.xmasMode)||'auto'});
  const [saved,setSaved]=useState(false);
  const [icalMsg,setIcalMsg]=useState('');
  const [icalBusy,setIcalBusy]=useState(false);
  const save=()=>{commit({...D,settings:{...D.settings,...form}});setSaved(true);setTimeout(()=>setSaved(false),2000);};
  return(
    <div style={{maxWidth:600}}>
      <AHead title="Configuración"/>
      <BackupPanel D={D} commit={commit}/>
      <ABox sx={{marginBottom:16,border:'1px solid rgba(155,127,212,0.35)'}} ch={<>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:4,color:A.text}}>🏠 Sincronización automática de Airbnb</div>
        <div style={{fontSize:12,color:A.muted,marginBottom:12,lineHeight:1.7}}>
          Pega aquí la <strong style={{color:A.text}}>dirección secreta en formato iCal</strong> de tu calendario. No pide iniciar sesión y no caduca: el panel importa las reservas nuevas solo, al abrirlo y cada 15 minutos mientras esté abierto.
        </div>
        <AFld label="Dirección iCal del calendario" ch={<input style={inp} value={form.airbnbIcalUrl} onChange={e=>setForm(p=>({...p,airbnbIcalUrl:e.target.value}))} placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"/>}/>
        <div style={{fontSize:11,color:A.muted,marginBottom:12,marginTop:-6,lineHeight:1.7}}>
          En Google Calendar: ⚙️ Configuración → tu calendario → <strong>«Integrar el calendario»</strong> → copia <strong>«Dirección secreta en formato iCal»</strong>.<br/>
          Trátala como una contraseña: quien la tenga puede ver tu calendario.
        </div>
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
          <ABtn ch={saved?<><Check size={13}/>Guardado</>:<><Check size={13}/>Guardar</>} onClick={save} v={saved?'success':'primary'}/>
          <ABtn ch={icalBusy?'Sincronizando...':'🔄 Guardar y probar ahora'} v="secondary" onClick={async()=>{
            setIcalBusy(true);setIcalMsg('');
            const nd={...D,settings:{...D.settings,...form}};commit(nd);
            const r=await syncAirbnbAuto(()=>nd,commit);setIcalMsg(r.msg);setIcalBusy(false);}}/>
        </div>
        {icalMsg&&<div style={{fontSize:12,padding:'8px 10px',borderRadius:8,marginTop:10,background:icalMsg.startsWith('✅')||icalMsg.startsWith('Todo')?`${A.teal}15`:`${A.terra}15`,color:icalMsg.startsWith('✅')||icalMsg.startsWith('Todo')?A.teal:A.terra}}>{icalMsg}</div>}
      </>}/>
      <ABox sx={{marginBottom:16,border:`1px solid ${A.gold}33`}} ch={<>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:4,color:A.text}}>☀️ Reservas en domingo · señal del 50%</div>
        <div style={{fontSize:12,color:A.muted,marginBottom:12,lineHeight:1.7}}>Si tienes un enlace de pago (Stripe, SumUp, PayPal...), pégalo aquí y se mostrará a quien elija «Enlace de pago» al reservar en domingo. Si lo dejas vacío, se le dice que se lo enviarás tú.</div>
        <div style={{background:A.sf2,borderRadius:10,padding:'12px 14px',margin:'6px 0 14px',border:`1px solid ${A.bd}`}}>
          <div style={{fontSize:13,fontWeight:700,color:A.gold,marginBottom:8}}>✉️ Avisos automáticos por email</div>
          <label style={{display:'flex',alignItems:'center',gap:8,fontSize:13,marginBottom:6,cursor:'pointer'}}><input type="checkbox" checked={form.notifyConfirm} onChange={e=>setForm(p=>({...p,notifyConfirm:e.target.checked}))}/>Enviar confirmación al reservar</label>
          <label style={{display:'flex',alignItems:'center',gap:8,fontSize:13,cursor:'pointer'}}><input type="checkbox" checked={form.notifyReminder} onChange={e=>setForm(p=>({...p,notifyReminder:e.target.checked}))}/>Enviar recordatorio 24 h antes de la cita</label>
          <div style={{fontSize:11,color:A.muted,marginTop:8}}>Se envían solos aunque el panel esté cerrado. En la agenda verás qué avisos se han enviado. El WhatsApp lo envías tú con un toque desde la agenda.</div>
        </div>
        <AFld label="🎄 Decoración navideña de la web" ch={<select style={inp} value={form.xmasMode} onChange={e=>setForm(p=>({...p,xmasMode:e.target.value}))}><option value="auto">Automática (1 dic – 7 ene)</option><option value="on">Siempre activada</option><option value="off">Desactivada</option></select>}/>
        <AFld label="Enlace de pago para la señal (opcional)" ch={<input style={inp} value={form.depositPaymentLink} onChange={e=>setForm(p=>({...p,depositPaymentLink:e.target.value}))} placeholder="https://..."/>}/>
        <ABtn ch={saved?<><Check size={13}/>Guardado</>:<><Check size={13}/>Guardar</>} onClick={save} v={saved?'success':'primary'}/>
      </>}/>
      <ABox sx={{marginBottom:16,border:`1px solid ${A.teal}33`}} ch={<>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:4,color:A.text}}>🗂 Configuración Google Drive</div>
        <div style={{fontSize:12,color:A.muted,marginBottom:14,lineHeight:1.7}}>
          Necesitas un <strong style={{color:A.text}}>Google Client ID</strong> para activar el backup automático en Drive.<br/>
          <a href="https://console.cloud.google.com/" target="_blank" rel="noreferrer" style={{color:A.gold}}>→ Cómo obtenerlo (ver instrucciones abajo)</a>
        </div>
        <AFld label="Google Client ID" ch={<input style={inp} value={form.googleClientId} onChange={e=>setForm(p=>({...p,googleClientId:e.target.value}))} placeholder="XXXXXXXXX-xxxxxxxx.apps.googleusercontent.com"/>}/>
        <AFld label="Nombre del calendario de Airbnb (Google Calendar)" ch={<input style={inp} value={form.airbnbCalendarName} onChange={e=>setForm(p=>({...p,airbnbCalendarName:e.target.value}))} placeholder="chorouk elkawkab"/>}/>
        <div style={{fontSize:11,color:A.muted,marginBottom:14,marginTop:-8}}>El nombre exacto tal como aparece en la barra izquierda de Google Calendar.</div>
        <div style={{fontSize:11,color:A.muted,marginBottom:14,marginTop:-8,lineHeight:1.7}}>
          1. Ve a <strong>console.cloud.google.com</strong> → Nuevo proyecto<br/>
          2. Activa <strong>Google Drive API</strong><br/>
          3. Credenciales → Crear → OAuth 2.0 → Aplicación web<br/>
          4. En "Orígenes autorizados" añade: <code style={{background:A.sf2,padding:'1px 6px',borderRadius:4,color:A.text}}>https://shinycandle.vercel.app</code><br/>
          5. Copia el <strong>Client ID</strong> aquí arriba y guarda
        </div>
        <ABtn ch={saved?<><Check size={13}/>Guardado</>:<><Check size={13}/>Guardar</>} onClick={save} v={saved?'success':'primary'} sx={{width:'100%',justifyContent:'center',marginBottom:0}}/>
      </>}/>
      <ABox sx={{marginBottom:16}} ch={<>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:4}}>🌟 Reseñas de Google Business</div>
        <div style={{fontSize:12,color:A.muted,marginBottom:16,lineHeight:1.7}}>
          Conecta tu perfil de Google Business para mostrar reseñas reales en la web.<br/>
          Necesitas un <strong style={{color:A.text}}>Place ID</strong> y una <strong style={{color:A.text}}>API Key de Google Places</strong>.<br/>
          <a href="https://developers.google.com/maps/documentation/places/web-service/get-api-key" target="_blank" style={{color:A.gold}}>→ Cómo obtener una API Key de Google</a>
        </div>
        <AFld label="Google Place ID" ch={<input style={inp} value={form.googlePlaceId} onChange={e=>setForm(p=>({...p,googlePlaceId:e.target.value}))} placeholder="ChIJ... (de Google Maps)"/>}/>
        <div style={{fontSize:11,color:A.muted,marginBottom:10,marginTop:-8}}>Encuéntralo en Google Maps → tu negocio → Compartir → ID de lugar</div>
        <AFld label="Google Maps API Key" ch={<input style={inp} value={form.googleApiKey} onChange={e=>setForm(p=>({...p,googleApiKey:e.target.value}))} placeholder="AIza..."/>}/>
        <div style={{fontSize:11,color:A.muted,marginBottom:14,marginTop:-8}}>Activa "Places API" en Google Cloud Console. La API Key debe permitir el dominio de tu app.</div>
        <ABtn ch={saved?<><Check size={13}/>Guardado</>:<><Check size={13}/>Guardar configuración</>} onClick={save} v={saved?'success':'primary'} sx={{width:'100%',justifyContent:'center'}}/>
      </>}/>
      <ABox ch={<>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,marginBottom:14}}>📋 Historial de Cierres de Caja</div>
        {(D.cierres||[]).length===0
          ?<div style={{color:A.muted,fontSize:13,textAlign:'center',padding:'20px 0'}}>Aún no hay cierres registrados.</div>
          :[...(D.cierres||[])].sort((a,b)=>b.fecha.localeCompare(a.fecha)).map(c=>(
            <div key={c.id} style={{padding:'12px 0',borderBottom:`1px solid ${A.bd}`}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:6}}>
                <div><div style={{fontSize:13,fontWeight:600}}>{c.fecha} · {c.hora}</div><div style={{fontSize:11,color:A.muted}}>{c.transacciones} transacciones · {c.notas&&`"${c.notas}"`}</div></div>
                <div style={{textAlign:'right'}}><div style={{fontSize:14,fontWeight:700,color:A.gold}}>{fmt(c.totalSistema)}</div><div style={{fontSize:11,color:c.diferencia===0?A.teal:c.diferencia>0?A.gold:A.terra}}>{c.diferencia===0?'✓ Cuadra':c.diferencia>0?`+${fmt(c.diferencia)} sobrante`:`${fmt(c.diferencia)} falta`}</div></div>
              </div>
              <div style={{display:'flex',gap:10,flexWrap:'wrap'}}>
                {[['💳',c.contado?.tarjeta],['💵',c.contado?.efectivo],['📱',c.contado?.bizum],['🏦',c.contado?.transferencia]].filter(([,v])=>v>0).map(([ico,v])=>(
                  <span key={ico} style={{fontSize:11,background:A.sf2,padding:'3px 8px',borderRadius:12,color:A.muted}}>{ico} {fmt(v)}</span>
                ))}
              </div>
            </div>
          ))
        }
      </>}/>
    </div>
  );
}

// BLOQUEOS Y VACACIONES
function AdminBloqueos({D,commit,ask}){
  const [form,setForm]=useState({staffId:'',type:'bloqueo',startDate:tod(),endDate:tod(),startTime:'09:00',endTime:'18:00',allDay:true,reason:''});
  const [saved,setSaved]=useState(false);
  const F=k=>e=>setForm(p=>({...p,[k]:e.target.type==='checkbox'?e.target.checked:e.target.value}));
  const typeColor={bloqueo:ADM.terra,vacaciones:ADM.teal,formacion:'#9B7FD4',baja:ADM.gold};
  const typeLabel={bloqueo:'🚫 Bloqueo',vacaciones:'🏖 Vacaciones',formacion:'📚 Formación',baja:'🏥 Baja'};
  const save=()=>{
    if(!form.staffId||!form.reason.trim())return alert('Selecciona empleada y añade un motivo.');
    const st=(D.staff||[]).find(s=>s.id===+form.staffId);
    const block={id:nid(D.blocks||[]),staffId:+form.staffId,staffName:st?.name||'',type:form.type,startDate:form.startDate,endDate:form.endDate,startTime:form.allDay?'00:00':form.startTime,endTime:form.allDay?'23:59':form.endTime,allDay:form.allDay,reason:form.reason};
    commit({...D,blocks:[...(D.blocks||[]),block]});
    setSaved(true);setTimeout(()=>setSaved(false),2000);
    setForm(p=>({...p,reason:''}));
  };
  const del=id=>ask(()=>commit({...D,blocks:(D.blocks||[]).filter(b=>b.id!==id)}),'¿Eliminar este bloqueo?');
  const today=tod();
  const active=(D.blocks||[]).filter(b=>b.endDate>=today).sort((a,b)=>a.startDate.localeCompare(b.startDate));
  const past=(D.blocks||[]).filter(b=>b.endDate<today).sort((a,b)=>b.startDate.localeCompare(a.startDate)).slice(0,5);
  return(
    <div style={{display:'grid',gridTemplateColumns:'1fr 1.3fr',gap:20}}>
      <div>
        <AHead title="Nuevo bloqueo"/>
        <ABox ch={<>
          <AFld label="Empleada" ch={<select style={inp} value={form.staffId} onChange={F('staffId')}><option value="">Seleccionar...</option>{(D.staff||[]).filter(s=>s.active).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select>}/>
          <AFld label="Tipo" ch={<div style={{display:'flex',gap:6,flexWrap:'wrap'}}>{Object.entries(typeLabel).map(([k,l])=><button key={k} onClick={()=>setForm(p=>({...p,type:k}))} style={{padding:'6px 12px',border:`2px solid ${form.type===k?typeColor[k]:ADM.bd}`,borderRadius:20,background:form.type===k?`${typeColor[k]}15`:'transparent',color:form.type===k?typeColor[k]:ADM.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>)}</div>}/>
          <div style={{display:'flex',gap:10}}>
            <AFld label="Fecha inicio" ch={<input style={inp} type="date" value={form.startDate} onChange={F('startDate')}/>}/>
            <AFld label="Fecha fin" ch={<input style={inp} type="date" value={form.endDate} onChange={F('endDate')}/>}/>
          </div>
          <AFld label="" ch={<label style={{display:'flex',alignItems:'center',gap:8,cursor:'pointer',fontSize:13,color:ADM.text}}><input type="checkbox" checked={form.allDay} onChange={F('allDay')} style={{width:16,height:16,accentColor:ADM.gold}}/>Día(s) completo(s)</label>}/>
          {!form.allDay&&<div style={{display:'flex',gap:10}}><AFld label="Hora inicio" ch={<input style={inp} type="time" value={form.startTime} onChange={F('startTime')}/>}/><AFld label="Hora fin" ch={<input style={inp} type="time" value={form.endTime} onChange={F('endTime')}/>}/></div>}
          <AFld label="Motivo / notas" ch={<textarea style={{...inp,resize:'none'}} value={form.reason} onChange={F('reason')} rows={2} placeholder="Ej. Vacaciones de verano, formación..."/>}/>
          <ABtn ch={saved?<><Check size={13}/>Guardado</>:<><Plus size={13}/>Crear bloqueo</>} onClick={save} v={saved?'success':'primary'} sx={{width:'100%',justifyContent:'center'}}/>
          <div style={{marginTop:10,padding:10,background:`${ADM.gold}10`,borderRadius:8,fontSize:11,color:ADM.muted,lineHeight:1.6}}>
            💡 Los huecos bloqueados desaparecen automáticamente en la agenda y en la reserva online.
          </div>
        </>}/>
      </div>
      <div>
        <AHead title={`Bloqueos activos (${active.length})`}/>
        {active.length===0&&<ABox ch={<div style={{textAlign:'center',padding:'30px 0',color:ADM.muted,fontSize:13}}>Sin bloqueos activos</div>}/>}
        {active.map(b=>(
          <ABox key={b.id} sx={{marginBottom:10,borderLeft:`3px solid ${typeColor[b.type]||ADM.gold}`}} ch={<>
            <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
              <div>
                <div style={{fontWeight:600,fontSize:14}}>{b.staffName}</div>
                <div style={{fontSize:11,color:typeColor[b.type]||ADM.gold,marginTop:2,fontWeight:600}}>{typeLabel[b.type]}</div>
                <div style={{fontSize:12,color:ADM.muted,marginTop:4}}>
                  {b.startDate===b.endDate?b.startDate:`${b.startDate} → ${b.endDate}`}
                  {!b.allDay&&<span> · {b.startTime}–{b.endTime}</span>}
                  {b.allDay&&<span style={{color:ADM.terra,marginLeft:6}}>· Día completo</span>}
                </div>
                {b.reason&&<div style={{fontSize:12,color:ADM.text,marginTop:4,fontStyle:'italic'}}>"{b.reason}"</div>}
              </div>
              <ABtn sz="sm" v="danger" ch={<Trash2 size={11}/>} onClick={()=>del(b.id)}/>
            </div>
          </>}/>
        ))}
        {past.length>0&&<>
          <div style={{fontSize:10,color:ADM.muted,letterSpacing:2,textTransform:'uppercase',margin:'16px 0 8px'}}>Historial reciente</div>
          {past.map(b=>(
            <div key={b.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'7px 0',borderBottom:`1px solid ${ADM.bd}`,opacity:.55}}>
              <div><span style={{fontSize:12,color:ADM.text}}>{b.staffName}</span><span style={{fontSize:11,color:ADM.muted,marginLeft:8}}>{typeLabel[b.type]} · {b.startDate===b.endDate?b.startDate:`${b.startDate}→${b.endDate}`}</span></div>
              <ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>del(b.id)}/>
            </div>
          ))}
        </>}
      </div>
    </div>
  );
}

// AVISOS EN FICHA DE CLIENTE
function ClientAlerts({client,D,commit}){
  const [adding,setAdding]=useState(false);
  const [newAlert,setNewAlert]=useState({type:'aviso',text:''});
  const alerts=(client.alerts||[]);
  const save=()=>{
    if(!newAlert.text.trim())return;
    const a={id:Date.now(),type:newAlert.type,text:newAlert.text.trim(),active:true,createdAt:tod()};
    const updClients=(D.clients||[]).map(c=>c.id===client.id?{...c,alerts:[...(c.alerts||[]),a]}:c);
    commit({...D,clients:updClients});
    setNewAlert({type:'aviso',text:''});setAdding(false);
  };
  const toggle=id=>{
    const updClients=(D.clients||[]).map(c=>c.id===client.id?{...c,alerts:(c.alerts||[]).map(a=>a.id===id?{...a,active:!a.active}:a)}:c);
    commit({...D,clients:updClients});
  };
  const del=id=>{
    const updClients=(D.clients||[]).map(c=>c.id===client.id?{...c,alerts:(c.alerts||[]).filter(a=>a.id!==id)}:c);
    commit({...D,clients:updClients});
  };
  return(<div style={{marginTop:14}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
      <div style={{fontSize:11,color:ADM.muted,fontWeight:600,letterSpacing:.5,textTransform:'uppercase'}}>Avisos ({alerts.length})</div>
      <ABtn sz="sm" v="secondary" ch={<><Plus size={11}/>Aviso</>} onClick={()=>setAdding(true)}/>
    </div>
    {alerts.map(a=>{const t=ALERT_TYPES[a.type]||ALERT_TYPES.nota;return(
      <div key={a.id} style={{display:'flex',alignItems:'center',gap:8,padding:'7px 9px',borderRadius:8,background:`${t.color}18`,border:`1px solid ${t.color}44`,marginBottom:6,opacity:a.active?1:0.45}}>
        <span style={{fontSize:13,flexShrink:0}}>{t.label.split(' ')[0]}</span>
        <div style={{flex:1,fontSize:12,color:ADM.text,fontWeight:a.active?600:400}}>{a.text}</div>
        <button onClick={()=>toggle(a.id)} style={{background:'none',border:'none',cursor:'pointer',fontSize:10,color:a.active?t.color:ADM.muted,fontWeight:600,fontFamily:'inherit',flexShrink:0}}>{a.active?'ON':'OFF'}</button>
        <button onClick={()=>del(a.id)} style={{background:'none',border:'none',cursor:'pointer',color:ADM.terra,display:'flex'}}><X size={11}/></button>
      </div>
    );})}
    {adding&&<div style={{background:ADM.sf2,borderRadius:10,padding:12,marginTop:6}}>
      <div style={{display:'flex',gap:4,flexWrap:'wrap',marginBottom:8}}>
        {Object.entries(ALERT_TYPES).map(([k,{label,color}])=><button key={k} onClick={()=>setNewAlert(p=>({...p,type:k}))} style={{padding:'4px 9px',border:`2px solid ${newAlert.type===k?color:ADM.bd}`,borderRadius:16,background:newAlert.type===k?`${color}15`:'transparent',color:newAlert.type===k?color:ADM.muted,fontSize:10,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{label}</button>)}
      </div>
      <input style={{...inp,marginBottom:8,fontSize:12}} value={newAlert.text} onChange={e=>setNewAlert(p=>({...p,text:e.target.value}))} onKeyDown={e=>e.key==='Enter'&&save()} placeholder="Ej. Alérgica al argán, 10% descuento fidelidad..."/>
      <div style={{display:'flex',gap:6}}><ABtn sz="sm" v="ghost" ch="Cancelar" onClick={()=>setAdding(false)}/><ABtn sz="sm" ch={<><Check size={11}/>Guardar</>} onClick={save}/></div>
    </div>}
    {alerts.length===0&&!adding&&<div style={{fontSize:11,color:ADM.muted,textAlign:'center',padding:'6px 0'}}>Sin avisos</div>}
  </div>);
}

// DOCUMENTOS EN FICHA DE CLIENTE
function ClientDocs({client,D,commit}){
  const [newDoc,setNewDoc]=useState({type:'diagnostico',title:'',content:''});
  const [adding,setAdding]=useState(false);
  const [preview,setPreview]=useState(null);
  const docs=client.documents||[];
  const TYPE={diagnostico:{label:'🩺 Diagnóstico',color:'#2A7A6F'},nota:{label:'📝 Nota',color:ADM.gold},consentimiento:{label:'📋 Consentimiento',color:'#9B7FD4'},foto:{label:'📸 Imagen',color:ADM.terra},otro:{label:'📎 Otro',color:ADM.muted}};
  const fileInput=()=>{
    const fi=document.createElement('input');fi.type='file';fi.accept='image/*,.pdf,.txt';
    fi.onchange=e=>{
      const f=e.target.files[0];if(!f)return;
      const reader=new FileReader();
      reader.onload=ev=>{setNewDoc(p=>({...p,title:f.name,content:ev.target.result,isFile:true,fileType:f.type}));setAdding(true);};
      reader.readAsDataURL(f);
    };
    fi.click();
  };
  const saveDoc=()=>{
    if(!newDoc.title.trim())return alert('Añade un título.');
    const doc={id:Date.now(),date:tod(),...newDoc};
    const updClients=(D.clients||[]).map(c=>c.id===client.id?{...c,documents:[...(c.documents||[]),doc]}:c);
    commit({...D,clients:updClients});
    setNewDoc({type:'diagnostico',title:'',content:''});setAdding(false);
  };
  const delDoc=docId=>{
    const updClients=(D.clients||[]).map(c=>c.id===client.id?{...c,documents:(c.documents||[]).filter(d=>d.id!==docId)}:c);
    commit({...D,clients:updClients});
  };
  return(
    <div style={{marginTop:16}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10}}>
        <div style={{fontSize:11,color:ADM.muted,fontWeight:600,letterSpacing:.5,textTransform:'uppercase'}}>Documentos ({docs.length})</div>
        <div style={{display:'flex',gap:6}}>
          <ABtn sz="sm" v="ghost" ch={<><Paperclip size={11}/>Archivo</>} onClick={fileInput}/>
          <ABtn sz="sm" v="secondary" ch={<><Plus size={11}/>Nota</>} onClick={()=>setAdding(true)}/>
        </div>
      </div>
      {adding&&(
        <div style={{background:ADM.sf2,borderRadius:10,padding:14,marginBottom:10}}>
          <div style={{display:'flex',gap:6,marginBottom:10,flexWrap:'wrap'}}>
            {Object.entries(TYPE).map(([k,{label,color}])=><button key={k} onClick={()=>setNewDoc(p=>({...p,type:k}))} style={{padding:'4px 10px',border:`2px solid ${newDoc.type===k?color:ADM.bd}`,borderRadius:16,background:newDoc.type===k?`${color}15`:'transparent',color:newDoc.type===k?color:ADM.muted,fontSize:10,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{label}</button>)}
          </div>
          <input style={{...inp,marginBottom:8}} value={newDoc.title} onChange={e=>setNewDoc(p=>({...p,title:e.target.value}))} placeholder="Título del documento..."/>
          {!newDoc.isFile&&<textarea style={{...inp,resize:'none',marginBottom:8}} value={newDoc.content} onChange={e=>setNewDoc(p=>({...p,content:e.target.value}))} rows={3} placeholder="Contenido, observaciones, diagnóstico..."/>}
          {newDoc.isFile&&<div style={{fontSize:12,color:ADM.gold,marginBottom:8}}>Archivo cargado: {newDoc.title}</div>}
          <div style={{display:'flex',gap:6}}>
            <ABtn sz="sm" v="ghost" ch="Cancelar" onClick={()=>{setAdding(false);setNewDoc({type:'diagnostico',title:'',content:''});}}/>
            <ABtn sz="sm" ch={<><Check size={11}/>Guardar</>} onClick={saveDoc}/>
          </div>
        </div>
      )}
      {docs.length===0&&!adding&&<div style={{fontSize:12,color:ADM.muted,textAlign:'center',padding:'10px 0'}}>Sin documentos adjuntos</div>}
      {docs.map(doc=>{
        const t=TYPE[doc.type]||TYPE.otro;
        const isImg=doc.isFile&&doc.fileType?.startsWith('image/');
        return(
          <div key={doc.id} style={{display:'flex',alignItems:'flex-start',gap:10,padding:'8px 0',borderBottom:`1px solid ${ADM.bd}`}}>
            <div style={{width:32,height:32,borderRadius:8,background:`${t.color}15`,display:'flex',alignItems:'center',justifyContent:'center',fontSize:15,flexShrink:0,cursor:isImg||!doc.isFile?'pointer':'default'}} onClick={()=>(isImg||!doc.isFile)&&setPreview(doc)}>{isImg?'🖼':t.label.split(' ')[0]}</div>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13,fontWeight:600,color:ADM.text,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{doc.title}</div>
              <div style={{fontSize:10,color:ADM.muted,marginTop:2}}>{t.label} · {doc.date}</div>
              {!doc.isFile&&doc.content&&<div style={{fontSize:11,color:ADM.muted,marginTop:2,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{doc.content}</div>}
            </div>
            <div style={{display:'flex',gap:4}}>
              {(isImg||(!doc.isFile&&doc.content))&&<ABtn sz="sm" v="ghost" ch="Ver" onClick={()=>setPreview(doc)}/>}
              <ABtn sz="sm" v="danger" ch={<Trash2 size={10}/>} onClick={()=>delDoc(doc.id)}/>
            </div>
          </div>
        );
      })}
      {preview&&(
        <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.88)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:300,backdropFilter:'blur(4px)'}} onClick={()=>setPreview(null)}>
          <div style={{background:ADM.sf,borderRadius:16,padding:24,maxWidth:600,width:'90%',maxHeight:'80vh',overflowY:'auto'}} onClick={e=>e.stopPropagation()}>
            <div style={{display:'flex',justifyContent:'space-between',marginBottom:14}}><div><div style={{fontWeight:600,fontSize:15}}>{preview.title}</div><div style={{fontSize:11,color:ADM.muted,marginTop:2}}>{(TYPE[preview.type]||TYPE.otro).label} · {preview.date}</div></div><button onClick={()=>setPreview(null)} style={{background:'none',border:'none',color:ADM.muted,cursor:'pointer'}}><X size={16}/></button></div>
            {preview.isFile&&preview.fileType?.startsWith('image/')
              ?<img src={preview.content} alt={preview.title} style={{width:'100%',borderRadius:10,maxHeight:400,objectFit:'contain'}}/>
              :<div style={{background:ADM.sf2,borderRadius:10,padding:14,fontSize:13,color:ADM.text,lineHeight:1.8,whiteSpace:'pre-wrap'}}>{preview.content}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// INFORMES AUTOMATICOS
// Componentes auxiliares de informes
function StatGrid({items}){
  return(<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(155px,1fr))',gap:12,marginBottom:20}}>
    {items.map(({label,value,color=ADM.gold})=>(
      <div key={label} style={{background:ADM.sf2,borderRadius:10,padding:'13px 15px',borderTop:`2px solid ${color}`}}>
        <div style={{fontSize:10,color:ADM.muted,marginBottom:5,letterSpacing:1,textTransform:'uppercase'}}>{label}</div>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:21,fontWeight:700,color}}>{value}</div>
      </div>
    ))}
  </div>);
}
function Bar({label,value,max,color,sub}){
  const pct=max>0?(value/max)*100:0;
  return(<div style={{marginBottom:13}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'baseline',marginBottom:4}}>
      <span style={{fontSize:13,color:ADM.text}}>{label}</span>
      <div><span style={{fontSize:13,fontWeight:700,color}}>{typeof value==='number'&&value>99?fmt(value):value}</span>{sub&&<span style={{fontSize:11,color:ADM.muted,marginLeft:5}}>{sub}</span>}</div>
    </div>
    <div style={{height:6,background:ADM.sf2,borderRadius:3,overflow:'hidden'}}><div style={{height:'100%',width:`${Math.min(100,pct)}%`,background:color,borderRadius:3}}/></div>
  </div>);
}

function AdminInformes({D}){
    const [type,setType]=useState('financiero');
  const [period,setPeriod]=useState('month');
  const [dateFrom,setDateFrom]=useState(`${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,'0')}-01`);
  const [dateTo,setDateTo]=useState(tod());
  const now=new Date(),yr=now.getFullYear(),mo=String(now.getMonth()+1).padStart(2,'0');
   const filterDate=d=>{
    if(period==='today')return d===tod();
    if(period==='month')return d.startsWith(`${yr}-${mo}`);
    if(period==='year')return d.startsWith(`${yr}`);
    if(period==='custom')return d>=dateFrom&&d<=dateTo;
    return true;
  };
  const txs=(D.transactions||[]).filter(t=>filterDate(t.date));
  const appts=(D.appointments||[]).filter(a=>filterDate(a.date));
  const inc=txs.filter(t=>t.type==='income');
  const exp=txs.filter(t=>t.type==='expense');
  const totalInc=inc.reduce((s,t)=>s+t.amount,0);
  const totalExp=exp.reduce((s,t)=>s+t.amount,0);
  const TYPES=[['financiero','💰 Financiero'],['servicios','✨ Servicios'],['empleadas','👤 Empleadas'],['clientes','👥 Clientes'],['stock','📦 Stock']];
  const PERIODS=[['today','Hoy'],['month','Este mes'],['year','Este año'],['all','Todo']];
  const periodLabel={today:'Hoy',month:`${new Date().toLocaleDateString('es-ES',{month:'long',year:'numeric'})}`,year:`Año ${new Date().getFullYear()}`,all:'Histórico completo'}[period]||period;
  const typeLabel={financiero:'Financiero',servicios:'Servicios',empleadas:'Empleadas',clientes:'Clientes',stock:'Stock e Inventario'}[type]||type;

  // ── Exportar CSV ─────────────────────────────────────────────────────────────

  // Cuadro de mando xlsx con ExcelJS (cargado desde CDN)
  const exportCuadroMando=async()=>{
    // Cargar ExcelJS desde CDN
    let ExcelJS;
    try{
      if(!window.ExcelJS){
        await new Promise((res,rej)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';s.onload=res;s.onerror=rej;document.head.appendChild(s);});
      }
      ExcelJS=window.ExcelJS;
    }catch(e){alert('Error cargando ExcelJS. Comprueba tu conexión.');return;}
    const wb=new ExcelJS.Workbook();
    wb.creator='Asrar';wb.created=new Date();
    // Colores Lujo Oscuro
    const C={negro:'1A1208',oro:'C9A84C',crema:'F5EDD6',terra:'8B3A2A',verde:'1A5C4A',gris:'3A3328',oscuro:'0D0A08'};
    const hdrFill={type:'pattern',pattern:'solid',fgColor:{argb:C.negro}};
    const hdrFont={name:'Arial',bold:true,color:{argb:C.crema},size:11};
    const goldFill={type:'pattern',pattern:'solid',fgColor:{argb:C.oro}};
    const darkFont={name:'Arial',bold:true,color:{argb:C.oscuro},size:11};
    const border={top:{style:'thin',color:{argb:C.gris}},left:{style:'thin',color:{argb:C.gris}},bottom:{style:'thin',color:{argb:C.gris}},right:{style:'thin',color:{argb:C.gris}}};
    const semanas=getLast13Weeks();
    const isoW=getISOWeek(tod()),isoY=getISOYear(tod());
    // ── Hoja 1: Registro semanal ──────────────────────────────────────────
    const ws1=wb.addWorksheet('Registro semanal',{views:[{showGridLines:false}]});
    ws1.columns=[{key:'semana',width:14},{key:'conv',width:12},{key:'diag_ag',width:14},{key:'diag_re',width:14},{key:'anticipo',width:14},{key:'bonos',width:12},{key:'visitas',width:10},{key:'ingresos',width:12},{key:'ticket',width:12},{key:'pct_obj',width:14}];
    const hdrs=['Semana','Conversaciones','Diag. agendados','Diag. realizados','Reservas anticipo','Bonos (€)','Visitas','Ingresos (€)','Ticket medio (€)','% Objetivo sem.'];
    const hrow=ws1.addRow(hdrs);
    hrow.eachCell(c=>{c.fill=hdrFill;c.font=hdrFont;c.border=border;c.alignment={horizontal:'center'};});
    const rows13=semanas.map(s=>calcMetricasSemana(D,s.year,s.week));
    let totConv=0,totDiagAg=0,totDiagRe=0,totAnt=0,totBon=0,totVis=0,totIng=0;
    rows13.forEach(m=>{
      totConv+=m.conversaciones;totDiagAg+=m.diag_agendados;totDiagRe+=m.diag_realizados;
      totAnt+=m.reservas_anticipo;totBon+=m.bonos;totVis+=m.visitas;totIng+=m.ingresos;
      const pctFmt=(m.pct_objetivo*100).toFixed(1)+'%';
      const row=ws1.addRow([`S${m.week}/${m.year}`,m.conversaciones,m.diag_agendados,m.diag_realizados,m.reservas_anticipo,m.bonos.toFixed(2),m.visitas,m.ingresos.toFixed(2),m.ticket_medio.toFixed(2),pctFmt]);
      // Semáforo en % objetivo
      const pctCell=row.getCell(10);
      const col=m.pct_objetivo>=1?C.verde:m.pct_objetivo>=0.7?C.oro:C.terra;
      pctCell.fill={type:'pattern',pattern:'solid',fgColor:{argb:col}};
      pctCell.font={name:'Arial',bold:true,color:{argb:C.crema},size:10};
      row.eachCell(c=>{c.border=border;c.alignment={horizontal:'center'};if(!c.font)c.font={name:'Arial',size:10};});
    });
    const totVis13=totVis;const totTk=totVis13>0?totIng/totVis13:0;
    const totRow=ws1.addRow(['TOTAL',totConv,totDiagAg,totDiagRe,totAnt,totBon.toFixed(2),totVis13,totIng.toFixed(2),totTk.toFixed(2),'']);
    totRow.eachCell(c=>{c.fill=goldFill;c.font=darkFont;c.border=border;c.alignment={horizontal:'center'};});
    // ── Hoja 2: Panel resumen ─────────────────────────────────────────────
    const ws2=wb.addWorksheet('Panel',{views:[{showGridLines:false}]});
    const obj=D.comercial?.objetivos||{};const com=D.comercial||{};
    const addSection=(title)=>{const r=ws2.addRow([title]);r.getCell(1).fill=hdrFill;r.getCell(1).font=hdrFont;ws2.mergeCells(`A${r.number}:C${r.number}`);};
    const addKV=(k,v)=>{const r=ws2.addRow([k,v]);r.getCell(1).font={name:'Arial',color:{argb:C.gris},size:10};r.getCell(2).font={name:'Arial',bold:true,size:10};r.eachCell(c=>c.border=border);};
    ws2.getColumn('A').width=28;ws2.getColumn('B').width=18;ws2.getColumn('C').width=18;
    ws2.addRow(['CUADRO DE MANDO — ASRAR']).getCell(1).font={name:'Arial',bold:true,size:14,color:{argb:C.oro}};
    ws2.addRow([`Generado: ${new Date().toLocaleDateString('es-ES')} · Semana ${isoW}/${isoY}`]).getCell(1).font={name:'Arial',size:10,color:{argb:C.gris}};
    ws2.addRow([]);
    addSection('PARÁMETROS');
    addKV('Objetivo mensual',fmt(obj.objetivo_mensual||4609));addKV('Objetivo semanal',fmt((obj.objetivo_mensual||4609)/(obj.semanas_mes||4)));addKV('Ticket objetivo',fmt(obj.ticket_objetivo||140));addKV('Visitas/mes objetivo',obj.visitas_objetivo_mes||33);addKV('Techo capacidad (vis/mes)',calcVistasMax(obj));
    ws2.addRow([]);addSection('ESTADO ACTUAL (mes en curso)');
    const mesAct=tod().slice(0,7);const ingMes=(D.transactions||[]).filter(t=>t.type==='income'&&t.date.startsWith(mesAct)).reduce((s,t)=>s+t.amount,0);const visMes=(D.appointments||[]).filter(a=>a.status==='completed'&&a.date.startsWith(mesAct)).length;
    addKV('Ingresos mes actual',fmt(ingMes));addKV('Visitas mes actual',visMes);addKV('Ticket medio real',visMes>0?fmt(ingMes/visMes):'—');addKV('Fase actual',`Fase ${com.fase_actual||'A'} · ${com.palanca_activa||'visitas'}`);addKV('Meses consecutivos en obj.',com.meses_cumplidos_seguidos||0);
    ws2.addRow([]);addSection('EMBUDO (13 semanas)');
    addKV('Conversaciones',totConv);addKV('Diag. agendados',totDiagAg);addKV('Diag. realizados',totDiagRe);addKV('Reservas con anticipo',totAnt);addKV('Visitas realizadas',totVis13);
    addKV('Tasa conv→diag',totConv>0?`${((totDiagAg/totConv)*100).toFixed(0)}%`:'—');addKV('Tasa diag→real',totDiagAg>0?`${((totDiagRe/totDiagAg)*100).toFixed(0)}%`:'—');addKV('Tasa real→reserva',totDiagRe>0?`${((totAnt/totDiagRe)*100).toFixed(0)}%`:'—');
    // ── Hoja 3: Objetivos e histórico ────────────────────────────────────
    const ws3=wb.addWorksheet('Objetivos');
    ws3.getColumn('A').width=20;ws3.getColumn('B').width=20;ws3.getColumn('C').width=20;ws3.getColumn('D').width=20;
    ws3.addRow(['Fecha','Fase','Objetivo anterior','Objetivo nuevo']).eachCell(c=>{c.fill=hdrFill;c.font=hdrFont;c.border=border;});
    (com.historial_hitos||[]).forEach(h=>{ws3.addRow([h.fecha,`Fase ${h.fase} · ${h.palanca}`,fmt(h.objetivo_alcanzado),fmt(h.objetivo_nuevo)]).eachCell(c=>{c.border=border;c.font={name:'Arial',size:10};});});
    if(!(com.historial_hitos||[]).length)ws3.addRow(['Sin hitos registrados aún']);
    // ── Hoja 4: Guía ─────────────────────────────────────────────────────
    const ws4=wb.addWorksheet('Guía');
    ws4.getColumn('A').width=60;
    [['RUTINA SEMANAL — ASRAR'],[''],['Lunes: Registra las conversaciones de la semana anterior en Comercial → Conversaciones'],['Miércoles: Revisa el Cuadro de Mando en Comercial → Métricas y compara con objetivo semanal'],['Viernes: Descarga este Excel, guárdalo en Google Drive con el nombre de la semana'],[''],['CÓMO INTERPRETAR EL SEMÁFORO'],['Verde (≥100%): objetivo cumplido. Mantén el ritmo.'],['Ámbar (70–99%): cerca. Activa palanca de captación.'],['Rojo (<70%): alerta. Revisa embudo y detecta dónde se pierde.'],[''],['MOTOR DE OBJETIVOS'],['El sistema acumula meses en objetivo. Cuando llevas 2 meses seguidos cumpliendo la meta,'],['propone automáticamente escalar la palanca correcta según la fase en que estés.'],['Acepta o ajusta la propuesta — nunca se aplica sin tu confirmación.']].forEach(([t])=>{const r=ws4.addRow([t]);if(t.startsWith('RUTINA')||t.startsWith('CÓMO')||t.startsWith('MOTOR'))r.getCell(1).font={name:'Arial',bold:true,size:12,color:{argb:C.oro}};else r.getCell(1).font={name:'Arial',size:10};});
    // Descargar
    const buf=await wb.xlsx.writeBuffer();
    const blob=new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`Cuadro_Mando_Asrar_S${isoW}_${isoY}.xlsx`;a.click();URL.revokeObjectURL(a.href);
  };

  // De dónde nos conoció cada clienta: dato de la ficha o, si falta, el de su cita más antigua que lo tenga
  const heardOf=c=>{
    if(c.heardFrom)return heardLabel(c.heardFrom,c.heardFromOther)||'';
    const ap=(D.appointments||[]).filter(x=>x.heardFrom&&(x.clientId===c.id||(c.email&&x.email&&x.email.toLowerCase()===c.email.toLowerCase()))).sort((x,y)=>(x.createdAt||x.date||'').localeCompare(y.createdAt||y.date||''))[0];
    return ap?heardLabel(ap.heardFrom,ap.heardFromOther):'';
  };
  const exportCSV=()=>{
    let rows=[];
    const biz='ShinyCandle';
    if(type==='financiero'){
      const compA=appts.filter(a=>a.status==='completed');
      const ticket=compA.length?compA.reduce((s,a)=>s+a.price,0)/compA.length:0;
      rows=[
        ['RESUMEN'],[`Período: ${periodLabel}`],[`Ingresos: ${fmt(totalInc)}`],[`Gastos: ${fmt(totalExp)}`],[`Beneficio neto: ${fmt(totalInc-totalExp)}`],[`Ticket medio: ${compA.length?fmt(ticket):'—'}`],[],
        ['Fecha','Tipo','Categoría','Descripción','Método','Importe (€)'],...txs.map(t=>[t.date,t.type==='income'?'Ingreso':'Gasto',t.category,t.description,t.method,(t.type==='income'?1:-1)*t.amount])
      ];
    } else if(type==='servicios'){
      const svcMap={};
      appts.filter(a=>a.status!=='cancelled').forEach(a=>{const k=a.serviceName||'Sin nombre';svcMap[k]=svcMap[k]||{count:0,revenue:0};svcMap[k].count++;svcMap[k].revenue+=a.price||0;});
      const compA=appts.filter(a=>a.status==='completed');
      const ticket=compA.length?compA.reduce((s,a)=>s+a.price,0)/compA.length:0;
      rows=[
        ['RESUMEN'],[`Período: ${periodLabel}`],[`Citas completadas: ${compA.length}`],[`Ticket medio: ${compA.length?fmt(ticket):'—'}`],[],
        ['Servicio','Nº Citas','Ingresos (€)','Ticket medio (€)'],...Object.entries(svcMap).sort((a,b)=>b[1].revenue-a[1].revenue).map(([n,{count,revenue}])=>[n,count,revenue.toFixed(2),(count>0?revenue/count:0).toFixed(2)])
      ];
    } else if(type==='empleadas'){
      rows=[['Empleada','Rol','Citas período','Completadas','Facturado (€)','Comisión (€)'],...(D.staff||[]).map(s=>{const sa=appts.filter(a=>a.staffId===s.id&&a.status!=='cancelled');const comp=sa.filter(a=>a.status==='completed');const rev=comp.reduce((sum,a)=>sum+a.price,0);return[s.name,s.role,sa.length,comp.length,rev.toFixed(2),(rev*(s.commission||10)/100).toFixed(2)];})];
    } else if(type==='clientes'){
      const cl=[...(D.clients||[])].sort((a,b)=>(b.totalSpent||0)-(a.totalSpent||0));
      const byH={};cl.forEach(c=>{const h=heardOf(c)||'Sin dato';byH[h]=(byH[h]||0)+1;});
      rows=[['Nombre','Email','Teléfono','Nos conoció por','Visitas totales','Total gastado (€)','Última visita','Notas'],...cl.map(c=>[c.name,c.email||'',c.phone||'',heardOf(c)||'Sin dato',c.visits||0,(c.totalSpent||0).toFixed(2),c.lastVisit||'',c.notes||'']),[],['¿DE DÓNDE NOS CONOCEN?','Clientas'],...Object.entries(byH).sort((a,b)=>b[1]-a[1]).map(([k,v])=>[k,v])];
    } else if(type==='stock'){
      rows=[['Artículo','Categoría','Cantidad','Unidad','Mínimo','Coste/ud (€)','Valor total (€)','Estado'],...(D.inventory||[]).map(i=>[i.name,i.category,i.quantity,i.unit,i.minQuantity,i.cost.toFixed(2),(i.quantity*i.cost).toFixed(2),i.quantity<=i.minQuantity?'BAJO':'OK'])];
    }
    const csv=rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(';')).join('\n');
    const blob=new Blob([''+csv],{type:'text/csv;charset=utf-8'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);
    a.download=`ShinyCandle_${typeLabel}_${periodLabel}_${tod()}.csv`;
    a.click();URL.revokeObjectURL(a.href);
  };

  // ── Exportar PDF (ventana de impresión) ────────────────────────────────────
  const exportPDF=()=>{
    const rows=[];
    const header=`<style>body{font-family:Arial,sans-serif;padding:20px;color:#000}h1{color:#B8924A}h2{color:#555;font-size:14px}table{width:100%;border-collapse:collapse;margin:10px 0}th{background:#B8924A;color:#fff;padding:8px;text-align:left}td{padding:7px;border-bottom:1px solid #eee}.kpis{display:flex;gap:16px;flex-wrap:wrap;margin:14px 0}.kpi{background:#f9f5ef;border-radius:8px;padding:12px 16px;min-width:140px}.kpi-label{font-size:11px;color:#888;text-transform:uppercase;letter-spacing:1px}.kpi-val{font-size:22px;font-weight:bold;color:#B8924A}</style>`;
    const biz='<h1>✦ ShinyCandle</h1><p style="color:#888;font-size:12px">Moroccan Hair Spa & Hammam · Barcelona</p>';
    const info=`<p style="font-size:12px;color:#888">Informe: <b>${typeLabel}</b> · Período: <b>${periodLabel}</b> · Generado: ${new Date().toLocaleDateString('es-ES')}</p><hr/>`;
    let body='';
    const compA=appts.filter(a=>a.status==='completed');
    const ticket=compA.length?compA.reduce((s,a)=>s+a.price,0)/compA.length:0;
    if(type==='financiero'){
      const byM={};inc.forEach(t=>{byM[t.method]=(byM[t.method]||0)+t.amount;});
      const byC={};exp.forEach(t=>{byC[t.category]=(byC[t.category]||0)+t.amount;});
      body=`<div class="kpis"><div class="kpi"><div class="kpi-label">Ingresos</div><div class="kpi-val">${fmt(totalInc)}</div></div><div class="kpi"><div class="kpi-label">Gastos</div><div class="kpi-val" style="color:#C4622D">${fmt(totalExp)}</div></div><div class="kpi"><div class="kpi-label">Beneficio neto</div><div class="kpi-val" style="color:${totalInc>=totalExp?'#2A7A6F':'#C4622D'}">${fmt(totalInc-totalExp)}</div></div><div class="kpi"><div class="kpi-label">Ticket medio</div><div class="kpi-val">${compA.length?fmt(ticket):'—'}</div></div></div>
      <h2>Ingresos por método</h2><table><tr><th>Método</th><th>Importe</th></tr>${Object.entries(byM).sort((a,b)=>b[1]-a[1]).map(([m,v])=>`<tr><td>${m}</td><td>${fmt(v)}</td></tr>`).join('')}</table>
      <h2>Gastos por categoría</h2><table><tr><th>Categoría</th><th>Importe</th></tr>${Object.entries(byC).sort((a,b)=>b[1]-a[1]).map(([cat,v])=>`<tr><td>${cat}</td><td>${fmt(v)}</td></tr>`).join('')}</table>
      <h2>Detalle de transacciones</h2><table><tr><th>Fecha</th><th>Tipo</th><th>Categoría</th><th>Descripción</th><th>Método</th><th>Importe</th></tr>${txs.slice(0,100).map(t=>`<tr><td>${t.date}</td><td>${t.type==='income'?'Ingreso':'Gasto'}</td><td>${t.category}</td><td>${t.description}</td><td>${t.method}</td><td style="color:${t.type==='income'?'#2A7A6F':'#C4622D'}">${t.type==='income'?'+':'-'}${fmt(t.amount)}</td></tr>`).join('')}</table>`;
    } else if(type==='servicios'){
      const sm={};appts.filter(a=>a.status!=='cancelled').forEach(a=>{const k=a.serviceName||'—';sm[k]=sm[k]||{count:0,rev:0};sm[k].count++;sm[k].rev+=a.price||0;});
      body=`<div class="kpis"><div class="kpi"><div class="kpi-label">Completadas</div><div class="kpi-val">${compA.length}</div></div><div class="kpi"><div class="kpi-label">Ticket medio</div><div class="kpi-val">${compA.length?fmt(ticket):'—'}</div></div><div class="kpi"><div class="kpi-label">Facturado</div><div class="kpi-val">${fmt(compA.reduce((s,a)=>s+a.price,0))}</div></div></div>
      <table><tr><th>Servicio</th><th>Citas</th><th>Ingresos</th><th>Ticket medio</th></tr>${Object.entries(sm).sort((a,b)=>b[1].rev-a[1].rev).map(([n,{count,rev}])=>`<tr><td>${n}</td><td>${count}</td><td>${fmt(rev)}</td><td>${fmt(rev/count)}</td></tr>`).join('')}</table>`;
    } else if(type==='empleadas'){
      body=`<table><tr><th>Empleada</th><th>Rol</th><th>Citas</th><th>Completadas</th><th>Facturado</th><th>Comisión</th></tr>${(D.staff||[]).map(s=>{const sa=appts.filter(a=>a.staffId===s.id&&a.status!=='cancelled');const comp=sa.filter(a=>a.status==='completed');const rev=comp.reduce((sum,a)=>sum+a.price,0);return`<tr><td>${s.name}</td><td>${s.role}</td><td>${sa.length}</td><td>${comp.length}</td><td>${fmt(rev)}</td><td>${fmt(rev*(s.commission||10)/100)}</td></tr>`;}).join('')}</table>`;
    } else if(type==='clientes'){
      body=`<div class="kpis"><div class="kpi"><div class="kpi-label">Total clientas</div><div class="kpi-val">${(D.clients||[]).length}</div></div><div class="kpi"><div class="kpi-label">Gasto medio</div><div class="kpi-val">${fmt((D.clients||[]).reduce((s,c)=>s+(c.totalSpent||0),0)/Math.max((D.clients||[]).length,1))}</div></div></div>
      <h2>¿De dónde nos conocen?</h2><table><tr><th>Canal</th><th>Clientas</th></tr>${(()=>{const byH={};(D.clients||[]).forEach(c=>{const h=heardOf(c)||'Sin dato';byH[h]=(byH[h]||0)+1;});return Object.entries(byH).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<tr><td>${k}</td><td>${v}</td></tr>`).join('');})()}</table>
      <h2>Detalle de clientas</h2><table><tr><th>Nombre</th><th>Email</th><th>Teléfono</th><th>Nos conoció por</th><th>Visitas</th><th>Total gastado</th><th>Última visita</th></tr>${[...(D.clients||[])].sort((a,b)=>(b.totalSpent||0)-(a.totalSpent||0)).map(c=>`<tr><td>${c.name}</td><td>${c.email||''}</td><td>${c.phone||''}</td><td>${heardOf(c)||'—'}</td><td>${c.visits||0}</td><td>${fmt(c.totalSpent||0)}</td><td>${c.lastVisit||'—'}</td></tr>`).join('')}</table>`;
    } else if(type==='stock'){
      body=`<div class="kpis"><div class="kpi"><div class="kpi-label">Ítems</div><div class="kpi-val">${(D.inventory||[]).length}</div></div><div class="kpi"><div class="kpi-label">Stock bajo</div><div class="kpi-val" style="color:#C4622D">${(D.inventory||[]).filter(i=>i.quantity<=i.minQuantity).length}</div></div><div class="kpi"><div class="kpi-label">Valor total</div><div class="kpi-val">${fmt((D.inventory||[]).reduce((s,i)=>s+(i.quantity*i.cost),0))}</div></div></div>
      <table><tr><th>Artículo</th><th>Categoría</th><th>Cantidad</th><th>Mínimo</th><th>Valor</th><th>Estado</th></tr>${(D.inventory||[]).map(i=>`<tr><td>${i.name}</td><td>${i.category}</td><td>${i.quantity} ${i.unit}</td><td>${i.minQuantity}</td><td>${fmt(i.quantity*i.cost)}</td><td style="color:${i.quantity<=i.minQuantity?'#C4622D':'#2A7A6F'}">${i.quantity<=i.minQuantity?'⚠ BAJO':'✓ OK'}</td></tr>`).join('')}</table>`;
    }
    const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>ShinyCandle - ${typeLabel}</title>${header}</head><body>${biz}${info}${body}<p style="font-size:10px;color:#ccc;margin-top:30px;text-align:center">© ShinyCandle · Generado el ${new Date().toLocaleDateString('es-ES')}</p><script>window.onload=()=>window.print()</script></body></html>`;
    const w=window.open('','_blank','width=900,height=700');
    w.document.write(html);w.document.close();
  };

  return(
    <div>
      <AHead title="Informes Automáticos" action={
        <div style={{display:'flex',gap:8}}>
          <ABtn ch={<><Activity size={13}/>Cuadro Mando .xlsx</>} onClick={exportCuadroMando} v="success" sz="sm"/>
          <ABtn ch={<><FileText size={13}/>PDF</>} onClick={exportPDF} v="secondary" sz="sm"/>
          <ABtn ch={<><Archive size={13}/>CSV</>} onClick={exportCSV} v="ghost" sz="sm"/>
        </div>
      }/>
      <div style={{display:'flex',gap:8,marginBottom:18,flexWrap:'wrap'}}>
        <div style={{display:'flex',gap:4,background:ADM.sf2,borderRadius:10,padding:4,flexWrap:'wrap'}}>
          {TYPES.map(([k,l])=><button key={k} onClick={()=>setType(k)} style={{padding:'7px 12px',border:'none',borderRadius:8,background:type===k?ADM.gold:'transparent',color:type===k?'#0A0A0A':ADM.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap'}}>{l}</button>)}
        </div>
                <div style={{display:'flex',gap:4,background:ADM.sf2,borderRadius:10,padding:4,flexWrap:'wrap'}}>
          {PERIODS.map(([k,l])=><button key={k} onClick={()=>setPeriod(k)} style={{padding:'7px 12px',border:'none',borderRadius:8,background:period===k?ADM.sf:'transparent',color:period===k?ADM.text:ADM.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>)}
          <button onClick={()=>setPeriod('custom')} style={{padding:'7px 12px',border:'none',borderRadius:8,background:period==='custom'?ADM.sf:'transparent',color:period==='custom'?ADM.gold:ADM.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>📅 Personalizado</button>
        </div>
        {period==='custom'&&(
          <div style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',padding:'10px 14px',background:ADM.sf2,borderRadius:10,border:`1px solid ${ADM.gold}33`}}>
            <div style={{display:'flex',alignItems:'center',gap:8}}>
              <span style={{fontSize:12,color:ADM.muted}}>Desde</span>
              <input type="date" value={dateFrom} onChange={e=>setDateFrom(e.target.value)} style={{...inp,width:'auto',padding:'6px 10px',fontSize:12}}/>
            </div>
            <div style={{display:'flex',alignItems:'center',gap:8}}>
              <span style={{fontSize:12,color:ADM.muted}}>Hasta</span>
              <input type="date" value={dateTo} onChange={e=>setDateTo(e.target.value)} style={{...inp,width:'auto',padding:'6px 10px',fontSize:12}}/>
            </div>
            <div style={{fontSize:11,color:ADM.gold}}>
              {dateFrom&&dateTo?`${dateFrom} → ${dateTo}`:''}
            </div>
          </div>
        )}
      </div>

      {type==='financiero'&&(()=>{
        const byMethod={};inc.forEach(t=>{byMethod[t.method]=(byMethod[t.method]||0)+t.amount;});
        const byExpCat={};exp.forEach(t=>{byExpCat[t.category]=(byExpCat[t.category]||0)+t.amount;});
        return(<div>
          {(()=>{const compA=appts.filter(a=>a.status==='completed');const ticket=compA.length?compA.reduce((s,a)=>s+a.price,0)/compA.length:0;return(<StatGrid items={[{label:'Ingresos',value:fmt(totalInc),color:ADM.teal},{label:'Gastos',value:fmt(totalExp),color:ADM.terra},{label:'Beneficio neto',value:fmt(totalInc-totalExp),color:totalInc>=totalExp?ADM.gold:ADM.terra},{label:'Ticket medio',value:compA.length?fmt(ticket):'—',color:ADM.gold},{label:'Transacciones',value:inc.length+exp.length,color:ADM.muted}]}/>);})()}
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:16}}>
            <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:16}}>Ingresos por método</div>{Object.entries(byMethod).sort((a,b)=>b[1]-a[1]).map(([m,v])=><Bar key={m} label={m} value={v} max={totalInc} color={ADM.teal} sub={`${((v/totalInc)*100).toFixed(0)}%`}/>)}{Object.keys(byMethod).length===0&&<div style={{color:ADM.muted,fontSize:13}}>Sin ingresos en este período</div>}</>}/>
            <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:16}}>Gastos por categoría</div>{Object.entries(byExpCat).sort((a,b)=>b[1]-a[1]).map(([cat,v])=><Bar key={cat} label={cat} value={v} max={totalExp} color={ADM.terra} sub={`${((v/totalExp)*100).toFixed(0)}%`}/>)}{Object.keys(byExpCat).length===0&&<div style={{color:ADM.muted,fontSize:13}}>Sin gastos en este período</div>}</>}/>
          </div>
        </div>);
      })()}

      {type==='servicios'&&(()=>{
        const svcMap={};
        appts.filter(a=>a.status!=='cancelled').forEach(a=>{const k=a.serviceName||'Sin nombre';svcMap[k]=svcMap[k]||{count:0,revenue:0};svcMap[k].count++;svcMap[k].revenue+=a.price||0;});
        const sorted=Object.entries(svcMap).sort((a,b)=>b[1].revenue-a[1].revenue);
        const maxRev=sorted[0]?.[1]?.revenue||1;
        const totalA=appts.filter(a=>a.status!=='cancelled').length;
        const comp=appts.filter(a=>a.status==='completed').length;
        const canc=appts.filter(a=>a.status==='cancelled').length;
        return(<div>
          {(()=>{const compA=appts.filter(a=>a.status==='completed');const ticket=compA.length?compA.reduce((s,a)=>s+a.price,0)/compA.length:0;return(<StatGrid items={[{label:'Citas',value:totalA,color:ADM.teal},{label:'Completadas',value:comp,color:ADM.gold},{label:'Canceladas',value:canc,color:ADM.terra},{label:'Ticket medio',value:compA.length?fmt(ticket):'—',color:ADM.gold},{label:'Facturado',value:fmt(compA.reduce((s,a)=>s+a.price,0)),color:ADM.teal}]}/>);})()}
          <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:16}}>Servicios más solicitados</div>{sorted.length===0&&<div style={{color:ADM.muted,fontSize:13}}>Sin citas en este período</div>}{sorted.map(([name,{count,revenue}])=>(
            <div key={name} style={{marginBottom:14}}><div style={{display:'flex',justifyContent:'space-between',marginBottom:5}}><span style={{fontSize:13,color:ADM.text}}>{name}</span><div><span style={{fontSize:13,fontWeight:700,color:ADM.gold}}>{fmt(revenue)}</span><span style={{fontSize:11,color:ADM.muted,marginLeft:8}}>{count} cita{count!==1?'s':''}</span></div></div><div style={{height:7,background:ADM.sf2,borderRadius:4,overflow:'hidden'}}><div style={{height:'100%',width:`${(revenue/maxRev)*100}%`,background:ADM.gold,borderRadius:4}}/></div></div>
          ))}</>}/>
        </div>);
      })()}

      {type==='empleadas'&&(()=>(
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          {(D.staff||[]).map((s,i)=>{
            const col=[ADM.gold,ADM.teal,ADM.terra,'#9B7FD4','#5B9BD4'][i%5];
            const sAppts=appts.filter(a=>a.staffId===s.id&&a.status!=='cancelled');
            const comp=sAppts.filter(a=>a.status==='completed');
            const rev=comp.reduce((sum,a)=>sum+a.price,0);
            const comm=rev*(s.commission||10)/100;
            const allComp=(D.appointments||[]).filter(a=>a.staffId===s.id&&a.status==='completed');
            const allRev=allComp.reduce((sum,a)=>sum+a.price,0);
            return(<ABox key={s.id} sx={{borderLeft:`3px solid ${col}`}} ch={<>
              <div style={{display:'flex',alignItems:'center',gap:10,marginBottom:12}}>
                <div style={{width:40,height:40,borderRadius:'50%',background:`${col}20`,display:'flex',alignItems:'center',justifyContent:'center',color:col,fontFamily:"'Playfair Display',serif",fontSize:17,fontWeight:700}}>{s.name[0]}</div>
                <div><div style={{fontWeight:600,fontSize:14}}>{s.name}</div><div style={{fontSize:11,color:col}}>{s.role}</div></div>
              </div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:10}}>
                {[['Citas',sAppts.length,ADM.teal],['Completadas',comp.length,ADM.gold],['Facturado',fmt(rev),col],['Comisión',fmt(comm),ADM.terra]].map(([l,v,c])=>(
                  <div key={l} style={{background:ADM.sf2,borderRadius:8,padding:'10px 12px'}}><div style={{fontSize:9,color:ADM.muted,marginBottom:4,letterSpacing:1,textTransform:'uppercase'}}>{l}</div><div style={{fontSize:15,fontWeight:700,color:c}}>{v}</div></div>
                ))}
              </div>
              <div style={{marginTop:8,fontSize:11,color:ADM.muted}}>Histórico: {allComp.length} citas completadas · {fmt(allRev)} generado en total</div>
            </>}/>);
          })}
        </div>
      ))()}

      {type==='clientes'&&(()=>{
        const clients=D.clients||[];
        const sorted=[...clients].sort((a,b)=>(b.totalSpent||0)-(a.totalSpent||0));
        const newM=clients.filter(c=>c.createdAt?.startsWith(`${yr}-${mo}`)).length;
        const avg=clients.length?clients.reduce((s,c)=>s+(c.totalSpent||0),0)/clients.length:0;
        const maxSpent=sorted[0]?.totalSpent||1;
        return(<div>
          <StatGrid items={[{label:'Total clientes',value:clients.length,color:ADM.teal},{label:'Nuevas este mes',value:newM,color:ADM.gold},{label:'Gasto medio',value:fmt(avg),color:ADM.terra},{label:'VIP',value:clients.filter(c=>c.notes?.includes('VIP')).length,color:'#9B7FD4'}]}/>
          {(()=>{const cnt={};clients.forEach(c=>{const k=c.heardFrom||'sin';cnt[k]=(cnt[k]||0)+1;});const rows=Object.entries(cnt).sort((a,b)=>b[1]-a[1]);const mx=rows[0]?.[1]||1;
            return(<ABox sx={{marginBottom:16}} ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:4}}>📣 ¿De dónde nos conocen?</div><div style={{fontSize:11,color:ADM.muted,marginBottom:14}}>Clientas por origen (preguntado al reservar en la web)</div>{rows.map(([k,n])=>(
              <div key={k} style={{display:'flex',alignItems:'center',gap:10,marginBottom:8}}>
                <div style={{width:170,fontSize:12,flexShrink:0}}>{k==='sin'?'Sin indicar':(HEARD_OPTS.find(o=>o[0]===k)?.[1]||k)}</div>
                <div style={{flex:1,height:7,background:ADM.sf2,borderRadius:4}}><div style={{height:'100%',width:`${(n/mx)*100}%`,background:k==='sin'?ADM.muted:ADM.gold,borderRadius:4}}/></div>
                <div style={{width:70,textAlign:'right',fontSize:12,fontWeight:700,color:ADM.gold}}>{n} · {Math.round(n/clients.length*100)}%</div>
              </div>))}</>}/>);})()}
          <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:16}}>Top clientas por gasto total</div>{sorted.slice(0,10).map((c,i)=>(
            <div key={c.id} style={{display:'flex',alignItems:'center',gap:12,padding:'8px 0',borderBottom:`1px solid ${ADM.bd}`}}>
              <div style={{width:22,height:22,borderRadius:'50%',background:`${ADM.gold}20`,display:'flex',alignItems:'center',justifyContent:'center',color:ADM.gold,fontSize:11,fontWeight:700,flexShrink:0}}>{i+1}</div>
              <div style={{width:30,height:30,borderRadius:'50%',background:`${ADM.gold}15`,display:'flex',alignItems:'center',justifyContent:'center',color:ADM.gold,fontFamily:"'Playfair Display',serif",fontSize:13,fontWeight:700,flexShrink:0}}>{c.name[0]}</div>
              <div style={{flex:1,minWidth:0}}><div style={{fontSize:13,fontWeight:600}}>{c.name}</div><div style={{fontSize:11,color:ADM.muted}}>{c.visits} visitas · última: {c.lastVisit||'—'}</div></div>
              <div style={{textAlign:'right',flexShrink:0}}><div style={{fontSize:14,fontWeight:700,color:ADM.gold}}>{fmt(c.totalSpent||0)}</div>{c.notes?.includes('VIP')&&<span style={{fontSize:10,color:ADM.gold,background:`${ADM.gold}15`,padding:'1px 6px',borderRadius:10}}>VIP</span>}</div>
              <div style={{width:60}}><div style={{height:5,background:ADM.sf2,borderRadius:3}}><div style={{height:'100%',width:`${((c.totalSpent||0)/maxSpent)*100}%`,background:ADM.gold,borderRadius:3}}/></div></div>
            </div>
          ))}</>}/>
        </div>);
      })()}

      {type==='stock'&&(()=>{
        const inv=D.inventory||[];
        const low=inv.filter(i=>i.quantity<=i.minQuantity);
        const ok=inv.filter(i=>i.quantity>i.minQuantity);
        const valorTotal=inv.reduce((s,i)=>s+(i.quantity*i.cost),0);
        return(<div>
          <StatGrid items={[{label:'Ítems en stock',value:inv.length,color:ADM.teal},{label:'Stock bajo urgente',value:low.length,color:ADM.terra},{label:'Valor total stock',value:fmt(valorTotal),color:ADM.gold},{label:'Proveedores',value:(D.suppliers||[]).length,color:'#9B7FD4'}]}/>
          {low.length>0&&<ABox sx={{border:`1px solid ${ADM.terra}33`,marginBottom:16,background:`${ADM.terra}06`}} ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14,color:ADM.terra}}>Ítems a reponer urgente</div>{low.map(i=>{const sup=(D.suppliers||[]).find(s=>s.id===i.supplierId);return(<div key={i.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'8px 0',borderBottom:`1px solid ${ADM.bd}`}}><div><div style={{fontSize:13,fontWeight:600}}>{i.name}</div><div style={{fontSize:11,color:ADM.muted}}>{i.category}{sup?` · ${sup.name}`:''}</div></div><div style={{textAlign:'right'}}><div style={{fontSize:13,fontWeight:700,color:ADM.terra}}>{i.quantity}/{i.minQuantity} {i.unit}</div><div style={{fontSize:11,color:ADM.muted}}>Valor: {fmt(i.quantity*i.cost)}</div></div></div>);})}</>}/>}
          <ABox ch={<><div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>Inventario completo</div>{ok.map(i=>(
            <div key={i.id} style={{display:'flex',alignItems:'center',gap:12,padding:'7px 0',borderBottom:`1px solid ${ADM.bd}`}}>
              <div style={{flex:1,minWidth:0}}><div style={{fontSize:13}}>{i.name}</div><div style={{fontSize:11,color:ADM.muted}}>{i.category}</div></div>
              <div style={{textAlign:'right',flexShrink:0}}><div style={{fontSize:13,fontWeight:600,color:ADM.text}}>{i.quantity} {i.unit}</div><div style={{fontSize:11,color:ADM.muted}}>{fmt(i.quantity*i.cost)}</div></div>
              <div style={{width:70}}><div style={{height:5,background:ADM.sf2,borderRadius:3,overflow:'hidden'}}><div style={{height:'100%',width:`${Math.min(100,(i.quantity/Math.max(i.minQuantity*3,1))*100)}%`,background:ADM.teal,borderRadius:3}}/></div></div>
            </div>
          ))}</>}/>
        </div>);
      })()}
    </div>
  );
}

// ============================================================
// FACTURA / TICKET — generación e impresión en tiempo real
// ============================================================
function FacturaModal({appt,cierreData,D,onClose}){
  // appt = cita ya cobrada, o cierreData = { items, method, total, tip, clientName, date }
  const data = cierreData || {
    items:[{desc: appt.serviceName, qty:1, price: appt.price}],
    method: appt.lastMethod||'—', total: appt.price,
    tip:0, clientName: appt.clientName, date: appt.date,
    staffName: appt.staffName
  };
  const num = `SC-${Date.now().toString().slice(-6)}`;
  const biz = {
    name:'ShinyCandle', subtitle:'Moroccan Hair Spa & Hammam',
    address:'C/ Sant Antoni Maria Claret 79, Barcelona', nif:'26333541-J',
    email:'shinycandle.adm@gmail.com', tel:'+34 605 010 487',
  };
  const [type,setType]=useState('ticket'); // 'ticket' | 'factura'

  const print=()=>{
    const w=window.open('','_blank','width=420,height=700');
    const content=document.getElementById('sc-printable').innerHTML;
    w.document.write(`<html><head><title>ShinyCandle</title><style>
      *{box-sizing:border-box;margin:0;padding:0;font-family:'Courier New',monospace}
      body{background:#fff;color:#000;padding:20px;max-width:380px;margin:0 auto}
      .title{font-size:18px;font-weight:bold;text-align:center}
      .sub{font-size:11px;text-align:center;color:#555;margin-bottom:4px}
      .sep{border-top:1px dashed #000;margin:10px 0}
      .row{display:flex;justify-content:space-between;font-size:12px;margin:3px 0}
      .total-row{display:flex;justify-content:space-between;font-size:15px;font-weight:bold;margin-top:8px;border-top:1px solid #000;padding-top:6px}
      .footer{font-size:10px;text-align:center;color:#777;margin-top:14px}
      .label{font-size:10px;color:#777}
      h3{font-size:12px;margin-bottom:6px;text-transform:uppercase;letter-spacing:1px}
    </style></head><body>${content}<script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  };

  const G=ADM.gold;
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.85)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:300,backdropFilter:'blur(4px)',padding:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:ADM.sf,border:`1px solid ${ADM.bd}`,borderRadius:20,padding:26,width:480,maxHeight:'92vh',overflowY:'auto'}}>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:18}}>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:20}}>Generar documento</div>
          <button onClick={onClose} style={{background:'none',border:'none',color:ADM.muted,cursor:'pointer'}}><X size={18}/></button>
        </div>

        {/* Selector tipo */}
        <div style={{display:'flex',gap:8,marginBottom:18}}>
          {[['ticket','🧾 Ticket'],['factura','📄 Factura']].map(([k,l])=>(
            <button key={k} onClick={()=>setType(k)} style={{flex:1,padding:'10px',border:`2px solid ${type===k?G:ADM.bd}`,borderRadius:12,background:type===k?`${G}15`:'transparent',color:type===k?G:ADM.muted,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>
          ))}
        </div>

        {/* Preview */}
        <div id="sc-printable" style={{background:'#fff',color:'#000',borderRadius:12,padding:'20px 18px',fontFamily:"'Courier New',monospace",fontSize:12,border:`2px solid ${ADM.bd}`}}>
          {/* Cabecera */}
          <div style={{textAlign:'center',marginBottom:10}}>
            <div style={{fontSize:18,fontWeight:'bold'}}>{biz.name}</div>
            <div style={{fontSize:10,color:'#555',marginBottom:2}}>{biz.subtitle}</div>
            <div style={{fontSize:10,color:'#555'}}>{biz.address}</div>
            {type==='factura'&&<div style={{fontSize:10,color:'#555'}}>NIF: {biz.nif}</div>}
            <div style={{fontSize:10,color:'#555'}}>{biz.tel} · {biz.email}</div>
          </div>
          <div style={{borderTop:'1px dashed #000',margin:'8px 0'}}/>

          {/* Datos doc */}
          <div style={{marginBottom:8}}>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:11}}>
              <span style={{color:'#777'}}>{type==='factura'?'Nº Factura':'Nº Ticket'}</span>
              <span style={{fontWeight:'bold'}}>{num}</span>
            </div>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:11}}>
              <span style={{color:'#777'}}>Fecha</span>
              <span>{data.date||tod()}</span>
            </div>
            {type==='factura'&&<div style={{display:'flex',justifyContent:'space-between',fontSize:11}}>
              <span style={{color:'#777'}}>Cliente</span>
              <span>{data.clientName}</span>
            </div>}
            {data.staffName&&<div style={{display:'flex',justifyContent:'space-between',fontSize:11}}>
              <span style={{color:'#777'}}>Atendido por</span>
              <span>{data.staffName}</span>
            </div>}
          </div>
          <div style={{borderTop:'1px dashed #000',margin:'8px 0'}}/>

          {/* Líneas */}
          <div style={{marginBottom:8}}>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:10,color:'#777',marginBottom:4}}>
              <span>Concepto</span><span>Importe</span>
            </div>
            {(data.items||[]).map((item,i)=>(
              <div key={i} style={{display:'flex',justifyContent:'space-between',fontSize:12,margin:'3px 0'}}>
                <span>{item.qty>1?`${item.desc} x${item.qty}`:item.desc}</span>
                <span>{fmt(item.price*(item.qty||1))}</span>
              </div>
            ))}
            {data.tip>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,margin:'3px 0'}}>
              <span>Propina</span><span>{fmt(data.tip)}</span>
            </div>}
          </div>
          <div style={{borderTop:'1px solid #000',paddingTop:6}}>
            {type==='factura'&&<>
              <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'#777',margin:'2px 0'}}>
                <span>Base imponible (21% IVA)</span>
                <span>{fmt((data.total||0)/1.21)}</span>
              </div>
              <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'#777',margin:'2px 0'}}>
                <span>IVA (21%)</span>
                <span>{fmt((data.total||0)-(data.total||0)/1.21)}</span>
              </div>
            </>}
            <div style={{display:'flex',justifyContent:'space-between',fontSize:16,fontWeight:'bold',marginTop:4}}>
              <span>TOTAL</span><span>{fmt(data.total||0)}</span>
            </div>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'#777',marginTop:3}}>
              <span>Método de pago</span><span style={{textTransform:'capitalize'}}>{data.method||'—'}</span>
            </div>
          </div>
          <div style={{borderTop:'1px dashed #000',margin:'10px 0'}}/>
          <div style={{textAlign:'center',fontSize:10,color:'#777',lineHeight:1.6}}>
            ¡Gracias por tu visita! ✦<br/>
            Presenta este {type} para cualquier consulta.<br/>
            {biz.email}
          </div>
        </div>

        <div style={{display:'flex',gap:10,marginTop:16}}>
          <ABtn ch="Cancelar" onClick={onClose} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
          <ABtn ch={<><FileText size={14}/>Imprimir / Guardar PDF</>} onClick={print} sx={{flex:2,justifyContent:'center'}}/>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// CONTROL DE PRESENCIA / FICHAJE
// ============================================================
function AdminPresencia({D,commit,ask}){
  const now=new Date(),t=tod();
  const [selStaff,setSelStaff]=useState('');
  const [view,setView]=useState('hoy');
  const TC={entrada:ADM.teal,salida:ADM.terra,pausa:ADM.gold,vuelta:'#9B7FD4'};
  const TL={entrada:'✅ Entrada',salida:'🚪 Salida',pausa:'⏸ Pausa',vuelta:'▶ Vuelta'};
  const fichar=type=>{
    if(!selStaff)return alert('Selecciona una empleada.');
    const st=(D.staff||[]).find(s=>s.id===+selStaff);
    const hora=now.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'});
    commit({...D,fichajes:[...(D.fichajes||[]),{id:Date.now(),staffId:+selStaff,staffName:st?.name||'',date:t,hora,type,ts:now.getTime()}]});
  };
  const calcH=fs=>{
    const sorted=[...fs].sort((a,b)=>a.ts-b.ts);
    let total=0,last=null;
    sorted.forEach(f=>{if(f.type==='entrada'||f.type==='vuelta')last=f.ts;else if((f.type==='salida'||f.type==='pausa')&&last){total+=f.ts-last;last=null;}});
    if(last)total+=now.getTime()-last;
    const h=Math.floor(total/3600000),m=Math.floor((total%3600000)/60000);
    return total>0?`${h}h ${m}min`:'-';
  };
  const mo=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const fichajes=D.fichajes||[];
  const filtered=fichajes.filter(f=>view==='hoy'?f.date===t:view==='semana'?new Date(f.date)>=new Date(now-7*86400000):f.date.startsWith(mo));
  const grouped={};
  filtered.forEach(f=>{const k=`${f.staffId}_${f.date}`;if(!grouped[k])grouped[k]={staffId:f.staffId,staffName:f.staffName,date:f.date,fs:[]};grouped[k].fs.push(f);});
  const rows=Object.values(grouped).sort((a,b)=>b.date.localeCompare(a.date));
  const estadoHoy=sid=>{ const h=fichajes.filter(f=>f.date===t&&f.staffId===sid).sort((a,b)=>a.ts-b.ts);return h.length?h[h.length-1]:null;};
  const COLS=[ADM.gold,ADM.teal,ADM.terra,'#9B7FD4'];
  return(<div>
    <AHead title="Control de Presencia"/>
    <ABox sx={{marginBottom:18,background:`${ADM.gold}08`,border:`1px solid ${ADM.gold}25`}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:12}}>Fichar ahora · <span style={{fontSize:12,color:ADM.muted}}>{now.toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})}</span></div>
      <div style={{display:'flex',gap:10,flexWrap:'wrap',marginBottom:14}}>
        <select style={{...inp,flex:1,minWidth:180}} value={selStaff} onChange={e=>setSelStaff(e.target.value)}>
          <option value="">Seleccionar empleada...</option>
          {(D.staff||[]).filter(s=>s.active).map(s=>{const u=estadoHoy(s.id);return<option key={s.id} value={s.id}>{s.name}{u?` · ${TL[u.type]}`:'· Sin fichar'}</option>;})}
        </select>
        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
          {[['entrada','✅ Entrada','primary'],['pausa','⏸ Pausa','secondary'],['vuelta','▶ Vuelta','secondary'],['salida','🚪 Salida','danger']].map(([t,l,v])=><ABtn key={t} ch={l} v={v} sz="sm" onClick={()=>fichar(t)}/>)}
        </div>
      </div>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        {(D.staff||[]).filter(s=>s.active).map(s=>{const u=estadoHoy(s.id);const col=u?TC[u.type]:ADM.muted;const activo=u&&(u.type==='entrada'||u.type==='vuelta');return(<div key={s.id} style={{display:'flex',alignItems:'center',gap:7,background:ADM.sf2,borderRadius:10,padding:'7px 12px',border:`1px solid ${col}33`}}><div style={{width:9,height:9,borderRadius:'50%',background:col,boxShadow:activo?`0 0 0 3px ${col}33`:undefined}}/><div><div style={{fontSize:12,fontWeight:600}}>{s.name}</div><div style={{fontSize:10,color:col}}>{u?`${TL[u.type]} · ${u.hora}`:'Sin fichar'}</div></div></div>);})}
      </div>
    </>}/>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12}}>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15}}>Registros</div>
      <div style={{display:'flex',gap:5}}>{[['hoy','Hoy'],['semana','Semana'],['mes','Mes']].map(([k,l])=><ABtn key={k} ch={l} sz="sm" v={view===k?'primary':'ghost'} onClick={()=>setView(k)}/>)}</div>
    </div>
    {rows.length===0&&<ABox ch={<div style={{textAlign:'center',padding:'30px 0',color:ADM.muted}}>Sin registros en este período</div>}/>}
    {rows.map(row=><ABox key={`${row.staffId}_${row.date}`} sx={{marginBottom:10}} ch={<>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10}}>
        <div><span style={{fontWeight:600,fontSize:14}}>{row.staffName}</span><span style={{fontSize:12,color:ADM.muted,marginLeft:10}}>{row.date}</span></div>
        <div style={{fontSize:13,fontWeight:700,color:ADM.teal}}>{calcH(row.fs.filter(f=>f.date===row.date&&f.staffId===row.staffId))}</div>
      </div>
      <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
        {row.fs.sort((a,b)=>a.ts-b.ts).map(f=><div key={f.id} style={{display:'flex',alignItems:'center',gap:5,background:ADM.sf2,borderRadius:8,padding:'5px 10px',border:`1px solid ${TC[f.type]||ADM.bd}30`}}><div style={{width:7,height:7,borderRadius:'50%',background:TC[f.type]||ADM.muted}}/><span style={{fontSize:11,color:TC[f.type]||ADM.muted,fontWeight:600}}>{TL[f.type]}</span><span style={{fontSize:11,color:ADM.text}}>{f.hora}</span></div>)}
      </div>
    </>}/>)}
    {view!=='hoy'&&<ABox sx={{marginTop:14}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:14,marginBottom:12}}>Resumen de horas</div>
      {(D.staff||[]).filter(s=>s.active).map((s,i)=>{
        const sf=filtered.filter(f=>f.staffId===s.id);
        const dias=[...new Set(sf.map(f=>f.date))];
        const ms=dias.reduce((sum,d)=>{const df=sf.filter(f=>f.date===d).sort((a,b)=>a.ts-b.ts);let tt=0,last=null;df.forEach(f=>{if(f.type==='entrada'||f.type==='vuelta')last=f.ts;else if((f.type==='salida'||f.type==='pausa')&&last){tt+=f.ts-last;last=null;}});return sum+tt;},0);
        const h=Math.floor(ms/3600000),m=Math.floor((ms%3600000)/60000);
        const col=COLS[i%4];
        return(<div key={s.id} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'9px 0',borderBottom:`1px solid ${ADM.bd}`}}>
          <div style={{display:'flex',alignItems:'center',gap:10}}>
            <div style={{width:32,height:32,borderRadius:'50%',background:`${col}20`,display:'flex',alignItems:'center',justifyContent:'center',color:col,fontWeight:700,fontSize:14}}>{s.name[0]}</div>
            <div><div style={{fontSize:13,fontWeight:600}}>{s.name}</div><div style={{fontSize:11,color:ADM.muted}}>{dias.length} día{dias.length!==1?'s':''}</div></div>
          </div>
          <div style={{fontSize:16,fontWeight:700,color:col,fontFamily:"'Playfair Display',serif"}}>{ms>0?`${h}h ${m}min`:'-'}</div>
        </div>);
      })}
    </>}/>}
  </div>);
}




// ═══════════════════════════════════════════════════════════════════════════════
// HELPERS ISO WEEK + MÉTRICAS COMERCIALES
// ═══════════════════════════════════════════════════════════════════════════════

function getISOWeek(dateStr){
  const d=new Date(dateStr+'T12:00:00');
  d.setDate(d.getDate()+3-(d.getDay()+6)%7);
  const w1=new Date(d.getFullYear(),0,4);
  return 1+Math.round(((d-w1)/86400000-3+(w1.getDay()+6)%7)/7);
}
function getISOYear(dateStr){
  const d=new Date(dateStr+'T12:00:00');
  d.setDate(d.getDate()+3-(d.getDay()+6)%7);
  return d.getFullYear();
}
function weekDates(year,week){
  const jan4=new Date(year,0,4);
  const dow=(jan4.getDay()+6)%7;
  const mon=new Date(jan4);mon.setDate(jan4.getDate()-dow+(week-1)*7);
  const sun=new Date(mon);sun.setDate(mon.getDate()+6);
  return{start:mon.toISOString().split('T')[0],end:sun.toISOString().split('T')[0]};
}
function getLast13Weeks(){
  const today=new Date();const res=[];
  for(let i=12;i>=0;i--){
    const d=new Date(today);d.setDate(d.getDate()-i*7);
    const ds=d.toISOString().split('T')[0];
    res.push({year:getISOYear(ds),week:getISOWeek(ds)});
  }
  return [...new Map(res.map(x=>[`${x.year}-${x.week}`,x])).values()];
}
function calcMetricasSemana(D,year,week){
  const {start,end}=weekDates(year,week);
  const inR=d=>d&&d>=start&&d<=end;
  const obj=D.comercial?.objetivos||{};
  const objetivo_semanal=(obj.objetivo_mensual||4609)/(obj.semanas_mes||4);
  const leads=D.leads||[];
  const conversaciones=leads.filter(l=>inR(l.fecha)).length;
  const diag_agendados=leads.filter(l=>inR(l.diagnostico_agendado)).length;
  const diag_realizados=leads.filter(l=>inR(l.diagnostico_realizado)).length;
  const reservas_anticipo=(D.appointments||[]).filter(a=>a.deposito&&inR(a.date)).length;
  const bonos=(D.transactions||[]).filter(t=>t.type==='income'&&t.category==='Bonos'&&inR(t.date)).reduce((s,t)=>s+t.amount,0);
  const visitas=(D.appointments||[]).filter(a=>a.status==='completed'&&inR(a.date)).length;
  const ingresos=(D.transactions||[]).filter(t=>t.type==='income'&&inR(t.date)).reduce((s,t)=>s+t.amount,0);
  const ticket_medio=visitas>0?ingresos/visitas:0;
  const pct_objetivo=objetivo_semanal>0?ingresos/objetivo_semanal:0;
  const t1=conversaciones>0?diag_agendados/conversaciones:0;
  const t2=diag_agendados>0?diag_realizados/diag_agendados:0;
  const t3=diag_realizados>0?reservas_anticipo/diag_realizados:0;
  const t4=reservas_anticipo>0?visitas/reservas_anticipo:0;
  return{conversaciones,diag_agendados,diag_realizados,reservas_anticipo,bonos,visitas,ingresos,ticket_medio,pct_objetivo,objetivo_semanal,t1,t2,t3,t4,week,year,start,end};
}
function semaforo(valor,objetivo){
  if(!objetivo||objetivo===0)return ADM.muted;
  const r=valor/objetivo;
  if(r>=1)return '#2A7A6F';
  if(r>=0.7)return '#C9A96E';
  return '#C4622D';
}
function calcVistasMax(obj){
  const h=obj.horas_cabina_dia||8,d=obj.dias_laborables_mes||24,n=obj.n_especialistas||2,dur=obj.duracion_media_h||1.5;
  return Math.floor((h*d*n)/dur);
}

// ═══════════════════════════════════════════════════════════════════════════════
// MOTOR DE OBJETIVOS PROGRESIVOS
// ═══════════════════════════════════════════════════════════════════════════════
function checkMotorObjetivos(D,commit){
  const com=D.comercial||{};
  const obj=com.objetivos||{};
  const fase=com.fase_actual||'A';
  const visitas_max=calcVistasMax(obj);
  // Calcular ingresos de los últimos N meses completos
  const now=new Date();
  const meses_req=obj.meses_consecutivos||2;
  // Obtener ingresos mes actual y anterior
  const getMesIngresos=(offset)=>{
    const d=new Date(now.getFullYear(),now.getMonth()-offset,1);
    const mes=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    return(D.transactions||[]).filter(t=>t.type==='income'&&t.date.startsWith(mes)).reduce((s,t)=>s+t.amount,0);
  };
  const ingresoActual=getMesIngresos(0);
  const objetivo=obj.objetivo_mensual||4609;
  const cumple=ingresoActual>=objetivo;
  const consecutivos=cumple?(com.meses_cumplidos_seguidos||0)+1:0;
  if(consecutivos>=meses_req&&!com.propuesta_pendiente){
    // Proponer nuevo objetivo según fase
    let nuevaFase=fase;let nuevaPalanca=com.palanca_activa||'visitas';
    let nuevo_obj={...obj};
    if(fase==='A'){
      const nuevas_visitas=Math.round(obj.visitas_objetivo_mes*(1+obj.incremento_visitas||0.15));
      if(nuevas_visitas>=visitas_max){nuevaFase='B';nuevaPalanca='ticket';}
      else{nuevo_obj.visitas_objetivo_mes=nuevas_visitas;}
    }else if(fase==='B'){
      nuevo_obj.ticket_objetivo=Math.round(obj.ticket_objetivo*(1+obj.incremento_ticket||0.10)/5)*5;
    }else if(fase==='C'){
      nuevo_obj.bonos_objetivo_fase0=Math.round(obj.bonos_objetivo_fase0*(1+obj.incremento_suscripciones||0.20)/50)*50;
    }
    nuevo_obj.objetivo_mensual=Math.round(nuevo_obj.visitas_objetivo_mes*nuevo_obj.ticket_objetivo/100)*100;
    const propuesta={fase_propuesta:nuevaFase,palanca_propuesta:nuevaPalanca,objetivo_propuesto:nuevo_obj,objetivo_anterior:obj,fecha:tod(),ingresos_alcanzados:ingresoActual};
    commit({...D,comercial:{...com,meses_cumplidos_seguidos:consecutivos,propuesta_pendiente:propuesta}});
  } else {
    commit({...D,comercial:{...com,meses_cumplidos_seguidos:consecutivos}});
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ADMIN COMERCIAL — Dashboard, Conversaciones, Objetivos
// ═══════════════════════════════════════════════════════════════════════════════
const CANALES={instagram:'📸 Instagram',whatsapp:'💬 WhatsApp',reactivacion:'🔄 Reactivación',referido:'👥 Referido',otro:'📌 Otro'};
const ESTADOS_LEAD={abierta:'Abierta',diagnostico_agendado:'Diag. agendado',diagnostico_realizado:'Diag. realizado',perdida:'Perdida',convertida:'Convertida'};
const ESTADO_COLOR={abierta:ADM.gold,diagnostico_agendado:'#9B7FD4',diagnostico_realizado:ADM.teal,perdida:ADM.terra,convertida:'#2A7A6F'};

function AdminComercial({D,commit,ask}){
  const[sub,setSub]=useState('metricas');
  const com=D.comercial||{};
  const prop=com.propuesta_pendiente;
  return(<div>
    <AHead title="Cuadro de Mando Comercial"/>
    {prop&&<div style={{background:`${ADM.gold}12`,border:`2px solid ${ADM.gold}44`,borderRadius:14,padding:'16px 20px',marginBottom:16}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',flexWrap:'wrap',gap:12}}>
        <div><div style={{fontFamily:"'Playfair Display',serif",fontSize:16,color:ADM.gold,marginBottom:4}}>🎉 ¡Objetivo alcanzado! Nueva propuesta</div>
        <div style={{fontSize:12,color:ADM.muted,lineHeight:1.7}}>
          Has cumplido el objetivo {com.meses_cumplidos_seguidos} meses seguidos.<br/>
          Palanca propuesta: <strong style={{color:ADM.text}}>{prop.palanca_propuesta==='visitas'?'Visitas':prop.palanca_propuesta==='ticket'?'Ticket medio':'Suscripciones'}</strong> · 
          Nuevo objetivo mensual: <strong style={{color:ADM.gold}}>{fmt(prop.objetivo_propuesto.objetivo_mensual)}</strong>
        </div></div>
        <div style={{display:'flex',gap:8}}>
          <ABtn ch="Ajustar" v="ghost" sz="sm" onClick={()=>setSub('objetivos')}/>
          <ABtn ch={<><Check size={12}/>Aceptar</>} sz="sm" onClick={()=>{
            const hito={fecha:tod(),palanca:prop.palanca_propuesta,fase:prop.fase_propuesta,objetivo_alcanzado:prop.objetivo_anterior.objetivo_mensual,objetivo_nuevo:prop.objetivo_propuesto.objetivo_mensual};
            commit({...D,comercial:{...com,fase_actual:prop.fase_propuesta,palanca_activa:prop.palanca_propuesta,objetivos:prop.objetivo_propuesto,historial_hitos:[...(com.historial_hitos||[]),hito],meses_cumplidos_seguidos:0,propuesta_pendiente:null}});
          }}/>
        </div>
      </div>
    </div>}
    <div style={{display:'flex',gap:4,background:ADM.sf2,borderRadius:10,padding:4,marginBottom:18,width:'fit-content'}}>
      {[['metricas','📊 Métricas'],['conversaciones','💬 Conversaciones'],['objetivos','🎯 Objetivos']].map(([k,l])=>(
        <button key={k} onClick={()=>setSub(k)} style={{padding:'8px 16px',border:'none',borderRadius:8,background:sub===k?ADM.gold:'transparent',color:sub===k?'#0A0A0A':ADM.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>
      ))}
    </div>
    {sub==='metricas'&&<MetricasPanel D={D}/>}
    {sub==='conversaciones'&&<ConversacionesPanel D={D} commit={commit} ask={ask}/>}
    {sub==='objetivos'&&<ObjetivosPanel D={D} commit={commit}/>}
  </div>);
}

function MetricasPanel({D}){
  const semanas=getLast13Weeks();
  const[selW,setSelW]=useState(semanas[semanas.length-1]);
  const m=calcMetricasSemana(D,selW.year,selW.week);
  const obj=D.comercial?.objetivos||{};
  const G=ADM.gold;
  const KPI=({label,val,obj:o,fmt:f=v=>v,sub})=>{
    const color=o?semaforo(val,o):G;
    const pct=o&&o>0?Math.min(100,(val/o)*100):null;
    return(<div style={{background:ADM.sf2,borderRadius:12,padding:'14px 16px',borderTop:`3px solid ${color}`}}>
      <div style={{fontSize:10,color:ADM.muted,letterSpacing:1,textTransform:'uppercase',marginBottom:6}}>{label}</div>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:22,fontWeight:700,color}}>{f(val)}</div>
      {sub&&<div style={{fontSize:11,color:ADM.muted,marginTop:2}}>{sub}</div>}
      {pct!==null&&<div style={{marginTop:8}}>
        <div style={{height:4,background:ADM.sf,borderRadius:2,overflow:'hidden'}}><div style={{height:'100%',width:`${pct}%`,background:color,borderRadius:2,transition:'width .4s'}}/></div>
        <div style={{fontSize:10,color,marginTop:3,textAlign:'right'}}>{pct.toFixed(0)}% obj.</div>
      </div>}
    </div>);
  };
  const FunnelStep=({label,val,tasa,isLast})=>(
    <div style={{flex:1,textAlign:'center'}}>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,color:G}}>{val}</div>
      <div style={{fontSize:11,color:ADM.muted,marginTop:2}}>{label}</div>
      {!isLast&&tasa!==undefined&&<div style={{fontSize:10,color:tasa>=0.5?ADM.teal:tasa>=0.3?G:ADM.terra,marginTop:3,fontWeight:600}}>{(tasa*100).toFixed(0)}% →</div>}
    </div>
  );
  return(<div>
    {/* Selector semana */}
    <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:18,flexWrap:'wrap'}}>
      <span style={{fontSize:12,color:ADM.muted}}>Semana:</span>
      <select style={{...inp,width:'auto',padding:'6px 10px'}} value={`${selW.year}-${selW.week}`} onChange={e=>{const[y,w]=e.target.value.split('-');setSelW({year:+y,week:+w});}}>
        {semanas.map(s=><option key={`${s.year}-${s.week}`} value={`${s.year}-${s.week}`}>S{s.week}/{s.year} ({weekDates(s.year,s.week).start})</option>)}
      </select>
      <span style={{fontSize:11,color:ADM.muted}}>{m.start} → {m.end}</span>
    </div>
    {/* KPIs */}
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(150px,1fr))',gap:12,marginBottom:20}}>
      <KPI label="Conversaciones" val={m.conversaciones} fmt={v=>v}/>
      <KPI label="Diag. agendados" val={m.diag_agendados} fmt={v=>v}/>
      <KPI label="Diag. realizados" val={m.diag_realizados} fmt={v=>v}/>
      <KPI label="Reservas c/anticipo" val={m.reservas_anticipo} fmt={v=>v}/>
      <KPI label="Bonos (€)" val={m.bonos} fmt={fmt} obj={obj.bonos_objetivo_fase0?obj.bonos_objetivo_fase0/4:null}/>
      <KPI label="Visitas" val={m.visitas} fmt={v=>v} obj={Math.round((obj.visitas_objetivo_mes||33)/4)} sub={`obj: ${Math.round((obj.visitas_objetivo_mes||33)/4)}/sem`}/>
      <KPI label="Ingresos" val={m.ingresos} fmt={fmt} obj={m.objetivo_semanal} sub={`obj: ${fmt(m.objetivo_semanal)}`}/>
      <KPI label="Ticket medio" val={m.ticket_medio} fmt={fmt} obj={obj.ticket_objetivo||140} sub={`obj: ${fmt(obj.ticket_objetivo||140)}`}/>
    </div>
    {/* Embudo */}
    <ABox sx={{marginBottom:16}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:16}}>Embudo de captación</div>
      <div style={{display:'flex',alignItems:'center',gap:4,overflowX:'auto'}}>
        <FunnelStep label="Conv." val={m.conversaciones} tasa={m.t1}/>
        <div style={{color:ADM.muted,fontSize:18}}>›</div>
        <FunnelStep label="D.Agend." val={m.diag_agendados} tasa={m.t2}/>
        <div style={{color:ADM.muted,fontSize:18}}>›</div>
        <FunnelStep label="D.Realiz." val={m.diag_realizados} tasa={m.t3}/>
        <div style={{color:ADM.muted,fontSize:18}}>›</div>
        <FunnelStep label="Anticipo" val={m.reservas_anticipo} tasa={m.t4}/>
        <div style={{color:ADM.muted,fontSize:18}}>›</div>
        <FunnelStep label="Visitas" val={m.visitas} isLast/>
      </div>
      <div style={{marginTop:12,display:'flex',gap:12,flexWrap:'wrap'}}>
        {[['Conv→Diag',m.t1,obj.conversion_diag_reserva_objetivo||0.5],['Diag→Realiz',m.t2,0.8],['Realiz→Reserva',m.t3,0.5],['Reserva→Visita',m.t4,0.9]].map(([l,v,o])=>(
          <div key={l} style={{fontSize:11,color:ADM.muted}}>{l}: <span style={{fontWeight:700,color:semaforo(v,o)}}>{(v*100).toFixed(0)}%</span></div>
        ))}
      </div>
    </>}/>
    {/* % objetivo */}
    <ABox ch={<>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:15}}>{(m.pct_objetivo*100).toFixed(0)}% del objetivo semanal</div>
        <div style={{fontSize:14,fontWeight:700,color:semaforo(m.ingresos,m.objetivo_semanal)}}>{fmt(m.ingresos)} / {fmt(m.objetivo_semanal)}</div>
      </div>
      <div style={{height:10,background:ADM.sf2,borderRadius:5,overflow:'hidden'}}>
        <div style={{height:'100%',width:`${Math.min(100,m.pct_objetivo*100)}%`,background:semaforo(m.ingresos,m.objetivo_semanal),borderRadius:5,transition:'width .5s'}}/>
      </div>
    </>}/>
  </div>);
}

function ConversacionesPanel({D,commit,ask}){
  const[adding,setAdding]=useState(false);
  const[edit,setEdit]=useState(null);
  const[filtE,setFiltE]=useState('all');
  const[filtC,setFiltC]=useState('all');
  const leads=D.leads||[];
  const visible=leads.filter(l=>(filtE==='all'||l.estado===filtE)&&(filtC==='all'||l.canal===filtC)).sort((a,b)=>b.fecha.localeCompare(a.fecha));
  const del=id=>ask(()=>commit({...D,leads:leads.filter(l=>l.id!==id)}),'¿Eliminar esta conversación?');
  const save=data=>{
    let newLeads;
    if(edit){newLeads=leads.map(l=>l.id===edit.id?{...data,id:edit.id}:l);}
    else{newLeads=[...leads,{...data,id:nid(leads)}];}
    commit({...D,leads:newLeads});
    setAdding(false);setEdit(null);
  };
  return(<div>
    <AHead title={`Conversaciones (${leads.length})`} action={<ABtn ch={<><Plus size={13}/>Nueva</>} onClick={()=>{setEdit(null);setAdding(true);}}/>}/>
    {(adding||edit)&&<ABox sx={{marginBottom:16,border:`1px solid ${ADM.teal}33`}} ch={<LeadF item={edit} D={D} onSave={save} onCancel={()=>{setAdding(false);setEdit(null);}}/>}/>}
    <div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:14}}>
      <div style={{display:'flex',gap:4}}>
        {[['all','Todos'],...Object.entries(ESTADOS_LEAD)].map(([k,l])=>(
          <button key={k} onClick={()=>setFiltE(k)} style={{padding:'5px 10px',border:`1px solid ${filtE===k?ESTADO_COLOR[k]||ADM.gold:ADM.bd}`,borderRadius:20,background:filtE===k?`${ESTADO_COLOR[k]||ADM.gold}15`:'transparent',color:filtE===k?ESTADO_COLOR[k]||ADM.gold:ADM.muted,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>
        ))}
      </div>
    </div>
    {visible.length===0&&<ABox ch={<div style={{textAlign:'center',padding:'30px 0',color:ADM.muted}}>Sin conversaciones. Añade la primera.</div>}/>}
    {visible.map(l=>{
      const ec=ESTADO_COLOR[l.estado]||ADM.muted;
      return(<ABox key={l.id} sx={{marginBottom:10,borderLeft:`3px solid ${ec}`}} ch={<>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12,flexWrap:'wrap'}}>
          <div style={{flex:1,minWidth:200}}>
            <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:4,flexWrap:'wrap'}}>
              <span style={{fontWeight:700,fontSize:14,color:ADM.text}}>{l.nombre||'Sin nombre'}</span>
              <span style={{fontSize:10,background:`${ec}20`,color:ec,borderRadius:20,padding:'2px 8px',fontWeight:600}}>{ESTADOS_LEAD[l.estado]}</span>
              <span style={{fontSize:10,color:ADM.muted}}>{CANALES[l.canal]}</span>
            </div>
            <div style={{fontSize:11,color:ADM.muted,marginBottom:l.notas?4:0}}>{l.fecha}{l.diagnostico_agendado&&<span style={{marginLeft:8,color:'#9B7FD4'}}>📅 Diag. agendado: {l.diagnostico_agendado}</span>}{l.diagnostico_realizado&&<span style={{marginLeft:8,color:ADM.teal}}>✓ Diag. realizado: {l.diagnostico_realizado}</span>}</div>
            {l.notas&&<div style={{fontSize:12,color:ADM.muted,fontStyle:'italic'}}>"{l.notas}"</div>}
          </div>
          <div style={{display:'flex',gap:5}}>
            <ABtn sz="sm" v="ghost" ch={<Edit2 size={11}/>} onClick={()=>{setEdit(l);setAdding(false);}}/>
            <ABtn sz="sm" v="danger" ch={<Trash2 size={11}/>} onClick={()=>del(l.id)}/>
          </div>
        </div>
      </>}/>);
    })}
  </div>);
}

function LeadF({item,D,onSave,onCancel}){
  const[f,setF]=useState(item||{nombre:'',canal:'instagram',estado:'abierta',fecha:tod(),diagnostico_agendado:'',diagnostico_realizado:'',notas:'',cliente_id:null});
  const F=k=>e=>setF(p=>({...p,[k]:e.target.value}));
  return(<div>
    <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>{item?'Editar conversación':'Nueva conversación'}</div>
    <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
      <AFld label="Nombre / referencia" ch={<input style={inp} value={f.nombre} onChange={F('nombre')} placeholder="Nombre o @usuario"/>}/>
      <AFld label="Fecha" ch={<input style={inp} type="date" value={f.fecha} onChange={F('fecha')}/>}/>
      <AFld label="Canal" ch={<select style={inp} value={f.canal} onChange={F('canal')}>{Object.entries(CANALES).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>}/>
      <AFld label="Estado" ch={<select style={inp} value={f.estado} onChange={F('estado')}>{Object.entries(ESTADOS_LEAD).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select>}/>
      <AFld label="Diagnóstico agendado" ch={<input style={inp} type="date" value={f.diagnostico_agendado||''} onChange={F('diagnostico_agendado')}/>}/>
      <AFld label="Diagnóstico realizado" ch={<input style={inp} type="date" value={f.diagnostico_realizado||''} onChange={F('diagnostico_realizado')}/>}/>
    </div>
    <AFld label="Clienta vinculada" ch={<select style={inp} value={f.cliente_id||''} onChange={e=>setF(p=>({...p,cliente_id:+e.target.value||null}))}><option value="">Sin vincular</option>{(D.clients||[]).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>}/>
    <AFld label="Notas" ch={<textarea style={{...inp,resize:'none'}} value={f.notas} onChange={F('notas')} rows={2} placeholder="Observaciones..."/>}/>
    <div style={{display:'flex',gap:8}}>
      <ABtn ch="Cancelar" v="ghost" onClick={onCancel}/>
      <ABtn ch={<><Check size={13}/>Guardar</>} onClick={()=>onSave(f)}/>
    </div>
  </div>);
}

function ObjetivosPanel({D,commit}){
  const com=D.comercial||{};
  const obj=com.objetivos||{};
  const fase=com.fase_actual||'A';
  const palanca=com.palanca_activa||'visitas';
  const hitos=com.historial_hitos||[];
  const visitas_max=calcVistasMax(obj);
  const[editing,setEditing]=useState(false);
  const[form,setForm]=useState(obj);
  const G=ADM.gold;
  const FASES={A:{label:'Fase A · Supervivencia',desc:'Palanca: VISITAS. Llenar la agenda hasta cubrir el break-even.',color:ADM.terra},B:{label:'Fase B · Valor',desc:'Palanca: TICKET MEDIO. Agenda llena, ahora subir el valor por cliente.',color:'#9B7FD4'},C:{label:'Fase C · Recurrencia',desc:'Palanca: SUSCRIPCIONES. Ingresos recurrentes que no ocupan cabina extra.',color:ADM.teal},D:{label:'Fase D · Producto',desc:'Palanca: RETAIL / PRODUCTO PROPIO. Ingresos sin cabina.',color:ADM.gold}};
  const faseInfo=FASES[fase]||FASES.A;
  // Calcular progreso actual (mes en curso)
  const mes=tod().slice(0,7);
  const ingresosMes=(D.transactions||[]).filter(t=>t.type==='income'&&t.date.startsWith(mes)).reduce((s,t)=>s+t.amount,0);
  const pctMes=obj.objetivo_mensual>0?Math.min(100,(ingresosMes/obj.objetivo_mensual)*100):0;
  return(<div>
    {/* Estado de fase */}
    <ABox sx={{marginBottom:16,borderLeft:`4px solid ${faseInfo.color}`,background:`${faseInfo.color}08`}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:16,color:faseInfo.color,marginBottom:4}}>{faseInfo.label}</div>
      <div style={{fontSize:12,color:ADM.muted,marginBottom:12}}>{faseInfo.desc}</div>
      <div style={{display:'flex',gap:16,flexWrap:'wrap',marginBottom:12}}>
        {[['Objetivo mensual',fmt(obj.objetivo_mensual||4609)],['Ticket objetivo',fmt(obj.ticket_objetivo||140)],['Visitas/mes',obj.visitas_objetivo_mes||33],['Techo capacidad',visitas_max]].map(([l,v])=>(
          <div key={l} style={{background:ADM.sf2,borderRadius:8,padding:'10px 14px',minWidth:100}}>
            <div style={{fontSize:10,color:ADM.muted,letterSpacing:1,textTransform:'uppercase',marginBottom:4}}>{l}</div>
            <div style={{fontSize:18,fontWeight:700,color:G}}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{marginBottom:4,display:'flex',justifyContent:'space-between',fontSize:12,color:ADM.muted}}>
        <span>Progreso este mes</span><span style={{color:G,fontWeight:700}}>{fmt(ingresosMes)} / {fmt(obj.objetivo_mensual||4609)}</span>
      </div>
      <div style={{height:10,background:ADM.sf2,borderRadius:5,overflow:'hidden'}}><div style={{height:'100%',width:`${pctMes}%`,background:semaforo(ingresosMes,obj.objetivo_mensual||4609),borderRadius:5,transition:'width .5s'}}/></div>
      <div style={{fontSize:11,color:ADM.muted,marginTop:4}}>Consecutivos en objetivo: <strong style={{color:G}}>{com.meses_cumplidos_seguidos||0}</strong> / {obj.meses_consecutivos||2} meses para proponer nuevo objetivo</div>
    </>}/>
    {/* Editar objetivos */}
    <ABox sx={{marginBottom:16}} ch={<>
      <div style={{display:'flex',justifyContent:'space-between',marginBottom:12}}>
        <div style={{fontFamily:"'Playfair Display',serif",fontSize:15}}>Parámetros del motor</div>
        <ABtn ch={editing?'Cancelar':<><Edit2 size={12}/>Editar</>} v={editing?'ghost':'secondary'} sz="sm" onClick={()=>{setEditing(!editing);setForm(obj);}}/>
      </div>
      {editing?(<div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:12}}>
          {[['objetivo_mensual','Objetivo mensual €',1],['ticket_objetivo','Ticket objetivo €',1],['visitas_objetivo_mes','Visitas/mes',0],['bonos_objetivo_fase0','Bonos objetivo €',1],['semanas_mes','Semanas/mes',0],['meses_consecutivos','Meses para subir objetivo',0]].map(([k,l,dec])=>(
            <AFld key={k} label={l} ch={<input style={inp} type="number" value={form[k]||0} onChange={e=>setForm(p=>({...p,[k]:dec?parseFloat(e.target.value):parseInt(e.target.value)}))} step={dec?'0.01':'1'}/>}/>
          ))}
        </div>
        <div style={{fontSize:11,color:ADM.muted,marginBottom:10}}>Capacidad física (para calcular techo):</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:10,marginBottom:12}}>
          {[['horas_cabina_dia','Horas/día'],['dias_laborables_mes','Días/mes'],['n_especialistas','Especialistas'],['duracion_media_h','Duración media h']].map(([k,l])=>(
            <AFld key={k} label={l} ch={<input style={inp} type="number" step="0.5" value={form[k]||0} onChange={e=>setForm(p=>({...p,[k]:parseFloat(e.target.value)}))}/>}/>
          ))}
        </div>
        <div style={{fontSize:11,color:ADM.muted,marginBottom:10}}>Incrementos por palanca (%):</div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:10,marginBottom:14}}>
          {[['incremento_visitas','Visitas %'],['incremento_ticket','Ticket %'],['incremento_suscripciones','Suscrip. %']].map(([k,l])=>(
            <AFld key={k} label={l} ch={<input style={inp} type="number" step="0.01" value={form[k]||0} onChange={e=>setForm(p=>({...p,[k]:parseFloat(e.target.value)}))}/>}/>
          ))}
        </div>
        <div style={{display:'flex',gap:8}}>
          <ABtn ch="Cancelar" v="ghost" onClick={()=>setEditing(false)}/>
          <ABtn ch={<><Check size={13}/>Guardar parámetros</>} onClick={()=>{commit({...D,comercial:{...com,objetivos:{...form}}});setEditing(false);}}/>
        </div>
      </div>):(
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(200px,1fr))',gap:8}}>
          {[['Objetivo mensual',fmt(obj.objetivo_mensual||4609)],['Objetivo semanal',fmt((obj.objetivo_mensual||4609)/(obj.semanas_mes||4))],['Ticket objetivo',fmt(obj.ticket_objetivo||140)],['Visitas/mes',obj.visitas_objetivo_mes||33],['Techo capacidad',`${visitas_max} vis/mes`],['Conv→Reserva obj.',`${((obj.conversion_diag_reserva_objetivo||0.5)*100).toFixed(0)}%`]].map(([l,v])=>(
            <div key={l} style={{display:'flex',justifyContent:'space-between',padding:'7px 0',borderBottom:`1px solid ${ADM.bd}`,fontSize:12}}><span style={{color:ADM.muted}}>{l}</span><span style={{fontWeight:600}}>{v}</span></div>
          ))}
        </div>
      )}
    </>}/>
    {/* Historial de hitos */}
    {hitos.length>0&&<ABox ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>Historial de hitos 🏆</div>
      {[...hitos].reverse().map((h,i)=>(
        <div key={i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',padding:'10px 0',borderBottom:`1px solid ${ADM.bd}`}}>
          <div><div style={{fontSize:13,fontWeight:600}}>{h.fecha} · Fase {h.fase}</div><div style={{fontSize:11,color:ADM.muted,marginTop:2}}>Palanca: {h.palanca} · Alcanzado: {fmt(h.objetivo_alcanzado)} → Nuevo: {fmt(h.objetivo_nuevo)}</div></div>
          <Award size={18} style={{color:G,flexShrink:0}}/>
        </div>
      ))}
    </>}/>}
  </div>);
}


// ═══════════════════════════════════════════════════════════════════════════════
// ██████ TARJETAS REGALO ██████
// ═══════════════════════════════════════════════════════════════════════════════

const GIFT_AMOUNTS = [25, 50, 75, 100, 150, 200];
const GS = {pending:'#C9A96E',active:'#2A7A6F',used:'#555555',expired:'#C4622D'};
const GL = {pending:'Pendiente pago',active:'Activa',used:'Agotada',expired:'Caducada'};

function generateGiftCode(existing=[]){
  const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg=()=>Array.from({length:4},()=>chars[Math.floor(Math.random()*chars.length)]).join('');
  let code;
  do{code=`SC-${seg()}-${seg()}`;}while((existing||[]).includes(code));
  return code;
}

function giftExpiryDate(from){
  const d=new Date(from||new Date());d.setFullYear(d.getFullYear()+1);
  return d.toISOString().split('T')[0];
}


// ── Helpers de tarjeta (importe / servicios) ──────────────────────────────────
const escH=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isSvcCard=c=>!!c&&c.giftType==='services';
const showAmt=c=>!!c&&c.showAmount!==false;
const svcTotal=list=>(list||[]).reduce((s,x)=>s+(parseFloat(x.price)||0)*(x.qty||0),0);
const svcLeft=c=>(c.services||[]).reduce((s,x)=>s+Math.max(0,(x.qty||0)-(x.used||0)),0);
const svcLines=c=>(c.services||[]).map(x=>({name:x.name,qty:x.qty||0,used:x.used||0,left:Math.max(0,(x.qty||0)-(x.used||0))}));
const svcText=x=>`${x.left}× ${x.name}`;
const giftValueText=c=>isSvcCard(c)?(showAmt(c)?fmt(c.balance):''):(showAmt(c)?fmt(c.balance):'');

function giftCardStyles(){
  return `@import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@300;400;600&family=Playfair+Display:ital,wght@0,400;0,700;1,400&family=Courier+Prime:wght@400;700&display=swap');`;
}

function printGiftCard(card){
  const svc=isSvcCard(card);
  const lines=svcLines(card);
  const bigRight=showAmt(card)?`${Number(card.amount).toFixed(0)}€`:'✦';
  const w = window.open('','_blank','width=600,height=600');
  if(!w){alert('Tu navegador ha bloqueado la ventana. Permite ventanas emergentes para imprimir.');return;}
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Tarjeta Regalo ShinyCandle</title>
  <style>
    ${giftCardStyles()}
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#f5f0e8;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:30px;font-family:sans-serif}
    .card{width:480px;background:linear-gradient(135deg,#1A0E08 0%,#2C1A10 55%,#1A0E08 100%);border-radius:20px;padding:36px;position:relative;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4)}
    .orb1{position:absolute;top:-50px;right:-50px;width:180px;height:180px;border-radius:50%;border:1px solid rgba(201,169,110,0.12);background:rgba(201,169,110,0.05)}
    .orb2{position:absolute;bottom:-60px;left:-40px;width:220px;height:220px;border-radius:50%;border:1px solid rgba(201,169,110,0.08)}
    .logo{font-family:'Cormorant Garamond',serif;font-size:18px;letter-spacing:4px;color:#C9A96E;font-weight:300;margin-bottom:4px}
    .logo span{font-weight:600}
    .subtitle{font-size:9px;letter-spacing:2px;color:rgba(201,169,110,0.6);text-transform:uppercase}
    .top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px}
    .badge{font-size:9px;letter-spacing:2px;color:rgba(253,246,236,0.55);text-transform:uppercase;text-align:right;margin-bottom:6px}
    .amount{font-family:'Playfair Display',serif;font-size:42px;color:#FDF6EC;font-weight:700;line-height:1;text-align:right}
    .recipient{font-size:14px;color:rgba(253,246,236,0.6);margin-bottom:4px}
    .recipient strong{color:#FDF6EC;font-family:'Playfair Display',serif}
    .message{font-size:12px;color:rgba(253,246,236,0.45);font-style:italic;margin-bottom:16px}
    .svc{margin:8px 0 14px}
    .svc-title{font-size:9px;letter-spacing:2px;color:rgba(201,169,110,0.6);text-transform:uppercase;margin-bottom:6px}
    .svc div.l{font-size:14px;color:#FDF6EC;font-family:'Playfair Display',serif;margin-bottom:3px}
    .sep{border-top:1px solid rgba(201,169,110,0.2);margin:16px 0}
    .code-label{font-size:9px;letter-spacing:2px;color:rgba(201,169,110,0.6);text-transform:uppercase;margin-bottom:8px}
    .code{font-family:'Courier Prime',monospace;font-size:22px;font-weight:700;color:#C9A96E;letter-spacing:4px;background:rgba(201,169,110,0.1);border:1px solid rgba(201,169,110,0.3);border-radius:10px;padding:12px 20px;display:inline-block}
    .footer{display:flex;justify-content:space-between;align-items:flex-end;margin-top:20px}
    .validity{font-size:10px;color:rgba(253,246,236,0.4)}
    .brand-small{font-size:9px;color:rgba(201,169,110,0.5);letter-spacing:1px}
    .info-box{background:#fff;border-radius:14px;padding:20px 24px;margin-top:24px;border:2px dashed #C9A96E}
    .info-title{font-size:11px;color:#8A7A6A;letter-spacing:1px;text-transform:uppercase;margin-bottom:10px}
    .info-row{display:flex;justify-content:space-between;font-size:12px;margin-bottom:6px;color:#3A2E28;gap:12px}
    .info-row span:last-child{font-weight:600;color:#1A0E08;text-align:right}
    .instructions{background:#f9f5ef;border-radius:10px;padding:14px 18px;margin-top:16px;font-size:11px;color:#8A7A6A;line-height:1.7;text-align:center}
    @media print{body{background:white;padding:0}.card{box-shadow:none}}
  </style></head><body>
  <div style="width:520px">
    <div class="card">
      <div class="orb1"></div><div class="orb2"></div>
      <div class="top">
        <div>
          <div class="logo">SHINY<span>C</span>ANDLE</div>
          <div class="subtitle">Moroccan Hair Spa · Barcelona</div>
        </div>
        <div>
          <div class="badge">Tarjeta Regalo</div>
          <div class="amount">${bigRight}</div>
        </div>
      </div>
      ${card.recipientName?`<div class="recipient">Para: <strong>${escH(card.recipientName)}</strong></div>`:''}
      ${card.message?`<div class="message">"${escH(card.message)}"</div>`:''}
      ${svc?`<div class="svc"><div class="svc-title">Tu regalo incluye</div>${lines.map(l=>`<div class="l">${l.qty}× ${escH(l.name)}</div>`).join('')}</div>`:''}
      <div class="sep"></div>
      <div class="code-label">Código de canje</div>
      <div class="code">${escH(card.code)}</div>
      <div class="footer">
        <div class="validity">Válida hasta ${escH(card.expiryDate)}</div>
        <div class="brand-small">shinycandle.vercel.app</div>
      </div>
    </div>
    <div class="info-box">
      <div class="info-title">Detalles de la tarjeta</div>
      <div class="info-row"><span>Código</span><span>${escH(card.code)}</span></div>
      ${svc?`<div class="info-row"><span>Servicios</span><span>${lines.map(l=>`${l.qty}× ${escH(l.name)}`).join('<br/>')}</span></div>`:''}
      ${showAmt(card)?`<div class="info-row"><span>${svc?'Valor':'Importe'}</span><span>${Number(card.amount).toFixed(2)}€</span></div>`:''}
      ${card.recipientName?`<div class="info-row"><span>Para</span><span>${escH(card.recipientName)}</span></div>`:''}
      <div class="info-row"><span>Válida hasta</span><span>${escH(card.expiryDate)}</span></div>
    </div>
    <div class="instructions">
      Presenta este código en C/ Sant Antoni Maria Claret 79, Barcelona<br/>
      o úsalo al realizar tu reserva online · +34 605 010 487
    </div>
  </div>
  <script>window.onload=()=>window.print()</script>
  </body></html>`);
  w.document.close();
}

// Tarjeta interactiva autónoma (un único .html que gira, se inclina y copia el código)
function giftCardInteractiveHTML(card){
  const svc=isSvcCard(card);
  const lines=svcLines(card);
  const frontList=lines.slice(0,3).map(l=>`<div class="sl">${l.qty}× ${escH(l.name)}</div>`).join('')+(lines.length>3?`<div class="sl more">y ${lines.length-3} más…</div>`:'');
  const backList=lines.map(l=>`<div class="sl">${l.qty}× ${escH(l.name)}</div>`).join('');
  const big=showAmt(card)?`${Number(card.amount).toFixed(0)}€`:'✦';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tarjeta Regalo · ShinyCandle</title>
<style>
${giftCardStyles()}
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
html,body{height:100%}
body{background:radial-gradient(circle at 50% 30%,#3a2416 0%,#150b06 70%);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:20px;font-family:'Nunito',system-ui,sans-serif;color:#FDF6EC;overflow-x:hidden}
.spark{position:fixed;width:3px;height:3px;border-radius:50%;background:#F0D9A0;opacity:0;animation:tw 4s infinite}
@keyframes tw{0%,100%{opacity:0;transform:translateY(0) scale(.5)}50%{opacity:.9;transform:translateY(-18px) scale(1.4)}}
.hello{font-family:'Cormorant Garamond',serif;font-size:15px;letter-spacing:.35em;color:#C9A96E;text-transform:uppercase;opacity:0;animation:fi 1s .2s forwards}
@keyframes fi{to{opacity:1}}
.flipper{position:absolute;opacity:0;pointer-events:none;width:0;height:0}
.flipper:checked ~ .scene .card{--f:1}
.scene{display:block;width:min(92vw,440px);perspective:1400px;cursor:pointer;opacity:0;transform:translateY(24px) scale(.96);animation:in .9s .35s cubic-bezier(.2,.8,.2,1) forwards;touch-action:manipulation}
@keyframes in{to{opacity:1;transform:none}}
.card{position:relative;width:100%;aspect-ratio:1.6/1;transform-style:preserve-3d;transition:transform .8s cubic-bezier(.4,0,.2,1);transform:rotateY(calc(var(--f,0)*180deg + var(--ry,0)*1deg)) rotateX(calc(var(--rx,0)*1deg))}
.card.drag{transition:none}
.face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:20px;padding:5.5%;border:1px solid rgba(201,169,110,.25);overflow:hidden;box-shadow:0 30px 70px rgba(0,0,0,.55)}
.front{background:linear-gradient(135deg,#1A0E08 0%,#2C1A10 55%,#1A0E08 100%)}
.back{background:linear-gradient(135deg,#231815,#1A1210);transform:rotateY(180deg);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.shine{position:absolute;inset:0;background:linear-gradient(115deg,transparent 35%,rgba(240,217,160,.18) 50%,transparent 65%);transform:translateX(-120%);animation:sh 4.5s 1.4s infinite;pointer-events:none}
@keyframes sh{0%{transform:translateX(-120%)}35%,100%{transform:translateX(120%)}}
.orb1{position:absolute;top:-40px;right:-40px;width:150px;height:150px;border-radius:50%;border:1px solid rgba(201,169,110,.12);background:rgba(201,169,110,.05)}
.orb2{position:absolute;bottom:-50px;left:-30px;width:190px;height:190px;border-radius:50%;border:1px solid rgba(201,169,110,.08)}
.in{position:relative;height:100%;display:flex;flex-direction:column;justify-content:space-between}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.logo{font-family:'Cormorant Garamond',serif;font-size:clamp(13px,4vw,17px);letter-spacing:.22em;color:#C9A96E;font-weight:300;white-space:nowrap}
.logo b{font-weight:600}
.sub{font-size:clamp(6px,1.9vw,8px);letter-spacing:.18em;color:rgba(201,169,110,.55);margin-top:2px;white-space:nowrap}
.badge{font-size:clamp(7px,2vw,9px);letter-spacing:.2em;color:rgba(253,246,236,.55);text-transform:uppercase;text-align:right;margin-bottom:4px}
.amt{font-family:'Playfair Display',serif;font-size:clamp(26px,8vw,36px);font-weight:700;line-height:1;text-align:right;color:#FDF6EC}
.to{font-size:clamp(11px,3.3vw,13px);color:rgba(253,246,236,.55);margin-bottom:3px}
.to b{color:#FDF6EC;font-family:'Playfair Display',serif}
.msg{font-size:clamp(10px,3vw,12px);color:rgba(253,246,236,.5);font-style:italic;margin-bottom:5px}
.lbl{font-size:clamp(7px,2vw,9px);letter-spacing:.2em;color:rgba(201,169,110,.6);text-transform:uppercase;margin-bottom:3px}
.sl{font-family:'Playfair Display',serif;font-size:clamp(11px,3.4vw,14px);color:#FDF6EC;line-height:1.35}
.sl.more{color:rgba(253,246,236,.45);font-style:italic}
.foot{font-size:clamp(8px,2.4vw,10px);color:rgba(201,169,110,.55)}
.code{font-family:'Courier Prime',monospace;font-size:clamp(17px,5.4vw,24px);font-weight:700;color:#C9A96E;letter-spacing:.2em;background:rgba(201,169,110,.1);border:2px solid rgba(201,169,110,.3);border-radius:14px;padding:2% 5%;margin-top:2%}
.bk-small{font-size:clamp(9px,2.7vw,11px);color:rgba(253,246,236,.45);margin-top:3%;line-height:1.6}
.bk-list{margin-top:2%;max-height:42%;overflow:auto;width:100%;-webkit-overflow-scrolling:touch}
.btns{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;opacity:0;animation:fi 1s 1s forwards}
html:not(.js) .copy{display:none}
.sel{-webkit-user-select:all;user-select:all}
button{font-family:inherit;border:1px solid rgba(201,169,110,.5);background:rgba(201,169,110,.12);color:#F0D9A0;border-radius:30px;padding:11px 20px;font-size:13px;font-weight:600;cursor:pointer}
button:active{transform:scale(.97)}
.tap{font-size:11px;color:rgba(253,246,236,.35);opacity:0;animation:fi 1s 1.2s forwards}
a.cta{color:#150b06;background:linear-gradient(90deg,#C9A96E,#F0D9A0,#C9A96E);border-radius:30px;padding:11px 22px;font-size:13px;font-weight:700;text-decoration:none}
</style></head><body>
<div class="hello">Un regalo para ti</div>
<script>document.documentElement.className='js'</script>
<input type="checkbox" id="flipper" class="flipper" aria-label="Girar tarjeta">
<label class="scene" id="scene" for="flipper" aria-label="Tarjeta regalo. Toca para girar">
  <div class="card" id="card">
    <div class="face front"><div class="orb1"></div><div class="orb2"></div><div class="shine"></div>
      <div class="in">
        <div class="top">
          <div><div class="logo">SHINY<b>C</b>ANDLE</div><div class="sub">MOROCCAN HAIR SPA · BARCELONA</div></div>
          <div><div class="badge">Tarjeta Regalo</div><div class="amt">${big}</div></div>
        </div>
        <div>
          ${card.recipientName?`<div class="to">Para: <b>${escH(card.recipientName)}</b></div>`:''}
          ${card.message?`<div class="msg">"${escH(card.message)}"</div>`:''}
          ${svc?`<div class="lbl">Tu regalo incluye</div>${frontList}`:''}
          <div class="foot" style="margin-top:6px">Válida hasta ${escH(card.expiryDate)} · ✦ Toca para ver el código</div>
        </div>
      </div>
    </div>
    <div class="face back"><div class="shine"></div>
      <div class="lbl" style="font-size:clamp(8px,2.4vw,10px);letter-spacing:.3em">Código de canje</div>
      <div class="code sel" id="code">${escH(card.code)}</div>
      ${svc?`<div class="bk-list"><div class="lbl">Incluye</div>${backList}</div>`:''}
      <div class="bk-small">Preséntalo en C/ Sant Antoni Maria Claret 79, Barcelona<br/>o úsalo al reservar online · +34 605 010 487</div>
    </div>
  </div>
</label>
<div class="tap">Toca la tarjeta para girarla</div>
<div class="btns">
  <button id="copy" class="copy" type="button">Copiar código</button>
  <a class="cta" href="https://shinycandle.vercel.app" target="_blank" rel="noopener">Reservar ahora</a>
</div>
<script>
(function(){
  var card=document.getElementById('card'),scene=document.getElementById('scene'),f=0;
  for(var i=0;i<18;i++){var s=document.createElement('i');s.className='spark';s.style.left=Math.random()*100+'vw';s.style.top=Math.random()*100+'vh';s.style.animationDelay=(Math.random()*4)+'s';s.style.animationDuration=(3+Math.random()*3)+'s';document.body.appendChild(s);}
  scene.addEventListener('pointermove',function(e){
    if(e.pointerType==='touch')return;
    var r=scene.getBoundingClientRect();
    card.classList.add('drag');
    card.style.setProperty('--ry',((e.clientX-r.left)/r.width-.5)*14);
    card.style.setProperty('--rx',-((e.clientY-r.top)/r.height-.5)*14);
  });
  scene.addEventListener('pointerleave',function(){card.classList.remove('drag');card.style.setProperty('--ry',0);card.style.setProperty('--rx',0);});
  document.getElementById('copy').addEventListener('click',function(){
    var b=this,t=document.getElementById('code').textContent;
    function ok(){b.textContent='¡Copiado!';setTimeout(function(){b.textContent='Copiar código';},1800);}
    if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(ok,ok);}else{var x=document.createElement('textarea');x.value=t;document.body.appendChild(x);x.select();try{document.execCommand('copy');}catch(e){}x.remove();ok();}
  });
})();
</script></body></html>`;
}

async function downloadGiftCard(card){
  const html=giftCardInteractiveHTML(card);
  const name=`TarjetaRegalo-ShinyCandle-${card.code}.html`;
  const blob=new Blob([html],{type:'text/html'});
  try{
    if(typeof File!=='undefined'&&navigator.canShare){
      const file=new File([blob],name,{type:'text/html'});
      if(navigator.canShare({files:[file]})){await navigator.share({files:[file],title:'Tarjeta Regalo ShinyCandle'});return;}
    }
  }catch(e){if(e&&e.name==='AbortError')return;}
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
}

function GiftCardVisual({card,small=false}){
  const [flipped,setFlipped]=useState(false);
  const G='#C9A96E';
  const svc=isSvcCard(card);
  const lines=svcLines(card).filter(l=>l.left>0);
  const hide=!showAmt(card);
  const big=hide?'✦':fmt(card.balance);
  if(small)return(
    <div style={{background:'linear-gradient(135deg,#1A0E08,#2C1A10)',borderRadius:12,padding:'14px 16px',border:`1px solid ${G}33`,position:'relative',overflow:'hidden'}}>
      <div style={{position:'absolute',top:-18,right:-18,width:70,height:70,borderRadius:'50%',background:`${G}08`}}/>
      <div style={{fontSize:9,letterSpacing:2,color:G,textTransform:'uppercase',fontWeight:600,marginBottom:5}}>Tarjeta Regalo · ShinyCandle</div>
      {svc
        ? <div style={{fontFamily:"'Playfair Display',serif",fontSize:14,color:'#FDF6EC',lineHeight:1.4}}>{lines.length?lines.map((l,i)=><div key={i}>{svcText(l)}</div>):'Todos los servicios canjeados'}</div>
        : <div style={{fontFamily:"'Playfair Display',serif",fontSize:24,color:'#FDF6EC',fontWeight:700}}>{big}</div>}
      {!svc&&!hide&&card.balance<card.amount&&<div style={{fontSize:10,color:'rgba(253,246,236,0.45)',marginTop:1}}>saldo de {fmt(card.amount)}</div>}
      <div style={{marginTop:10,display:'flex',justifyContent:'space-between',alignItems:'flex-end'}}>
        <div style={{fontSize:10,color:'rgba(201,169,110,0.7)',fontFamily:'monospace',letterSpacing:1}}>{card.code}</div>
        <div style={{fontSize:9,color:'rgba(253,246,236,0.35)'}}>hasta {card.expiryDate}</div>
      </div>
    </div>
  );
  return(
    <div>
      <div style={{perspective:1200,cursor:'pointer',userSelect:'none'}} onClick={()=>setFlipped(f=>!f)}>
        <div style={{position:'relative',width:'100%',paddingBottom:svc?'72%':'62.5%',transformStyle:'preserve-3d',transition:'transform .65s cubic-bezier(.4,0,.2,1)',transform:flipped?'rotateY(180deg)':'none'}}>
          <div style={{position:'absolute',inset:0,backfaceVisibility:'hidden',background:'linear-gradient(135deg,#1A0E08 0%,#2C1A10 55%,#1A0E08 100%)',borderRadius:20,padding:28,border:`1px solid ${G}25`,overflow:'hidden',boxShadow:'0 24px 64px rgba(0,0,0,0.35)'}}>
            <div style={{position:'absolute',top:-40,right:-40,width:160,height:160,borderRadius:'50%',border:`1px solid ${G}10`,background:`${G}05`}}/>
            <div style={{position:'absolute',bottom:-50,left:-30,width:200,height:200,borderRadius:'50%',border:`1px solid ${G}07`}}/>
            <div style={{position:'relative',height:'100%',display:'flex',flexDirection:'column',justifyContent:'space-between'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
                <div>
                  <div style={{fontFamily:"'Cormorant Garamond',serif",fontSize:16,letterSpacing:3,color:G,fontWeight:300}}>SHINY<span style={{fontWeight:600}}>C</span>ANDLE</div>
                  <div style={{fontSize:8,letterSpacing:2,color:`${G}80`,marginTop:2}}>MOROCCAN HAIR SPA · BARCELONA</div>
                </div>
                <div style={{textAlign:'right'}}>
                  <div style={{fontSize:9,letterSpacing:2,color:'rgba(253,246,236,0.55)',textTransform:'uppercase',marginBottom:4}}>Tarjeta Regalo</div>
                  <div style={{fontFamily:"'Playfair Display',serif",fontSize:32,color:'#FDF6EC',fontWeight:700,lineHeight:1}}>{big}</div>
                  {!svc&&!hide&&card.balance<card.amount&&<div style={{fontSize:10,color:'rgba(253,246,236,0.45)',marginTop:2}}>saldo restante</div>}
                </div>
              </div>
              <div>
                {card.recipientName&&<div style={{fontSize:13,color:'rgba(253,246,236,0.55)',marginBottom:3}}>Para: <span style={{color:'#FDF6EC',fontWeight:600,fontFamily:"'Playfair Display',serif"}}>{card.recipientName}</span></div>}
                {card.message&&<div style={{fontSize:11,color:'rgba(253,246,236,0.45)',fontStyle:'italic',marginBottom:6}}>"{card.message}"</div>}
                {svc&&<div style={{marginBottom:6}}>
                  <div style={{fontSize:9,letterSpacing:2,color:`${G}99`,textTransform:'uppercase',marginBottom:3}}>Tu regalo incluye</div>
                  {lines.length===0&&<div style={{fontSize:12,color:'rgba(253,246,236,0.5)'}}>Todos los servicios canjeados</div>}
                  {lines.slice(0,3).map((l,i)=><div key={i} style={{fontFamily:"'Playfair Display',serif",fontSize:14,color:'#FDF6EC',lineHeight:1.4}}>{svcText(l)}</div>)}
                  {lines.length>3&&<div style={{fontSize:11,color:'rgba(253,246,236,0.45)',fontStyle:'italic'}}>y {lines.length-3} más…</div>}
                </div>}
                <div style={{fontSize:10,color:`${G}60`}}>Válida hasta {card.expiryDate} · ✦ Toca para ver el código</div>
              </div>
            </div>
          </div>
          <div style={{position:'absolute',inset:0,backfaceVisibility:'hidden',transform:'rotateY(180deg)',background:'linear-gradient(135deg,#231815,#1A1210)',borderRadius:20,padding:28,border:`1px solid ${G}25`,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',boxShadow:'0 24px 64px rgba(0,0,0,0.35)'}}>
            <div style={{fontSize:9,letterSpacing:3,color:`${G}70`,marginBottom:18,textTransform:'uppercase'}}>Código de canje</div>
            <div style={{fontFamily:'monospace',fontSize:26,fontWeight:700,color:G,letterSpacing:5,background:`${G}10`,border:`2px solid ${G}30`,borderRadius:14,padding:'16px 28px',textAlign:'center'}}>{card.code}</div>
            <div style={{fontSize:11,color:'rgba(253,246,236,0.4)',marginTop:18,textAlign:'center',lineHeight:1.7}}>Presenta este código en tienda<br/>o al realizar tu reserva</div>
            {!svc&&!hide&&<div style={{marginTop:18,background:`${G}12`,borderRadius:10,padding:'10px 20px',textAlign:'center'}}>
              <div style={{fontSize:11,color:'rgba(253,246,236,0.5)'}}>Saldo disponible</div>
              <div style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:G,fontWeight:700}}>{fmt(card.balance)}</div>
            </div>}
          </div>
        </div>
      </div>
      <div style={{textAlign:'center',fontSize:11,color:'rgba(253,246,236,0.3)',marginTop:10}}>↻ Toca la tarjeta para ver el código</div>
    </div>
  );
}

// Selector de servicios reutilizable (web y admin). sel = {idServicio: cantidad}
function GiftServicePicker({services,sel,setSel,theme}){
  const T=theme;
  const chg=(id,d)=>setSel(p=>{const n=Math.max(0,(p[id]||0)+d);const c={...p};if(n===0)delete c[id];else c[id]=n;return c;});
  return(
    <div style={{display:'flex',flexDirection:'column',gap:8,maxHeight:260,overflowY:'auto',paddingRight:2}}>
      {services.length===0&&<div style={{fontSize:12,color:T.muted}}>No hay servicios disponibles.</div>}
      {services.map(s=>{
        const q=sel[s.id]||0;
        return(
          <div key={s.id} style={{display:'flex',alignItems:'center',gap:10,padding:'10px 12px',border:`1.5px solid ${q>0?T.gold:T.bd}`,borderRadius:12,background:q>0?`${T.gold}12`:'transparent'}}>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:13,fontWeight:600,color:T.text,lineHeight:1.3}}>{s.name}</div>
              <div style={{fontSize:11,color:T.muted}}>{s.duration?`${s.duration} min · `:''}{fmt(parseFloat(s.price)||0)}</div>
            </div>
            <div style={{display:'flex',alignItems:'center',gap:8,flexShrink:0}}>
              <button type="button" onClick={()=>chg(s.id,-1)} disabled={q===0} style={{width:28,height:28,borderRadius:8,border:`1px solid ${T.bd}`,background:'transparent',color:T.text,cursor:q===0?'default':'pointer',opacity:q===0?.35:1,fontSize:16,lineHeight:1,padding:0}}>−</button>
              <span style={{minWidth:14,textAlign:'center',fontSize:14,fontWeight:700,color:q>0?T.gold:T.muted}}>{q}</span>
              <button type="button" onClick={()=>chg(s.id,1)} style={{width:28,height:28,borderRadius:8,border:`1px solid ${T.gold}`,background:`${T.gold}18`,color:T.gold,cursor:'pointer',fontSize:16,lineHeight:1,padding:0}}>+</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function GiftCardPurchaseModal({D,commit,isMobile,onClose}){
  const [step,setStep]=useState(1);
  const [giftType,setGiftType]=useState('amount');
  const [showAmount,setShowAmount]=useState(true);
  const [sel,setSel]=useState({});
  const [amount,setAmount]=useState(50);
  const [customAmt,setCustomAmt]=useState('');
  const [isCustom,setIsCustom]=useState(false);
  const [buyerName,setBuyerName]=useState('');
  const [buyerEmail,setBuyerEmail]=useState('');
  const [recipientName,setRecipientName]=useState('');
  const [recipientEmail,setRecipientEmail]=useState('');
  const [message,setMessage]=useState('');
  const [method,setMethod]=useState('bizum');
  const [saving,setSaving]=useState(false);
  const [card,setCard]=useState(null);
  const svcList=(D.services||[]).filter(s=>s.active!==false&&s.webVisible!==false);
  const chosen=svcList.filter(s=>(sel[s.id]||0)>0).map(s=>({id:s.id,name:s.name,qty:sel[s.id],price:parseFloat(s.price)||0,used:0}));
  const isSvc=giftType==='services';
  const finalAmount=isSvc?svcTotal(chosen):(isCustom?(parseFloat(customAmt)||0):amount);
  const valid=isSvc?chosen.length>0:finalAmount>=10;
  const G=WEB.gold;
  const confirm=()=>{
    if(!buyerName.trim()||!buyerEmail.trim()){alert('Completa tu nombre y email.');return;}
    if(!valid){alert(isSvc?'Elige al menos un servicio.':'El importe mínimo es 10€.');return;}
    setSaving(true);
    const code=generateGiftCode((D.giftCards||[]).map(c=>c.code));
    const today=new Date().toISOString().split('T')[0];
    const newCard={id:nid(D.giftCards||[]),code,amount:finalAmount,balance:finalAmount,giftType,showAmount,services:isSvc?chosen:[],buyerName:buyerName.trim(),buyerEmail:buyerEmail.trim(),recipientName:recipientName.trim()||buyerName.trim(),recipientEmail:recipientEmail.trim()||buyerEmail.trim(),message:message.trim(),method,purchaseDate:today,expiryDate:giftExpiryDate(today),status:'pending',usages:[],source:'web'};
    commit({...D,giftCards:[...(D.giftCards||[]),newCard]});
    setCard(newCard);setSaving(false);setStep(4);
  };
  const METS=[{id:'bizum',label:'Bizum',ico:'📱',info:'+34 674 461 598'},{id:'transferencia',label:'Transferencia',ico:'🏦',info:'Te enviamos los datos por email'},{id:'tienda',label:'En tienda',ico:'🏪',info:'Paga al recoger o en tu próxima visita'}];
  const summary=isSvc?(chosen.length?chosen.map(c=>`${c.qty}× ${c.name}`).join(' · '):'Sin servicios'):fmt(finalAmount);
  const tabBtn=(k,l)=>(<button type="button" onClick={()=>setGiftType(k)} style={{flex:1,padding:'11px',border:`2px solid ${giftType===k?G:WEB.bd}`,borderRadius:12,background:giftType===k?`${G}15`:WEB.sf,color:giftType===k?G:WEB.muted,fontWeight:600,fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>{l}</button>);
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(26,20,16,0.7)',display:'flex',alignItems:isMobile?'flex-end':'center',justifyContent:'center',zIndex:100,backdropFilter:'blur(4px)',padding:isMobile?0:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:WEB.sf,borderRadius:isMobile?'22px 22px 0 0':24,width:'100%',maxWidth:540,maxHeight:isMobile?'94dvh':'92vh',overflowY:'auto',boxShadow:'0 -12px 48px rgba(0,0,0,0.25)'}}>
        {isMobile&&<div style={{width:40,height:4,background:WEB.bd,borderRadius:2,margin:'12px auto 0'}}/>}
        <div style={{padding:isMobile?'14px 20px 0':'22px 26px 0',display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
          <div><div style={{fontSize:10,color:G,letterSpacing:2,textTransform:'uppercase',fontWeight:600}}>✦ ShinyCandle</div><div style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?18:22,fontWeight:700,color:WEB.dark,marginTop:3}}>{step===4?'¡Tarjeta creada!':'Tarjeta Regalo'}</div></div>
          <button onClick={onClose} style={{background:WEB.light,border:'none',borderRadius:10,padding:8,cursor:'pointer',color:WEB.muted}}><X size={16}/></button>
        </div>
        <div style={{padding:isMobile?'16px 20px 32px':'18px 26px 32px'}}>
          {step===1&&<div>
            <div style={{display:'flex',gap:10,marginBottom:18}}>{tabBtn('amount','💶 Un importe')}{tabBtn('services','✨ Servicios')}</div>
            {!isSvc&&<>
              <div style={{fontSize:14,fontWeight:600,color:WEB.text,marginBottom:4}}>¿Cuánto quieres regalar?</div>
              <div style={{fontSize:12,color:WEB.muted,marginBottom:18}}>Válida para cualquier servicio o producto de ShinyCandle.</div>
              <div style={{display:'grid',gridTemplateColumns:'repeat(3,1fr)',gap:10,marginBottom:12}}>
                {GIFT_AMOUNTS.map(a=>(<button key={a} onClick={()=>{setAmount(a);setIsCustom(false);}} style={{padding:'14px 8px',border:`2px solid ${!isCustom&&amount===a?G:WEB.bd}`,borderRadius:14,background:!isCustom&&amount===a?`${G}15`:WEB.sf,cursor:'pointer',fontFamily:'inherit',textAlign:'center'}}><div style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?18:22,fontWeight:700,color:!isCustom&&amount===a?G:WEB.text}}>{a}€</div></button>))}
              </div>
              <button onClick={()=>setIsCustom(true)} style={{width:'100%',padding:'12px',border:`2px solid ${isCustom?G:WEB.bd}`,borderRadius:14,background:isCustom?`${G}15`:WEB.sf,cursor:'pointer',fontFamily:'inherit',textAlign:'left',marginBottom:isCustom?10:0,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                <span style={{fontSize:13,color:isCustom?G:WEB.muted,fontWeight:600}}>Importe personalizado</span><span style={{fontSize:12,color:WEB.muted}}>mín. 10€</span>
              </button>
              {isCustom&&<input type="number" value={customAmt} onChange={e=>setCustomAmt(e.target.value)} placeholder="Ej. 35" min="10" style={{width:'100%',padding:'12px 14px',border:`1px solid ${G}44`,borderRadius:12,fontSize:16,fontFamily:'inherit',outline:'none',background:'#fff',color:'#1A0E08',marginBottom:4}}/>}
            </>}
            {isSvc&&<>
              <div style={{fontSize:14,fontWeight:600,color:WEB.text,marginBottom:4}}>¿Qué servicios quieres regalar?</div>
              <div style={{fontSize:12,color:WEB.muted,marginBottom:14}}>Puedes elegir uno o varios, y repetir el mismo servicio.</div>
              <GiftServicePicker services={svcList} sel={sel} setSel={setSel} theme={{gold:G,bd:WEB.bd,text:WEB.text,muted:WEB.muted}}/>
            </>}
            <label style={{display:'flex',alignItems:'center',gap:10,margin:'16px 0 0',padding:'11px 14px',border:`1px solid ${WEB.bd}`,borderRadius:12,cursor:'pointer',fontSize:13,color:WEB.text}}>
              <input type="checkbox" checked={showAmount} onChange={e=>setShowAmount(e.target.checked)} style={{width:18,height:18,accentColor:G}}/>
              <span>Mostrar el importe en la tarjeta<div style={{fontSize:11,color:WEB.muted,marginTop:2}}>{showAmount?'La persona regalada verá cuánto vale.':'El importe quedará oculto en la tarjeta.'}</div></span>
            </label>
            <div style={{background:`${G}10`,borderRadius:12,padding:'12px 16px',margin:'16px 0',display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
              <span style={{fontSize:13,color:WEB.muted}}>{isSvc?'Total a pagar':'Valor de la tarjeta'}</span>
              <span style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:G,fontWeight:700}}>{fmt(finalAmount)}</span>
            </div>
            <button disabled={!valid} onClick={()=>setStep(2)} style={{width:'100%',padding:'13px',border:'none',borderRadius:12,background:valid?G:'#9A8A6A',color:'#fff',fontSize:14,fontWeight:600,cursor:valid?'pointer':'not-allowed',fontFamily:'inherit'}}>Continuar →</button>
          </div>}
          {step===2&&<div>
            <button onClick={()=>setStep(1)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:16,padding:0}}><ChevronLeft size={14}/>Cambiar regalo</button>
            <div style={{background:`${G}10`,border:`1px solid ${G}25`,borderRadius:12,padding:'10px 14px',marginBottom:18,display:'flex',justifyContent:'space-between',gap:12,alignItems:'center'}}><span style={{fontSize:13,color:WEB.muted}}>{isSvc?'Servicios':'Tarjeta de'}</span><span style={{fontFamily:"'Playfair Display',serif",fontSize:isSvc?13:18,color:G,fontWeight:700,textAlign:'right'}}>{summary}</span></div>
            <div style={{fontSize:12,color:G,fontWeight:600,letterSpacing:1,textTransform:'uppercase',marginBottom:12}}>Tus datos</div>
            {[['Tu nombre *',buyerName,setBuyerName,'text'],['Tu email *',buyerEmail,setBuyerEmail,'email']].map(([lbl,val,fn,type])=>(<div key={lbl} style={{marginBottom:11}}><label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>{lbl}</label><input type={type} value={val} onChange={e=>fn(e.target.value)} style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:16,fontFamily:'inherit',outline:'none',background:'#fff',color:'#1A0E08'}}/></div>))}
            <div style={{fontSize:12,color:G,fontWeight:600,letterSpacing:1,textTransform:'uppercase',margin:'16px 0 12px'}}>Datos del destinatario (opcional)</div>
            {[['Nombre del destinatario',recipientName,setRecipientName,'text'],['Email del destinatario',recipientEmail,setRecipientEmail,'email']].map(([lbl,val,fn,type])=>(<div key={lbl} style={{marginBottom:11}}><label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>{lbl}</label><input type={type} value={val} onChange={e=>fn(e.target.value)} placeholder={lbl} style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:16,fontFamily:'inherit',outline:'none',background:'#fff',color:'#1A0E08'}}/></div>))}
            <div style={{marginBottom:18}}><label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>Mensaje personalizado</label><textarea value={message} onChange={e=>setMessage(e.target.value)} rows={2} placeholder="Ej. ¡Feliz cumpleaños! Mereces este momento de bienestar 🌹" style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none',resize:'none',background:'#fff',color:'#1A0E08'}}/></div>
            <button onClick={()=>setStep(3)} disabled={!buyerName.trim()||!buyerEmail.trim()} style={{width:'100%',padding:'13px',border:'none',borderRadius:12,background:buyerName&&buyerEmail?G:'#9A8A6A',color:'#fff',fontSize:14,fontWeight:600,cursor:buyerName&&buyerEmail?'pointer':'not-allowed',fontFamily:'inherit'}}>Continuar →</button>
          </div>}
          {step===3&&<div>
            <button onClick={()=>setStep(2)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:16,padding:0}}><ChevronLeft size={14}/>Volver</button>
            <div style={{fontSize:14,fontWeight:600,color:WEB.text,marginBottom:16}}>¿Cómo quieres pagar?</div>
            {METS.map(m=>(<button key={m.id} onClick={()=>setMethod(m.id)} style={{display:'flex',alignItems:'center',gap:12,padding:'14px 16px',border:`2px solid ${method===m.id?G:WEB.bd}`,borderRadius:14,background:method===m.id?`${G}12`:WEB.sf,cursor:'pointer',fontFamily:'inherit',textAlign:'left',width:'100%',marginBottom:10}}><span style={{fontSize:22}}>{m.ico}</span><div style={{flex:1}}><div style={{fontSize:14,fontWeight:600,color:method===m.id?G:WEB.text}}>{m.label}</div><div style={{fontSize:12,color:WEB.muted,marginTop:2}}>{m.info}</div></div>{method===m.id&&<Check size={16} style={{color:G,flexShrink:0}}/>}</button>))}
            <div style={{background:WEB.light,borderRadius:12,padding:'12px 16px',margin:'14px 0 18px',fontSize:12,color:WEB.muted,lineHeight:1.7}}>
              {method==='bizum'&&'📱 Envía el pago al +34 674 461 598 con tu nombre. Activaremos la tarjeta en menos de 24h.'}
              {method==='transferencia'&&'🏦 Recibirás los datos bancarios en tu email. Activaremos la tarjeta al recibir el pago.'}
              {method==='tienda'&&'🏪 Recibirás tu tarjeta por email. El pago se realiza en C/ Sant Antoni Maria Claret 79.'}
            </div>
            <div style={{background:`${G}10`,border:`1px solid ${G}25`,borderRadius:12,padding:'12px 16px',marginBottom:18,display:'flex',justifyContent:'space-between',alignItems:'center'}}><span style={{fontSize:13,color:WEB.muted}}>Total a pagar</span><span style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:G,fontWeight:700}}>{fmt(finalAmount)}</span></div>
            <button disabled={saving} onClick={confirm} style={{width:'100%',padding:'14px',border:'none',borderRadius:12,background:saving?'#9A8A6A':G,color:'#fff',fontSize:15,fontWeight:700,cursor:saving?'wait':'pointer',fontFamily:'inherit'}}>{saving?'Generando tarjeta...':'✦ Confirmar pedido'}</button>
          </div>}
          {step===4&&card&&<div>
            <div style={{textAlign:'center',marginBottom:20}}>
              <div style={{width:56,height:56,borderRadius:'50%',background:`${G}20`,display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 12px'}}><Check size={26} style={{color:G}}/></div>
              <div style={{fontSize:13,color:WEB.muted,lineHeight:1.8}}>
                {card.method==='bizum'&&`Envía ${fmt(card.amount)} por Bizum al +34 674 461 598 con tu nombre. Activaremos la tarjeta en menos de 24h.`}
                {card.method==='transferencia'&&`Recibirás los datos bancarios en ${card.buyerEmail}. Activaremos la tarjeta al recibir el pago.`}
                {card.method==='tienda'&&`Paga en tienda y activaremos tu tarjeta al momento.`}
              </div>
            </div>
            <GiftCardVisual card={card}/>
            <div style={{background:WEB.light,borderRadius:12,padding:'12px 16px',margin:'16px 0 4px',fontSize:12,color:WEB.muted,textAlign:'center',lineHeight:1.7}}>✉ Tarjeta enviada a <strong style={{color:WEB.text}}>{card.buyerEmail}</strong>{card.recipientEmail&&card.recipientEmail!==card.buyerEmail&&<><br/>y a <strong style={{color:WEB.text}}>{card.recipientEmail}</strong></>}</div>
            <div style={{display:'flex',gap:10,marginTop:16,flexWrap:'wrap'}}>
              <button onClick={()=>downloadGiftCard(card)} style={{flex:'1 1 100%',padding:'13px',border:'none',borderRadius:12,background:G,color:'#fff',fontSize:14,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>⬇ Descargar tarjeta interactiva</button>
              <button onClick={onClose} style={{flex:1,padding:'13px',border:`1px solid ${WEB.bd}`,borderRadius:12,background:'transparent',color:WEB.muted,fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Cerrar</button>
              <button onClick={()=>printGiftCard(card)} style={{flex:1,padding:'13px',border:`1px solid ${G}`,borderRadius:12,background:'transparent',color:G,fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>🖨 Imprimir</button>
            </div>
          </div>}
        </div>
      </div>
    </div>
  );
}

function AdminTarjetas({D,commit,ask}){
  const [filter,setFilter]=useState('all');
  const [redeemCode,setRedeemCode]=useState('');
  const [redeemCard,setRedeemCard]=useState(null);
  const [redeemAmt,setRedeemAmt]=useState('');
  const [redeemMsg,setRedeemMsg]=useState('');
  const [showCreate,setShowCreate]=useState(false);
  const EMPTY_NEW={amount:50,giftType:'amount',showAmount:true,recipientName:'',recipientEmail:'',buyerName:'',buyerEmail:'',message:'',method:'tienda'};
  const [newCard,setNewCard]=useState(EMPTY_NEW);
  const [newSel,setNewSel]=useState({});
  const today=tod();
  const cards=(D.giftCards||[]).filter(c=>filter==='all'||c.status===filter).sort((a,b)=>b.purchaseDate.localeCompare(a.purchaseDate));
  const [activating,setActivating]=useState(null); // {id, method, notes}
  const activate=id=>{
    const card=(D.giftCards||[]).find(c=>c.id===id);
    setActivating({id,method:card?.method||'efectivo',notes:''});
  };
  const confirmActivate=()=>{
    if(!activating)return;
    const card=(D.giftCards||[]).find(c=>c.id===activating.id);
    if(!card)return;
    const tx={id:nid(D.transactions||[]),date:tod(),type:'income',category:'Tarjetas Regalo',description:`Tarjeta regalo ${card.code}${card.recipientName?' — '+card.recipientName:''}`,amount:card.amount,method:activating.method,notes:activating.notes};
    commit({...D,
      giftCards:(D.giftCards||[]).map(c=>c.id===activating.id?{...c,status:'active'}:c),
      transactions:[...(D.transactions||[]),tx]
    });
    setActivating(null);
  };
  const expire=id=>commit({...D,giftCards:(D.giftCards||[]).map(c=>c.id===id?{...c,status:'expired'}:c)});
  const del=id=>ask(()=>commit({...D,giftCards:(D.giftCards||[]).filter(c=>c.id!==id)}),'¿Eliminar esta tarjeta?');
  const findCard=()=>{
    const found=(D.giftCards||[]).find(c=>c.code.toUpperCase()===redeemCode.toUpperCase().trim());
    if(!found){setRedeemMsg('❌ Código no encontrado');setRedeemCard(null);return;}
    if(found.status==='pending'){setRedeemMsg('⏳ Pendiente de pago — actívala primero');setRedeemCard(null);return;}
    if(found.status==='expired'){setRedeemMsg('⚠️ Tarjeta caducada');setRedeemCard(null);return;}
    if(found.status==='used'||(found.giftType==='services'?svcLeft(found)<=0:found.balance<=0)){setRedeemMsg('⚠️ Sin saldo disponible');setRedeemCard(null);return;}
    setRedeemCard(found);setRedeemMsg('');
  };
  const doRedeem=()=>{
    const amt=parseFloat(redeemAmt)||0;
    if(!redeemCard||amt<=0)return;
    if(amt>redeemCard.balance){alert(`Saldo insuficiente. Disponible: ${fmt(redeemCard.balance)}`);return;}
    const newBal=parseFloat((redeemCard.balance-amt).toFixed(2));
    commit({...D,giftCards:(D.giftCards||[]).map(c=>c.id===redeemCard.id?{...c,balance:newBal,status:newBal<=0?'used':'active',usages:[...(c.usages||[]),{date:today,amount:amt,description:'Canjeo en tienda'}]}:c)});
    setRedeemMsg(`✅ Canjeados ${fmt(amt)}. Saldo restante: ${fmt(newBal)}`);
    setRedeemCard(null);setRedeemCode('');setRedeemAmt('');
  };
  const redeemService=idx=>{
    const c=(D.giftCards||[]).find(x=>x.id===redeemCard.id);
    if(!c)return;
    const sv=(c.services||[])[idx];
    if(!sv||(sv.qty||0)-(sv.used||0)<=0)return;
    const price=parseFloat(sv.price)||0;
    const services=(c.services||[]).map((x,i)=>i===idx?{...x,used:(x.used||0)+1}:x);
    const upd={...c,services};
    const left=svcLeft(upd);
    upd.balance=left<=0?0:Math.max(0,parseFloat(((c.balance||0)-price).toFixed(2)));
    upd.status=left<=0?'used':'active';
    upd.usages=[...(c.usages||[]),{date:today,amount:price,description:`Servicio canjeado: ${sv.name}`}];
    commit({...D,giftCards:(D.giftCards||[]).map(x=>x.id===c.id?upd:x)});
    if(left<=0){setRedeemMsg(`✅ Canjeado: ${sv.name}. La tarjeta ya no tiene servicios pendientes.`);setRedeemCard(null);setRedeemCode('');}
    else{setRedeemCard(upd);setRedeemMsg(`✅ Canjeado: ${sv.name}`);}
  };
  const [createdCard,setCreatedCard]=useState(null); // tarjeta recién creada para mostrar visual
  const createManual=()=>{
    const isSvcNew=newCard.giftType==='services';
    const chosenNew=(D.services||[]).filter(sv=>(newSel[sv.id]||0)>0).map(sv=>({id:sv.id,name:sv.name,qty:newSel[sv.id],price:parseFloat(sv.price)||0,used:0}));
    const amountNew=isSvcNew?svcTotal(chosenNew):(+newCard.amount||0);
    if(isSvcNew&&chosenNew.length===0){alert('Elige al menos un servicio');return;}
    if(!isSvcNew&&amountNew<5){alert('Importe mínimo 5€');return;}
    const code=generateGiftCode((D.giftCards||[]).map(c=>c.code));
    const created={id:nid(D.giftCards||[]),code,amount:amountNew,balance:amountNew,giftType:newCard.giftType,showAmount:newCard.showAmount!==false,services:isSvcNew?chosenNew:[],buyerName:newCard.buyerName||'Admin',buyerEmail:newCard.buyerEmail||'',recipientName:newCard.recipientName||'',recipientEmail:newCard.recipientEmail||'',message:newCard.message||'',method:newCard.method,purchaseDate:today,expiryDate:giftExpiryDate(today),status:'active',usages:[],source:'admin'};
    // Registrar ingreso en caja al crear
    const tx={id:nid(D.transactions||[]),date:today,type:'income',category:'Tarjetas Regalo',description:`Tarjeta regalo ${code}${created.recipientName?' — '+created.recipientName:''}`,amount:created.amount,method:created.method};
    commit({...D,giftCards:[...(D.giftCards||[]),created],transactions:[...(D.transactions||[]),tx]});
    setCreatedCard(created);
    setShowCreate(false);
    setNewCard(EMPTY_NEW);setNewSel({});
  };
  const stats={total:(D.giftCards||[]).length,active:(D.giftCards||[]).filter(c=>c.status==='active').length,pending:(D.giftCards||[]).filter(c=>c.status==='pending').length,balance:(D.giftCards||[]).filter(c=>c.status==='active').reduce((s,c)=>s+c.balance,0)};
  const NF=k=>e=>setNewCard(p=>({...p,[k]:e.target.value}));
  return(<div>
    {/* Modal tarjeta creada manualmente */}
    {createdCard&&(
      <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.82)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)',padding:16}}>
        <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:20,padding:26,width:500,maxHeight:'90vh',overflowY:'auto',boxShadow:'0 24px 64px rgba(0,0,0,0.4)'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:18}}>
            <div>
              <div style={{fontFamily:"'Playfair Display',serif",fontSize:20,color:A.text}}>✦ Tarjeta creada</div>
              <div style={{fontSize:12,color:A.muted,marginTop:3}}>Ingreso de {fmt(createdCard.amount)} registrado en Caja</div>
            </div>
            <button onClick={()=>setCreatedCard(null)} style={{background:'none',border:'none',color:A.muted,cursor:'pointer'}}><X size={18}/></button>
          </div>
          <GiftCardVisual card={createdCard}/>
          <div style={{background:`${A.gold}10`,border:`1px solid ${A.gold}25`,borderRadius:12,padding:'12px 16px',marginTop:18}}>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:A.muted,marginBottom:6}}>
              <span>Código</span>
              <span style={{fontFamily:'monospace',color:A.gold,fontWeight:700,letterSpacing:1}}>{createdCard.code}</span>
            </div>
            {createdCard.recipientName&&<div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:A.muted,marginBottom:6}}><span>Para</span><span style={{color:A.text,fontWeight:600}}>{createdCard.recipientName}</span></div>}
            {createdCard.message&&<div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:A.muted,marginBottom:6}}><span>Mensaje</span><span style={{color:A.text,fontStyle:'italic'}}>"{createdCard.message}"</span></div>}
            <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:A.muted,marginBottom:6}}><span>Válida hasta</span><span style={{color:A.text}}>{createdCard.expiryDate}</span></div>
            <div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:A.muted}}><span>Cobrado por</span><span style={{color:A.text,textTransform:'capitalize'}}>{createdCard.method}</span></div>
          </div>
          <div style={{background:`${A.teal}12`,border:`1px solid ${A.teal}33`,borderRadius:10,padding:'10px 14px',marginTop:12,fontSize:12,color:A.teal,display:'flex',alignItems:'center',gap:8}}>
            <Check size={14}/> Ingreso de {fmt(createdCard.amount)} registrado en Caja → Tarjetas Regalo
          </div>
          <div style={{display:'flex',gap:10,marginTop:14}}>
            <ABtn ch="Cerrar" onClick={()=>setCreatedCard(null)} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
            <ABtn ch={<><FileText size={13}/>Imprimir</>} onClick={()=>printGiftCard(createdCard)} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
            <ABtn ch="⬇ Descargar interactiva" onClick={()=>downloadGiftCard(createdCard)} sx={{flex:2,justifyContent:'center'}}/>
          </div>
        </div>
      </div>
    )}

    {activating&&(
      <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,0.75)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:200,backdropFilter:'blur(4px)'}}>
        <div style={{background:A.sf,border:`1px solid ${A.bd}`,borderRadius:16,padding:26,width:380,boxShadow:'0 20px 60px rgba(0,0,0,0.4)'}}>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:18,marginBottom:6}}>Activar tarjeta</div>
          {(()=>{const c=(D.giftCards||[]).find(x=>x.id===activating.id);return c&&(<div style={{background:A.sf2,borderRadius:10,padding:'10px 14px',marginBottom:16,borderLeft:`3px solid ${A.gold}`}}><div style={{fontFamily:'monospace',color:A.gold,fontWeight:700,letterSpacing:1}}>{c.code}</div><div style={{fontSize:12,color:A.muted,marginTop:3}}>{c.recipientName||c.buyerName} · <span style={{fontFamily:"'Playfair Display',serif",color:A.gold,fontWeight:700}}>{fmt(c.amount)}</span></div></div>);})()}
          <AFld label="Método de pago recibido" ch={
            <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
              {[['efectivo','💵 Efectivo'],['bizum','📱 Bizum'],['tarjeta','💳 Tarjeta'],['transferencia','🏦 Transfer.']].map(([v,l])=>(
                <button key={v} onClick={()=>setActivating(p=>({...p,method:v}))} style={{flex:1,minWidth:80,padding:'8px 6px',borderRadius:9,border:`1px solid ${activating.method===v?A.gold:A.bd}`,background:activating.method===v?`${A.gold}15`:'transparent',color:activating.method===v?A.gold:A.muted,cursor:'pointer',fontSize:11,fontWeight:600,fontFamily:'inherit'}}>{l}</button>
              ))}
            </div>
          }/>
          <AFld label="Notas (opcional)" ch={<input style={inp} value={activating.notes} onChange={e=>setActivating(p=>({...p,notes:e.target.value}))} placeholder="Ej. Pagado en tienda el día..."/>}/>
          <div style={{background:`${A.gold}10`,border:`1px solid ${A.gold}25`,borderRadius:10,padding:'10px 14px',marginBottom:16,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <span style={{fontSize:13,color:A.muted}}>Se registrará en caja como ingreso</span>
            <span style={{fontFamily:"'Playfair Display',serif",fontSize:18,color:A.gold,fontWeight:700}}>{fmt((D.giftCards||[]).find(x=>x.id===activating.id)?.amount||0)}</span>
          </div>
          <div style={{display:'flex',gap:10}}>
            <ABtn ch="Cancelar" onClick={()=>setActivating(null)} v="ghost" sx={{flex:1,justifyContent:'center'}}/>
            <ABtn ch={<><Check size={13}/>Activar y registrar</>} onClick={confirmActivate} sx={{flex:2,justifyContent:'center'}}/>
          </div>
        </div>
      </div>
    )}
    <AHead title="Tarjetas Regalo" action={<ABtn ch={<><Plus size={13}/>Crear tarjeta</>} onClick={()=>setShowCreate(!showCreate)}/>}/>
    <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:20}}>
      {[['Total emitidas',stats.total,A.gold],['Activas',stats.active,A.teal],['Pend. pago',stats.pending,A.terra],['Saldo activo',fmt(stats.balance),'#9B7FD4']].map(([l,v,c])=>(<ABox key={l} sx={{flex:1,minWidth:120}} ch={<><div style={{fontSize:10,color:A.muted,letterSpacing:1,textTransform:'uppercase',marginBottom:6}}>{l}</div><div style={{fontFamily:"'Playfair Display',serif",fontSize:22,fontWeight:700,color:c}}>{v}</div></>}/>))}
    </div>
    <ABox sx={{marginBottom:20,border:`1px solid ${A.gold}33`}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>💳 Canjear tarjeta</div>
      <div style={{display:'flex',gap:10,marginBottom:10,flexWrap:'wrap'}}>
        <input value={redeemCode} onChange={e=>{setRedeemCode(e.target.value.toUpperCase());setRedeemMsg('');setRedeemCard(null);}} placeholder="SC-XXXX-XXXX" onKeyDown={e=>e.key==='Enter'&&findCard()} style={{...inp,flex:1,fontFamily:'monospace',letterSpacing:2,fontSize:14,minWidth:160}}/>
        <ABtn ch={<><Search size={13}/>Buscar</>} onClick={findCard}/>
      </div>
      {redeemMsg&&<div style={{fontSize:13,marginBottom:10,padding:'8px 12px',borderRadius:8,background:redeemMsg.startsWith('✅')?`${A.teal}15`:`${A.terra}15`,color:redeemMsg.startsWith('✅')?A.teal:A.terra}}>{redeemMsg}</div>}
      {redeemCard&&<div style={{background:A.sf2,borderRadius:12,padding:16,marginBottom:12}}>
        <div style={{display:'flex',justifyContent:'space-between',marginBottom:10}}>
          <div><div style={{fontWeight:600,fontSize:14}}>{redeemCard.recipientName||redeemCard.buyerName}</div><div style={{fontSize:11,color:A.muted,marginTop:2}}>Código: <span style={{fontFamily:'monospace',color:A.gold}}>{redeemCard.code}</span> · Caduca: {redeemCard.expiryDate}</div></div>
          <div style={{textAlign:'right'}}><div style={{fontFamily:"'Playfair Display',serif",fontSize:20,color:A.gold,fontWeight:700}}>{redeemCard.giftType==='services'?`${svcLeft(redeemCard)} serv.`:fmt(redeemCard.balance)}</div><div style={{fontSize:11,color:A.muted}}>{redeemCard.giftType==='services'?'pendientes':'saldo disponible'}</div></div>
        </div>
        {redeemCard.giftType==='services'?(
          <div>
            <div style={{fontSize:11,color:A.muted,marginBottom:8,letterSpacing:1}}>SERVICIOS DE LA TARJETA</div>
            {(redeemCard.services||[]).map((sv,i)=>{const left=Math.max(0,(sv.qty||0)-(sv.used||0));return(
              <div key={i} style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,padding:'8px 0',borderTop:i?`1px solid ${A.bd}`:'none'}}>
                <div style={{fontSize:13,color:left>0?A.text:A.muted}}>{sv.name}<div style={{fontSize:11,color:A.muted}}>{left} de {sv.qty} pendientes</div></div>
                <ABtn sz="sm" ch={<><Check size={11}/>Canjear 1</>} onClick={()=>redeemService(i)} v={left>0?'primary':'ghost'}/>
              </div>);})}
          </div>
        ):(
        <div style={{display:'flex',gap:10,alignItems:'flex-end'}}>
          <div style={{flex:1}}><label style={{fontSize:11,color:A.muted,display:'block',marginBottom:4}}>IMPORTE A DESCONTAR (€)</label><input type="number" value={redeemAmt} onChange={e=>setRedeemAmt(e.target.value)} max={redeemCard.balance} placeholder="0.00" style={{...inp,fontSize:15}}/></div>
          <ABtn ch={<><Check size={13}/>Canjear</>} onClick={doRedeem} sx={{marginBottom:1}}/>
        </div>)}
      </div>}
    </>}/>
    {showCreate&&<ABox sx={{marginBottom:20,border:`1px solid ${A.teal}33`}} ch={<>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:15,marginBottom:14}}>➕ Nueva tarjeta (manual)</div>
      <div style={{display:'flex',gap:8,marginBottom:12}}>
        {[['amount','💶 Importe'],['services','✨ Servicios']].map(([k,l])=>(<button key={k} type="button" onClick={()=>setNewCard(p=>({...p,giftType:k}))} style={{flex:1,padding:'9px',borderRadius:9,border:`1px solid ${newCard.giftType===k?A.gold:A.bd}`,background:newCard.giftType===k?`${A.gold}15`:'transparent',color:newCard.giftType===k?A.gold:A.muted,cursor:'pointer',fontSize:12,fontWeight:600,fontFamily:'inherit'}}>{l}</button>))}
      </div>
      {newCard.giftType==='services'&&<div style={{marginBottom:12}}>
        <GiftServicePicker services={(D.services||[]).filter(sv=>sv.active!==false)} sel={newSel} setSel={setNewSel} theme={{gold:A.gold,bd:A.bd,text:A.text,muted:A.muted}}/>
        <div style={{fontSize:12,color:A.muted,marginTop:8}}>Valor total: <strong style={{color:A.gold}}>{fmt(svcTotal((D.services||[]).filter(sv=>(newSel[sv.id]||0)>0).map(sv=>({price:sv.price,qty:newSel[sv.id]}))))}</strong> (se registra en caja)</div>
      </div>}
      <label style={{display:'flex',alignItems:'center',gap:8,fontSize:12,color:A.text,marginBottom:12,cursor:'pointer'}}><input type="checkbox" checked={newCard.showAmount!==false} onChange={e=>setNewCard(p=>({...p,showAmount:e.target.checked}))} style={{accentColor:A.gold}}/>Mostrar el importe en la tarjeta</label>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
        {newCard.giftType!=='services'&&<AFld label="Importe €" ch={<input style={inp} type="number" value={newCard.amount} onChange={NF('amount')} min="5"/>}/>}
        <AFld label="Método pago" ch={<select style={inp} value={newCard.method} onChange={NF('method')}>{[['tienda','En tienda'],['bizum','Bizum'],['transferencia','Transferencia'],['efectivo','Efectivo']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>}/>
        <AFld label="Nombre destinataria" ch={<input style={inp} value={newCard.recipientName} onChange={NF('recipientName')} placeholder="Nombre"/>}/>
        <AFld label="Email destinataria" ch={<input style={inp} type="email" value={newCard.recipientEmail} onChange={NF('recipientEmail')} placeholder="email@..."/>}/>
        <AFld label="Tu nombre" ch={<input style={inp} value={newCard.buyerName} onChange={NF('buyerName')} placeholder="Vendedor/Admin"/>}/>
        <AFld label="Tu email" ch={<input style={inp} type="email" value={newCard.buyerEmail} onChange={NF('buyerEmail')} placeholder="email@..."/>}/>
      </div>
      <AFld label="Mensaje" ch={<input style={inp} value={newCard.message} onChange={NF('message')} placeholder="Mensaje opcional..."/>}/>
      <div style={{display:'flex',gap:8,marginTop:4}}><ABtn ch="Cancelar" onClick={()=>setShowCreate(false)} v="ghost"/><ABtn ch={<><Check size={13}/>Crear y activar</>} onClick={createManual}/></div>
    </>}/>}
    <div style={{display:'flex',gap:6,marginBottom:16,flexWrap:'wrap'}}>
      {[['all','Todas'],['active','Activas'],['pending','Pendiente pago'],['used','Agotadas'],['expired','Caducadas']].map(([k,l])=>(<ABtn key={k} ch={l} sz="sm" v={filter===k?'primary':'ghost'} onClick={()=>setFilter(k)}/>))}
    </div>
    {cards.length===0&&<ABox ch={<div style={{textAlign:'center',padding:'40px 0',color:A.muted,fontSize:13}}>No hay tarjetas en esta categoría</div>}/>}
    {cards.map(c=>{
      const st=GS[c.status]||A.muted,sl=GL[c.status]||c.status;
      const pct=c.amount>0?Math.min(100,(c.balance/c.amount)*100):0;
      return(<ABox key={c.id} sx={{marginBottom:10,borderLeft:`3px solid ${st}`}} ch={<>
        <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',gap:12,flexWrap:'wrap'}}>
          <div style={{flex:1,minWidth:180}}>
            <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:4,flexWrap:'wrap'}}>
              <span style={{fontFamily:'monospace',fontWeight:700,color:A.gold,fontSize:13,letterSpacing:1}}>{c.code}</span>
              <span style={{background:`${st}20`,color:st,borderRadius:20,padding:'2px 8px',fontSize:10,fontWeight:600}}>{sl}</span>
              {c.source==='web'&&<span style={{fontSize:10,color:'#9B7FD4',background:'rgba(155,127,212,0.1)',padding:'2px 7px',borderRadius:10}}>🌐 web</span>}
            </div>
            <div style={{fontSize:12,color:A.muted}}>{c.recipientName&&<span>Para: <strong style={{color:A.text}}>{c.recipientName}</strong> · </span>}De: {c.buyerName}{c.buyerEmail&&` (${c.buyerEmail})`}</div>
            {c.message&&<div style={{fontSize:11,color:A.muted,fontStyle:'italic',marginTop:3}}>"{c.message}"</div>}
            {c.giftType==='services'&&<div style={{fontSize:11,color:A.text,marginTop:4}}>{(c.services||[]).map((sv,i)=><div key={i}>✨ {Math.max(0,(sv.qty||0)-(sv.used||0))}/{sv.qty} · {sv.name}</div>)}</div>}
            {c.showAmount===false&&<div style={{fontSize:10,color:A.muted,marginTop:3}}>🙈 Importe oculto en la tarjeta</div>}
            <div style={{fontSize:11,color:A.muted,marginTop:4}}>📅 {c.purchaseDate} → {c.expiryDate} · {c.method}</div>
            {(c.usages||[]).map((u,i)=><div key={i} style={{fontSize:11,color:A.muted}}>· Canjeo {u.date}: -{fmt(u.amount)}</div>)}
          </div>
          <div style={{textAlign:'right',flexShrink:0}}>
            <div style={{fontFamily:"'Playfair Display',serif",fontSize:22,fontWeight:700,color:st}}>{fmt(c.balance)}</div>
            <div style={{fontSize:11,color:A.muted,marginBottom:6}}>de {fmt(c.amount)}</div>
            <div style={{width:80,height:5,background:A.sf2,borderRadius:3,overflow:'hidden',marginLeft:'auto',marginBottom:8}}><div style={{height:'100%',width:`${pct}%`,background:st,borderRadius:3}}/></div>
            <div style={{display:'flex',gap:5,justifyContent:'flex-end',flexWrap:'wrap'}}>
              <ABtn sz="sm" v="ghost" ch="⬇" onClick={()=>downloadGiftCard(c)}/>
              {c.status==='pending'&&<ABtn sz="sm" ch={<><Check size={11}/>Activar</>} onClick={()=>activate(c.id)}/>}
              {c.status==='active'&&<ABtn sz="sm" v="ghost" ch="Caducar" onClick={()=>expire(c.id)}/>}
              <ABtn sz="sm" v="danger" ch={<Trash2 size={11}/>} onClick={()=>del(c.id)}/>
            </div>
          </div>
        </div>
      </>}/>);
    })}
  </div>);
}

// ROOT — Panel de gestión ShinyCandle

// ═══════════════════════════════════════════════════════════════════════════════
// RESPONSIVE HOOK
// ═══════════════════════════════════════════════════════════════════════════════
function useWindowSize(){
  const [w,setW]=useState(typeof window!=='undefined'?window.innerWidth:1200);
  useEffect(()=>{
    const h=()=>setW(window.innerWidth);
    window.addEventListener('resize',h);
    return()=>window.removeEventListener('resize',h);
  },[]);
  return w;
}

// ── Decoración navideña (auto: 1 dic – 7 ene; ajustable en Ajustes) ──
function xmasActive(settings){
  const m=settings?.xmasMode||'auto';
  if(m==='on')return true;
  if(m==='off')return false;
  const d=new Date(),mo=d.getMonth(),day=d.getDate();
  return mo===11||(mo===0&&day<=7);
}
function XmasSnow({isMobile}){
  const reduce=typeof window!=='undefined'&&window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const flakes=React.useMemo(()=>Array.from({length:isMobile?16:34},(_,i)=>({
    left:Math.random()*100,size:3+Math.random()*5,dur:9+Math.random()*12,delay:-Math.random()*20,drift:(Math.random()*60-30),op:0.35+Math.random()*0.45
  })),[isMobile]);
  if(reduce)return null;
  return(<div aria-hidden="true" style={{position:'fixed',inset:0,pointerEvents:'none',zIndex:40,overflow:'hidden'}}>
    <style>{`@keyframes scFall{0%{transform:translate3d(0,-5vh,0)}100%{transform:translate3d(var(--dx),105vh,0)}}`}</style>
    {flakes.map((f,i)=><span key={i} style={{position:'absolute',top:0,left:f.left+'%',width:f.size,height:f.size,borderRadius:'50%',background:'#fff',opacity:f.op,boxShadow:'0 0 6px rgba(255,255,255,0.8)','--dx':f.drift+'px',animation:`scFall ${f.dur}s linear ${f.delay}s infinite`}}/>)}
  </div>);
}
function XmasLights(){
  const cols=['#C0392B','#C9A96E','#2E7D4F','#F4E3B1'];
  return(<div aria-hidden="true" style={{height:16,display:'flex',justifyContent:'space-around',alignItems:'flex-start',overflow:'hidden',background:'linear-gradient(#3b1b12,#3b1b12) top/100% 2px no-repeat'}}>
    <style>{`@keyframes scTwinkle{0%,100%{opacity:1;filter:brightness(1.25)}50%{opacity:.35;filter:brightness(.8)}}`}</style>
    {Array.from({length:40}).map((_,i)=><span key={i} style={{display:'block',width:7,height:10,marginTop:2,borderRadius:'50% 50% 55% 55%',background:cols[i%4],boxShadow:`0 3px 8px ${cols[i%4]}`,animation:`scTwinkle ${1.6+(i%5)*0.35}s ease-in-out ${(i%7)*0.2}s infinite`}}/>)}
  </div>);
}
function WebApp({D, commit, reload, onAdminClick}) {
  const screenW = useWindowSize();
  const isMobile = screenW < 768;
  const [menuOpen, setMenuOpen] = useState(false);
  const [nav,setNav] = useState('inicio');
  const [booking,setBooking] = useState(null); 
  const [cart,setCart] = useState([]);
  const [showCart,setShowCart] = useState(false);
  const [checkout,setCheckout] = useState(false);
  const [added,setAdded] = useState(null);
  const [catFilter,setCatFilter] = useState('Todos');
  const [giftCardOpen,setGiftCardOpen] = useState(false);
  const xmasOn=xmasActive(D?.settings);

  const svcActive = (D.services||[]).filter(s=>s.active!==false&&s.webVisible!==false);
  const prodActive = (D.products||[]).filter(p=>p.active!==false);
  const cats = ['Todos',...new Set(prodActive.map(p=>p.category))];
  const visProd = prodActive.filter(p=>catFilter==='Todos'||p.category===catFilter);
  const [googleReviews,setGoogleReviews]=useState([]);
  const reviews = [...(D.reviews||[]),...googleReviews];

  // Cargar reseñas de Google Business si están configuradas
 useEffect(()=>{
  const {googlePlaceId,googleApiKey}=D.settings||{};
  if(!googlePlaceId||!googleApiKey)return;
  fetch('https://xodotpzocxxuiapiujpc.supabase.co/functions/v1/google-reviews',{
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhvZG90cHpvY3h4dWlhcGl1anBjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc5Njc0NTksImV4cCI6MjA5MzU0MzQ1OX0.-7Vg6PRthrOdM9GFA5GJYPFgNfrKx1AQLxrO7RqTklM'},
    body:JSON.stringify({placeId:googlePlaceId,apiKey:googleApiKey})
  })
  .then(r=>r.json())
  .then(d=>{
    if(!d.result?.reviews)return;
    setGoogleReviews(d.result.reviews.filter(r=>r.rating>=4).map((r,i)=>({
      id:`g${i}`,name:r.author_name,rating:r.rating,
      text:r.text,service:'',
      date:new Date(r.time*1000).toISOString().split('T')[0],
      avatar:r.profile_photo_url,source:'google'
    })));
  })
  .catch(()=>{});
},[D.settings?.googlePlaceId,D.settings?.googleApiKey]);
  useEffect(()=>{
  if(!D)return;
  const p=new URLSearchParams(window.location.search);
  const sp=p.get('servicio');
  if(!sp||booking)return;
  if(sp==='asesoria-capilar'){
    const found=(D.services||[]).find(s=>s.name.toLowerCase().replace(/\s/g,'').includes('asesoriacapilar')||s.name.toLowerCase().includes('asesor'));
    const asesoria=found||{id:99901,name:'Asesoría Capilar Personalizada',duration:45,price:20,category:'Cabello',description:'Diagnóstico capilar personalizado con prescripción.',active:true,webVisible:true,allowedResources:[],variants:[]};
    setBooking({preselected:[asesoria],startStep:2});
    window.history.replaceState({},'',window.location.pathname);
  }
},[D]);
  // Enlace directo: https://…/?tarjeta-regalo (o #tarjeta-regalo) abre la compra de tarjeta regalo
  useEffect(()=>{
    if(!D)return;
    const q=new URLSearchParams(window.location.search);
    const h=(window.location.hash||'').toLowerCase();
    if(q.has('tarjeta-regalo')||q.has('regalo')||h==='#tarjeta-regalo'||h==='#regalo'){
      setGiftCardOpen(true);
      window.history.replaceState({},'',window.location.pathname);
    }
  },[D]);
    const goTo = (page) => { setNav(page); setMenuOpen(false); };

  const addCart = p => { setCart(c=>{const e=c.find(i=>i.id===p.id);return e?c.map(i=>i.id===p.id?{...i,qty:i.qty+1}:i):[...c,{...p,qty:1}];}); setAdded(p.id); setTimeout(()=>setAdded(null),1400); };
  const updCart = (id,d) => setCart(c=>c.map(i=>i.id===id?{...i,qty:Math.max(0,i.qty+d)}:i).filter(i=>i.qty>0));
  const cartTotal = cart.reduce((s,i)=>s+i.price*i.qty,0);
  const cartN = cart.reduce((s,i)=>s+i.qty,0);

  return (
    <div style={{minHeight:'100vh',background:WEB.bg,fontFamily:"'Nunito',sans-serif",color:WEB.text}}>
      {xmasOn&&<XmasSnow isMobile={isMobile}/>}
      {xmasOn&&<div style={{background:'linear-gradient(90deg,#5E1620,#7A1F2B 50%,#5E1620)',color:'#FDF6EC',textAlign:'center',padding:isMobile?'9px 12px':'10px 16px',fontSize:isMobile?12:13.5,letterSpacing:.3}}>
        <span style={{marginRight:6}}>🎄</span>Felices Fiestas desde ShinyCandle · <button onClick={()=>setGiftCardOpen(true)} style={{background:'none',border:'none',borderBottom:`1px solid ${WEB.gold}`,color:'#F4E3B1',fontWeight:700,cursor:'pointer',fontFamily:'inherit',fontSize:'inherit',padding:0}}>Regala bienestar: tarjeta regalo →</button>
      </div>}
      {/* NAV */}
      <nav style={{position:'sticky',top:0,zIndex:50,background:'rgba(253,250,246,0.97)',backdropFilter:'blur(14px)',borderBottom:`1px solid ${WEB.bd}`}}>
        {xmasOn&&<XmasLights/>}
        <div style={{maxWidth:1100,margin:'0 auto',display:'flex',alignItems:'center',justifyContent:'space-between',height:isMobile?56:62,padding:isMobile?'0 16px':'0 24px'}}>
          <div onClick={()=>goTo('inicio')} style={{cursor:'pointer',letterSpacing:'0.25em',fontFamily:"'Cormorant Garamond',serif",fontWeight:300,fontSize:isMobile?17:20,background:'linear-gradient(90deg,#C9A96E,#F0D9A0,#C9A96E)',WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',backgroundClip:'text',flexShrink:0}}>SHINY<span style={{fontWeight:600}}>C</span>ANDLE</div>
          {!isMobile&&<div style={{display:'flex',gap:4}}>
            {[['inicio','Inicio'],['servicios','Servicios'],['productos','Tienda'],['resenas','Reseñas'],['tarjetas','Tarjetas 🎁']].map(([k,l])=>(
              <button key={k} onClick={()=>goTo(k)} style={{padding:'8px 14px',border:'none',background:nav===k?WEB.light:'transparent',color:nav===k?WEB.gold:WEB.muted,borderRadius:20,cursor:'pointer',fontSize:13,fontWeight:500,fontFamily:'inherit',transition:'all .2s'}}>{l}</button>
            ))}
          </div>}
          {!isMobile&&<div style={{display:'flex',gap:8,alignItems:'center'}}>
            <button onClick={()=>setShowCart(true)} style={{position:'relative',background:cartN>0?`${WEB.gold}15`:WEB.light,border:`1px solid ${cartN>0?WEB.gold:WEB.bd}`,borderRadius:12,padding:'9px 14px',cursor:'pointer',display:'flex',alignItems:'center',gap:6,color:cartN>0?WEB.gold:WEB.muted,fontWeight:600,fontSize:13,fontFamily:'inherit'}}>
              <ShoppingBag size={15}/>{cartN>0?`${cartN} · ${fmt(cartTotal)}`:'Carrito'}
              {cartN>0&&<span style={{position:'absolute',top:-6,right:-6,background:WEB.gold,color:'#fff',borderRadius:'50%',width:18,height:18,display:'flex',alignItems:'center',justifyContent:'center',fontSize:10,fontWeight:700}}>{cartN}</span>}
            </button>
            <button onClick={onAdminClick} title="Panel de gestión" style={{background:WEB.light,border:`1px solid ${WEB.bd}`,borderRadius:10,padding:'9px 10px',cursor:'pointer',color:WEB.muted,display:'flex',alignItems:'center'}}><Lock size={14}/></button>
          </div>}
          {isMobile&&<div style={{display:'flex',gap:8,alignItems:'center'}}>
            <button onClick={()=>setShowCart(true)} style={{position:'relative',background:cartN>0?`${WEB.gold}15`:WEB.light,border:`1px solid ${cartN>0?WEB.gold:WEB.bd}`,borderRadius:10,padding:'9px 11px',cursor:'pointer',display:'flex',alignItems:'center',color:cartN>0?WEB.gold:WEB.muted}}>
              <ShoppingBag size={17}/>
              {cartN>0&&<span style={{position:'absolute',top:-5,right:-5,background:WEB.gold,color:'#fff',borderRadius:'50%',width:17,height:17,display:'flex',alignItems:'center',justifyContent:'center',fontSize:9,fontWeight:700}}>{cartN}</span>}
            </button>
            <button onClick={()=>setMenuOpen(o=>!o)} style={{background:menuOpen?`${WEB.gold}15`:WEB.light,border:`1px solid ${menuOpen?WEB.gold:WEB.bd}`,borderRadius:10,padding:'9px 11px',cursor:'pointer',display:'flex',flexDirection:'column',gap:4,alignItems:'center',justifyContent:'center',width:40,height:40}}>
              <span style={{display:'block',width:16,height:2,background:menuOpen?WEB.gold:WEB.muted,borderRadius:2,transform:menuOpen?'translateY(6px) rotate(45deg)':'none',transition:'all .25s'}}/>
              <span style={{display:'block',width:16,height:2,background:menuOpen?'transparent':WEB.muted,borderRadius:2,opacity:menuOpen?0:1,transition:'all .25s'}}/>
              <span style={{display:'block',width:16,height:2,background:menuOpen?WEB.gold:WEB.muted,borderRadius:2,transform:menuOpen?'translateY(-6px) rotate(-45deg)':'none',transition:'all .25s'}}/>
            </button>
          </div>}
        </div>
        {isMobile&&menuOpen&&(
          <div style={{borderTop:`1px solid ${WEB.bd}`,background:'rgba(253,250,246,0.99)',boxShadow:'0 8px 24px rgba(0,0,0,0.08)'}}>
            {[['inicio','Inicio','🏠'],['servicios','Servicios','✨'],['productos','Tienda','🛍'],['resenas','Reseñas','⭐'],['tarjetas','Tarjetas Regalo','🎁']].map(([k,l,ic])=>(
              <button key={k} onClick={()=>goTo(k)} style={{display:'flex',alignItems:'center',gap:12,width:'100%',padding:'15px 20px',border:'none',background:nav===k?`${WEB.gold}10`:'transparent',color:nav===k?WEB.gold:'#3A2E28',textAlign:'left',fontSize:15,fontWeight:nav===k?600:400,cursor:'pointer',fontFamily:'inherit',borderLeft:nav===k?`3px solid ${WEB.gold}`:'3px solid transparent'}}>
                <span style={{fontSize:18}}>{ic}</span>{l}
              </button>
            ))}
            <div style={{padding:'12px 16px 16px',borderTop:`1px solid ${WEB.bd}`,marginTop:4}}>
              <button onClick={()=>{onAdminClick();setMenuOpen(false);}} style={{width:'100%',padding:'12px',background:WEB.light,border:`1px solid ${WEB.bd}`,borderRadius:12,color:WEB.muted,fontSize:13,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',gap:8}}><Lock size={14}/>Panel de gestión</button>
            </div>
          </div>
        )}
      </nav>

      {/* INICIO */}
      {nav==='inicio'&&<div>
        <div style={{background:'linear-gradient(135deg,#1A0E08,#2C1A10 50%,#1A1410)',minHeight:isMobile?'72vh':'82vh',display:'flex',alignItems:'center',justifyContent:'center',padding:isMobile?'48px 20px':'60px 24px',position:'relative',overflow:'hidden'}}>
          <div style={{position:'absolute',inset:0,backgroundImage:'radial-gradient(circle at 30% 50%,rgba(184,146,74,0.09),transparent 60%)',pointerEvents:'none'}}/>
          <div style={{textAlign:'center',maxWidth:680,position:'relative'}}>
            {xmasOn&&<div style={{fontFamily:"'Playfair Display',serif",fontStyle:'italic',fontSize:isMobile?15:19,color:'#F4E3B1',marginBottom:isMobile?10:14}}>✦ 🎄 Feliz Navidad y próspero {(()=>{const d=new Date();return d.getMonth()===11?d.getFullYear()+1:d.getFullYear();})()} 🎄 ✦</div>}
            <div style={{fontSize:11,letterSpacing:isMobile?2:4,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:isMobile?14:20}}>Moroccan Hair Spa & Hammam · Barcelona</div>
            <h1 style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?32:54,fontWeight:700,color:'#FDF6EC',lineHeight:1.15,marginBottom:isMobile?16:24}}>El arte del<br/><em style={{color:WEB.gold}}>bienestar marroquí</em></h1>
            <p style={{fontSize:isMobile?14:17,color:'rgba(253,246,236,0.68)',lineHeight:1.8,marginBottom:isMobile?28:38,fontWeight:300}}>Rituales auténticos con ingredientes de Marruecos.<br/>Hammam, tratamientos capilares y masajes en Barcelona.</p>
            <div style={{display:'flex',gap:14,justifyContent:'center',flexWrap:'wrap'}}>
              <button onClick={()=>setNav('servicios')} style={{background:WEB.gold,color:'#fff',border:'none',borderRadius:14,padding:'14px 34px',fontSize:16,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Reservar ahora</button>
              {xmasOn&&<button onClick={()=>setGiftCardOpen(true)} style={{background:'#7A1F2B',color:'#FDF6EC',border:'2px solid rgba(244,227,177,0.55)',borderRadius:14,padding:'13px 28px',fontSize:15,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>🎁 Regalar bienestar</button>}
              <button onClick={()=>setNav('productos')} style={{background:'transparent',color:'rgba(253,246,236,0.8)',border:'2px solid rgba(253,246,236,0.28)',borderRadius:14,padding:'13px 28px',fontSize:15,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Tienda online</button>
            </div>
          </div>
        </div>
        <div style={{background:WEB.gold,padding:isMobile?'12px 16px':'16px 24px'}}>
          <div style={{maxWidth:1100,margin:'0 auto',display:'flex',justifyContent:'center',gap:isMobile?8:48,flexWrap:'wrap'}}>
            {[['📍','C/ Sant Antoni Maria Claret 79, Barcelona'],['📞','+34 605 010 487'],['🕐','Lun–Sáb · 10:00–21:00 · Dom con cita previa'],['🌿','Ingredientes Naturales de origen Marroqui']].map(([ic,t])=><div key={t} style={{display:'flex',alignItems:'center',gap:6,color:'#fff',fontSize:isMobile?11:13,fontWeight:500}}><span>{ic}</span><span>{t}</span></div>)}
          </div>
        </div>
        <div style={{maxWidth:1100,margin:'0 auto',padding:isMobile?'40px 16px':'64px 24px'}}>
          <div style={{textAlign:'center',marginBottom:44}}><div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Nuestros rituales</div><h2 style={{fontFamily:"'Playfair Display',serif",fontSize:38,fontWeight:700,color:WEB.dark}}>Tratamientos exclusivos</h2></div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(300px,1fr))',gap:22}}>
            {svcActive.slice(0,3).map(s=><ServiceCard key={s.id} s={s} onBook={()=>setBooking({})}/>)}
          </div>
          <div style={{textAlign:'center',marginTop:32}}><button onClick={()=>setNav('servicios')} style={{background:'transparent',color:WEB.gold,border:`2px solid ${WEB.gold}`,borderRadius:12,padding:'11px 26px',fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Ver todos los servicios →</button></div>
        </div>
        <div style={{background:WEB.sand,padding:isMobile?'40px 16px':'60px 24px'}}>
          <div style={{maxWidth:1100,margin:'0 auto'}}>
            <div style={{textAlign:'center',marginBottom:36}}><div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Opiniones</div><h2 style={{fontFamily:"'Playfair Display',serif",fontSize:34,fontWeight:700,color:WEB.dark}}>Clientas satisfechas ✦</h2></div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(240px,1fr))',gap:16}}>
              {reviews.slice(0,4).map(r=><ReviewCard key={r.id} r={r}/>)}
            </div>
          </div>
        </div>
      </div>}

      {/* SERVICIOS */}
      {nav==='servicios'&&<div style={{maxWidth:1100,margin:'0 auto',padding:isMobile?'36px 16px':'52px 24px'}}>
        <div style={{textAlign:'center',marginBottom:44}}><div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Tratamientos</div><h1 style={{fontFamily:"'Playfair Display',serif",fontSize:42,fontWeight:700,color:WEB.dark}}>Rituales de bienestar</h1></div>
        {[...new Set(svcActive.map(s=>s.category))].map(cat=>(
          <div key={cat} style={{marginBottom:44}}>
            <div style={{fontSize:10,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:18,display:'flex',alignItems:'center',gap:10}}><div style={{height:1,width:28,background:WEB.gold}}/>{cat}<div style={{height:1,flex:1,background:`${WEB.gold}30`}}/></div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(300px,1fr))',gap:20}}>
              {svcActive.filter(s=>s.category===cat).map(s=><ServiceCard key={s.id} s={s} onBook={()=>setBooking({})}/>)}
            </div>
          </div>
        ))}
      </div>}

      {/* TIENDA */}
      {nav==='productos'&&<div style={{maxWidth:1100,margin:'0 auto',padding:isMobile?'36px 16px':'52px 24px'}}>
        <div style={{textAlign:'center',marginBottom:40}}><div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Tienda online</div><h1 style={{fontFamily:"'Playfair Display',serif",fontSize:42,fontWeight:700,color:WEB.dark}}>Productos marroquíes</h1><p style={{fontSize:15,color:WEB.muted,marginTop:10}}>Los mismos ingredientes de nuestros tratamientos, para casa.</p></div>
        <div style={{display:'flex',gap:8,justifyContent:'center',flexWrap:'wrap',marginBottom:34}}>
          {cats.map(c=><button key={c} onClick={()=>setCatFilter(c)} style={{padding:'8px 20px',border:`2px solid ${catFilter===c?WEB.gold:WEB.bd}`,borderRadius:20,background:catFilter===c?`${WEB.gold}12`:WEB.sf,color:catFilter===c?WEB.gold:WEB.muted,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{c}</button>)}
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(210px,1fr))',gap:20}}>
          {visProd.map(p=>(
            <div key={p.id} style={{background:WEB.sf,border:`2px solid ${added===p.id?WEB.gold:WEB.bd}`,borderRadius:18,padding:22,transition:'all .25s'}}>
              {p.image?<div style={{height:110,borderRadius:12,overflow:'hidden',marginBottom:14,background:WEB.light}}><img src={p.image} alt={p.name} style={{width:'100%',height:'100%',objectFit:'cover'}}/></div>:<div style={{fontSize:36,textAlign:'center',marginBottom:14,background:WEB.light,borderRadius:12,padding:'14px 0'}}>{EMOJIS[p.category]||'🌿'}</div>}
              <div style={{fontSize:10,letterSpacing:2,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:5}}>{p.category}</div>
              <h3 style={{fontSize:15,fontWeight:700,color:WEB.dark,marginBottom:5}}>{p.name}</h3>
              <p style={{fontSize:12,color:WEB.muted,lineHeight:1.6,marginBottom:16}}>{p.description}</p>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                <span style={{fontFamily:"'Playfair Display',serif",fontSize:19,fontWeight:700,color:WEB.gold}}>{fmt(p.price)}</span>
                <button onClick={()=>addCart(p)} style={{background:added===p.id?WEB.teal:WEB.gold,color:'#fff',border:'none',borderRadius:10,padding:'8px 14px',fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:5,transition:'background .3s'}}>{added===p.id?<><Check size={12}/>Añadido</>:<><Plus size={12}/>Añadir</>}</button>
              </div>
            </div>
          ))}
        </div>
      </div>}


      {/* TARJETAS REGALO */}
      {nav==='tarjetas'&&<div style={{maxWidth:900,margin:'0 auto',padding:isMobile?'36px 16px':'52px 24px'}}>
        <div style={{textAlign:'center',marginBottom:isMobile?28:44}}>
          <div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Regala bienestar</div>
          <h1 style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?28:42,fontWeight:700,color:WEB.dark}}>Tarjetas Regalo ✦</h1>
          <p style={{fontSize:isMobile?13:15,color:WEB.muted,marginTop:12,lineHeight:1.8,maxWidth:560,margin:'12px auto 0'}}>El regalo perfecto para quien merece un momento de lujo marroquí.<br/>Válida 1 año para cualquier servicio o producto.</p>
        </div>
        <div style={{display:'grid',gridTemplateColumns:isMobile?'repeat(3,1fr)':'repeat(6,1fr)',gap:10,marginBottom:32}}>
          {[25,50,75,100,150,200].map(a=>(<div key={a} style={{background:WEB.sf,border:`1px solid ${WEB.bd}`,borderRadius:14,padding:isMobile?'14px 8px':'20px 12px',textAlign:'center',cursor:'pointer'}} onClick={()=>setGiftCardOpen(true)}><div style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?20:26,fontWeight:700,color:WEB.gold}}>{a}€</div><div style={{fontSize:10,color:WEB.muted,marginTop:4}}>regalo</div></div>))}
        </div>
        <div style={{textAlign:'center',marginBottom:40}}>
          <div style={{fontSize:13,color:WEB.muted,marginBottom:20,lineHeight:1.8}}>También puedes elegir cualquier importe personalizado.<br/>La tarjeta se envía por email y es válida durante 1 año.</div>
          <button onClick={()=>setGiftCardOpen(true)} style={{background:WEB.gold,color:'#fff',border:'none',borderRadius:16,padding:isMobile?'14px 28px':'16px 40px',fontSize:isMobile?14:16,fontWeight:700,cursor:'pointer',fontFamily:'inherit',boxShadow:'0 8px 32px rgba(201,169,110,0.3)'}}>✦ Comprar tarjeta regalo</button>
        </div>
        <div style={{background:WEB.sand,borderRadius:20,padding:isMobile?18:28}}>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:isMobile?16:20,color:WEB.dark,marginBottom:18,textAlign:'center'}}>¿Cómo funciona?</div>
          <div style={{display:'grid',gridTemplateColumns:isMobile?'repeat(2,1fr)':'repeat(4,1fr)',gap:12}}>
            {[['🎁','Elige el importe','Desde 10€ hasta el que quieras'],['✉','La recibís por email','Con código único y diseño exclusivo'],['💳','Se canjea fácil','En servicios, productos o reservas'],['🕐','Válida 1 año','Desde la fecha de compra']].map(([ic,t,d])=>(<div key={t} style={{background:WEB.sf,borderRadius:14,padding:isMobile?'14px 12px':18,textAlign:'center'}}><div style={{fontSize:isMobile?24:30,marginBottom:8}}>{ic}</div><div style={{fontWeight:600,color:WEB.dark,fontSize:isMobile?12:13,marginBottom:4}}>{t}</div><div style={{fontSize:11,color:WEB.muted,lineHeight:1.5}}>{d}</div></div>))}
          </div>
        </div>
      </div>}

      {/* RESEÑAS */}
      {nav==='resenas'&&<div style={{maxWidth:900,margin:'0 auto',padding:isMobile?'36px 16px':'52px 24px'}}>
        <div style={{textAlign:'center',marginBottom:44}}><div style={{fontSize:11,letterSpacing:3,color:WEB.gold,textTransform:'uppercase',fontWeight:600,marginBottom:10}}>Opiniones</div><h1 style={{fontFamily:"'Playfair Display',serif",fontSize:42,fontWeight:700,color:WEB.dark}}>Lo que dicen nuestras clientas</h1><div style={{display:'flex',justifyContent:'center',gap:3,marginTop:14}}>{[1,2,3,4,5].map(n=><Star key={n} size={22} fill={WEB.gold} style={{color:WEB.gold}}/>)}</div><p style={{fontSize:14,color:WEB.muted,marginTop:8}}>5.0 · {reviews.length} reseñas</p></div>
        <div style={{display:'flex',flexDirection:'column',gap:14}}>
          {reviews.map(r=><ReviewCard key={r.id} r={r} full/>)}
        </div>
      </div>}

      {/* CARRITO */}
      {showCart&&<CartDrawer isMobile={isMobile} cart={cart} cartTotal={cartTotal} updCart={updCart} onClose={()=>setShowCart(false)} onCheckout={()=>{setShowCart(false);setCheckout(true);}} onNav={()=>{setShowCart(false);setNav('productos');}}/>}

      {/* MODALES */}
      {booking&&<BookingModal D={D} commit={commit} reload={reload} onClose={()=>setBooking(null)} initialSelSvcs={booking.preselected||[]} initialStep={booking.startStep||1}/>}
      {giftCardOpen&&<GiftCardPurchaseModal D={D} commit={commit} isMobile={isMobile} onClose={()=>setGiftCardOpen(false)}/>}
      {checkout&&<CheckoutModal cart={cart} D={D} commit={commit} onClose={()=>setCheckout(false)} onDone={()=>setCart([])}/>}

      <footer style={{background:WEB.dark,color:'#0D0A08',padding:isMobile?'36px 16px 24px':'44px 24px 28px',marginTop:isMobile?40:60}}>
        <div style={{maxWidth:1100,margin:'0 auto',textAlign:'center'}}>
         <div onClick={()=>setNav('inicio')} style={{cursor:'pointer',letterSpacing:'0.25em',fontFamily:"'Cormorant Garamond',serif",fontWeight:300,fontSize:20,background:'linear-gradient(90deg,#C9A96E,#F0D9A0,#C9A96E)',WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',backgroundClip:'text'}}>SHINY<span style={{fontWeight:600}}>C</span>ANDLE</div>
          <div style={{fontSize:13,marginBottom:16}}>Moroccan Hair Spa & Hammam · Barcelona</div>
          <div style={{display:'flex',justifyContent:'center',gap:isMobile?10:32,flexWrap:'wrap',fontSize:isMobile?11:12,marginBottom:20}}>
            {[['📍','C/ Sant Antoni Maria Claret 79, Barcelona'],['📞','+34 605 010 487'],['🕐','Lun–Sáb 10:00–21:00 · Dom con cita previa'],['✉','shinycandle.clients@gmail.com']].map(([i,t])=><span key={t}>{i} {t}</span>)}
          </div>
          <div style={{fontSize:11,color:'rgba(253,246,236,0.25)'}}>© 2026 ShinyCandle ✦ Barcelona</div>
        </div>
      </footer>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// SUBCOMPONENTES WEB
// ═══════════════════════════════════════════════════════════════════════════════
function ServiceCard({s,onBook}){
  return(
    <div style={{background:WEB.sf,border:`1px solid ${WEB.bd}`,borderRadius:18,padding:24,transition:'transform .2s,box-shadow .2s'}} onMouseOver={e=>{e.currentTarget.style.transform='translateY(-3px)';e.currentTarget.style.boxShadow='0 10px 32px rgba(0,0,0,0.07)';}} onMouseOut={e=>{e.currentTarget.style.transform='';e.currentTarget.style.boxShadow='';}}>
      <div style={{height:4,background:CAT_COLORS[s.category]||WEB.light,borderRadius:2,marginBottom:16}}/>
      <div style={{fontSize:10,color:WEB.gold,letterSpacing:2,textTransform:'uppercase',fontWeight:600,marginBottom:7}}>{s.category}</div>
      <h3 style={{fontFamily:"'Playfair Display',serif",fontSize:19,fontWeight:700,marginBottom:8,color:WEB.dark}}>{s.name}</h3>
      <p style={{fontSize:13,color:WEB.muted,lineHeight:1.7,marginBottom:18}}>{s.description}</p>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:10}}>
        <div>{(s.variants||[]).length>0?<div><span style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,color:WEB.gold}}>desde {fmt(Math.min(...s.variants.map(v=>v.price)))}</span><span style={{fontSize:12,color:WEB.muted,marginLeft:6}}>{s.duration}min</span></div>:<div><span style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,color:WEB.gold}}>{fmt(s.price)}</span><span style={{fontSize:12,color:WEB.muted,marginLeft:6}}>{s.duration}min</span></div>}</div>
        <button onClick={onBook} style={{background:WEB.gold,color:'#fff',border:'none',borderRadius:11,padding:'10px 20px',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Reservar</button>
      </div>
    </div>
  );
}
function ReviewCard({r,full}){
  return(
    <div style={{background:WEB.sf,borderRadius:16,padding:20,boxShadow:'0 2px 12px rgba(0,0,0,0.04)',border:`1px solid ${WEB.bd}`}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:10}}>
        <div style={{display:'flex',gap:9,alignItems:'center'}}>
          {r.avatar?<img src={r.avatar} alt={r.name} style={{width:36,height:36,borderRadius:'50%',objectFit:'cover',flexShrink:0}}/>:<div style={{width:36,height:36,borderRadius:'50%',background:WEB.light,display:'flex',alignItems:'center',justifyContent:'center',color:WEB.gold,fontWeight:700,fontSize:15,flexShrink:0}}>{r.name[0]}</div>}
          <div>
            <div style={{fontWeight:700,color:WEB.dark,display:'flex',alignItems:'center',gap:6}}>{r.name}{r.source==='google'&&<span style={{fontSize:9,background:'#4285F415',color:'#4285F4',padding:'2px 6px',borderRadius:10,fontWeight:600,border:'1px solid #4285F430'}}>Google</span>}</div>
            {r.service&&<div style={{fontSize:11,color:WEB.gold,marginTop:1}}>{r.service}</div>}
          </div>
        </div>
        <div style={{textAlign:'right'}}><div style={{display:'flex',gap:2,justifyContent:'flex-end'}}>{[1,2,3,4,5].map(n=><Star key={n} size={12} fill={n<=r.rating?WEB.gold:'none'} style={{color:WEB.gold}}/>)}</div>{full&&<div style={{fontSize:11,color:WEB.muted,marginTop:3}}>{r.date}</div>}</div>
      </div>
      {r.text&&<p style={{fontSize:13,color:WEB.muted,lineHeight:1.7,fontStyle:'italic'}}>"{r.text}"</p>}
    </div>
  );
}
function CartDrawer({cart,cartTotal,updCart,onClose,onCheckout,onNav,isMobile}){
  return(
    <div style={{position:'fixed',inset:0,zIndex:80}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{position:'absolute',inset:0,background:'rgba(26,20,16,0.5)'}} onClick={onClose}/>
      <div style={{position:'absolute',right:0,top:0,bottom:0,width:isMobile?'100vw':'360px',maxWidth:'100vw',background:WEB.sf,boxShadow:'-20px 0 60px rgba(0,0,0,0.15)',display:'flex',flexDirection:'column'}}>
        <div style={{padding:'20px 22px',borderBottom:`1px solid ${WEB.bd}`,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
          <div style={{fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700,color:WEB.dark}}>Tu carrito</div>
          <button onClick={onClose} style={{background:WEB.light,border:'none',borderRadius:9,padding:7,cursor:'pointer',color:WEB.muted}}><X size={15}/></button>
        </div>
        <div style={{flex:1,overflowY:'auto',padding:'16px 22px'}}>
          {cart.length===0?(
            <div style={{textAlign:'center',padding:'60px 0',color:WEB.muted}}>
              <ShoppingBag size={40} style={{opacity:.3,marginBottom:12}}/>
              <div style={{fontSize:14}}>Tu carrito está vacío</div>
              <button onClick={onNav} style={{marginTop:14,background:'none',border:`1px solid ${WEB.gold}`,borderRadius:10,padding:'9px 18px',color:WEB.gold,cursor:'pointer',fontSize:13,fontFamily:'inherit'}}>Ver productos</button>
            </div>
          ):cart.map(item=>(
            <div key={item.id} style={{display:'flex',gap:12,alignItems:'center',padding:'12px 0',borderBottom:`1px solid ${WEB.bd}`}}>
              <div style={{flex:1,minWidth:0}}><div style={{fontSize:14,fontWeight:600,color:WEB.dark}}>{item.name}</div><div style={{fontSize:12,color:WEB.muted}}>{fmt(item.price)}/ud</div></div>
              <div style={{display:'flex',alignItems:'center',gap:8}}>
                <button onClick={()=>updCart(item.id,-1)} style={{width:26,height:26,border:`1px solid ${WEB.bd}`,borderRadius:7,background:WEB.sf,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center'}}><Minus size={11}/></button>
                <span style={{fontSize:14,fontWeight:700,minWidth:20,textAlign:'center'}}>{item.qty}</span>
                <button onClick={()=>updCart(item.id,+1)} style={{width:26,height:26,border:`1px solid ${WEB.gold}44`,borderRadius:7,background:`${WEB.gold}10`,cursor:'pointer',display:'flex',alignItems:'center',justifyContent:'center',color:WEB.gold}}><Plus size={11}/></button>
              </div>
              <span style={{fontSize:14,fontWeight:700,color:WEB.gold,minWidth:52,textAlign:'right'}}>{fmt(item.price*item.qty)}</span>
            </div>
          ))}
        </div>
        {cart.length>0&&<div style={{padding:'16px 22px',borderTop:`1px solid ${WEB.bd}`}}>
          <div style={{display:'flex',justifyContent:'space-between',marginBottom:14}}><span style={{fontSize:14,color:WEB.muted}}>Total</span><span style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,color:WEB.gold}}>{fmt(cartTotal)}</span></div>
          <button onClick={onCheckout} style={{width:'100%',background:WEB.gold,color:'#fff',border:'none',borderRadius:12,padding:14,fontSize:15,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>Finalizar compra ✦</button>
        </div>}
      </div>
    </div>
  );
}

function BookingModal({D,commit,reload,onClose,initialSelSvcs=[],initialStep=1}){
  const svcActive=(D.services||[]).filter(s=>s.active!==false);
  // Step 1=servicios, 2=fecha, 3=hora+staff, 4=datos, 5=confirmado
  const [step,setStep]=useState(initialStep);
  const [selSvcs,setSelSvcs]=useState(initialSelSvcs);
  const [date,setDate]=useState('');
  const [staffId,setStaffId]=useState('');
  const [time,setTime]=useState('');
  const [name,setName]=useState('');
  const [email,setEmail]=useState('');
  const [phone,setPhone]=useState('');
  const [notes,setNotes]=useState('');
  const [heard,setHeard]=useState('');
  const [heardOther,setHeardOther]=useState('');
  const [saving,setSaving]=useState(false);
  const [depMethod,setDepMethod]=useState('bizum'); // señal de domingos: enlace | bizum | transferencia
  const [party,setParty]=useState(1);          // personas que vienen juntas
  const [companions,setCompanions]=useState(''); // nombres de quienes acompañan (opcional)

  const [svcVariants,setSvcVariants]=useState({});
  const getEffectivePrice=sv=>{if(!(sv.variants||[]).length)return sv.price;const vid=svcVariants[sv.id];const vr=(sv.variants||[]).find(v=>v.id===vid)||(sv.variants||[])[0];return vr?.price??sv.price;};
  const getVariantName=sv=>{if(!(sv.variants||[]).length)return null;const vid=svcVariants[sv.id];return((sv.variants||[]).find(v=>v.id===vid)||(sv.variants||[])[0])?.name||null;};
  const selWebVariant=(svId,vId)=>setSvcVariants(p=>({...p,[svId]:vId}));
  const totalDur=selSvcs.reduce((s,sv)=>s+sv.duration,0);
  const totalPrice=selSvcs.reduce((s,sv)=>s+getEffectivePrice(sv),0);
const staff=(D.staff||[]).filter(s=>{
    if(!s.active)return false;
    if(!selSvcs.length)return true;
    if(!s.assignedServices||s.assignedServices.length===0)return true;
    return selSvcs.some(sv=>s.assignedServices.includes(sv.id));
  });
  const staffForDate=date?staff.filter(s=>{
    if(!s.weeklySchedule)return true;
    const dow=new Date(date+'T12:00:00').getDay();
    return dow===0 || s.weeklySchedule[dow]?.active===true; // domingo: cita previa
  }):staff;
  // si cambia el día y la terapeuta elegida no trabaja ese día, vuelve a "Sin preferencia"
  const effStaffId=staffId&&staffForDate.some(s=>s.id===+staffId)?staffId:'';
  const slotsFor=(sid,dur=totalDur)=>freeSlots(date,sid,dur,D.appointments||[],D.blocks||[],D.staff||[]);
  // Personas que pueden venir juntas a estos servicios (según espacios y terapeutas)
  const svcItems=selSvcs.map(sv=>({svc:sv,duration:sv.duration}));
  const pMax=selSvcs.length?partyMax(svcItems,D.resources||[],Math.max(1,staff.length),8):1;
  const P=Math.max(1,Math.min(party,pMax));
  const totalAll=Math.round(totalPrice*P*100)/100;
  const depositAmount=Math.round(totalAll*50)/100; // 50% del importe
  const prefStaff=P===1?effStaffId:'';
  // Horas libres de cada terapeuta (turno, bloqueos y citas) → luego se cruzan con los espacios libres
  // w = nº de turnos seguidos (un grupo grande puede necesitar 2 si no hay terapeutas libres a la vez)
  const calcStaffSlots=(w=1)=>{
    const m={};
    if(!(D.staff||[]).some(x=>x.active)){m[0]=new Set(slotsFor('',totalDur*w));return m;}
    (prefStaff?staff.filter(x=>x.id===+prefStaff):staffForDate).forEach(st=>{m[st.id]=new Set(slotsFor(st.id,totalDur*w));});
    return m;
  };
  const planAt=tm=>{
    if(!date||!tm||!selSvcs.length)return null;
    const [h,m]=tm.split(':').map(Number);
    const byW={};
    for(let w=1;w<=MAX_WAVES;w++){const mp=calcStaffSlots(w);byW[w]=Object.keys(mp).map(Number).filter(id=>mp[id].has(tm));}
    return planParty({start:h*60+m,P,items:svcItems,resources:D.resources||[],occ:dayOccupancy(date,D.appointments||[],D.services||[],D.resources||[]),staffIdsByWave:byW,preferredStaffId:prefStaff});
  };
  // "Sin preferencia": hay hueco si CUALQUIER terapeuta que trabaja ese día y hace esos servicios está libre
  const slots=!date||!selSvcs.length?[]:availableSlots({date,P,items:svcItems,resources:D.resources||[],services:D.services||[],appointments:D.appointments||[],staffSlotsFor:calcStaffSlots,slotList:ALL_SLOTS,preferredStaffId:prefStaff});
  const chosenStaff=P===1?staff.find(s=>s.id===+effStaffId):null;
  const isSun=isSundayDate(date);

  const toggleSvc=sv=>{
    setSelSvcs(prev=>{
      const has=prev.find(x=>x.id===sv.id);
      const next=has?prev.filter(x=>x.id!==sv.id):[...prev,sv];
      return next;
    });
    setTime(''); // reset hora al cambiar servicios
  };

  const confirm=async()=>{
    if(saving)return;
    if(!name.trim()||!email.trim()||!phone.trim()){alert('Completa nombre, email y teléfono.');return;}
    if(phone.replace(/\D/g,'').length<8){alert('Revisa el teléfono: parece incompleto.');return;}
    if(!heard){alert('Cuéntanos de dónde nos conociste (un toque es suficiente).');return;}
    setSaving(true);
    // Volvemos a calcular con los datos más recientes: terapeuta + espacio libres justo ahora
    const plan=planAt(time);
    const busyMsg='Lo sentimos, ese horario se acaba de ocupar. Elige otra hora, por favor.';
    if(!plan){alert(busyMsg);setSaving(false);setTime('');setStep(3);reload&&reload();return;}
    const servicesArr=selSvcs.map(sv=>({id:sv.id,name:sv.name,duration:sv.duration,price:getEffectivePrice(sv)}));
    const groupNote=P>1?`👥 Reserva para ${P} personas${companions.trim()?` (${companions.trim()})`:''}.`:'';
    const sessions=buildSessions({plan,base:{unitPrice:totalPrice,servicesArr,common:{
      serviceId:selSvcs[0]?.id||null,
      serviceName:selSvcs.map(sv=>sv.name).join(' + '),
      date,duration:totalDur,status:'pending',
      notes:[groupNote,notes.trim()].filter(Boolean).join(' '),
      depositRequired:isSun,depositMethod:isSun?depMethod:'',deposito:false,
      email:email.trim(),phone:phone.trim(),
      heardFrom:heard,heardFromOther:heard==='otro'?heardOther.trim():'',
      createdAt:new Date().toISOString(),source:'web',
    }}}).map(se=>({...se,staffName:((D.staff||[]).find(x=>x.id===se.staffId)||{}).name||'',deposito_monto:isSun?Math.round(se.price*50)/100:0}));
    const clientInfo={name:name.trim(),email:email.trim(),phone:phone.trim(),notes:notes.trim(),heardFrom:heard,heardFromOther:heard==='otro'?heardOther.trim():''};
    // Guardado atómico en el servidor: si otra persona ocupó el hueco un segundo antes, lo rechaza
    let res=null,fnMissing=false;
    try{
      const {data,error}=await supabase.rpc('web_book',{p:{client:clientInfo,appointments:sessions}});
      if(error){fnMissing=error.code==='PGRST202'||error.code==='42883'||/404/.test(String(error.message));throw error;}
      res=data;
    }catch(e){res={ok:false,error:String(e?.message||e)};}
    if(res?.ok){
      setSaving(false);setStep(5);
      reload&&reload();
      notifyFn({action:'confirm',apptId:res.ids[0]});
      return;
    }
    if(res?.conflict){alert(busyMsg);setSaving(false);setTime('');setStep(3);reload&&reload();return;}
    if(!fnMissing){alert('No hemos podido guardar la reserva. Revisa tu conexión e inténtalo de nuevo.');setSaving(false);return;}
    // Respaldo (solo si la función del servidor no existe): método anterior
    const existing=(D.clients||[]).find(c=>(c.email?.toLowerCase()===email.trim().toLowerCase())||(phoneKey(c.phone)&&phoneKey(c.phone)===phoneKey(phone)));
    let clientId=existing?.id||null,updatedClients=D.clients||[];
    if(existing){updatedClients=updatedClients.map(c=>c.id===existing.id?{...c,phone:phone.trim()||c.phone,name:name.trim()||c.name,heardFrom:c.heardFrom||heard,heardFromOther:c.heardFrom?(c.heardFromOther||''):(heard==='otro'?heardOther.trim():'')}:c);}
    else{const nc={id:nid(D.clients||[]),name:name.trim(),email:email.trim(),phone:phone.trim(),visits:0,totalSpent:0,notes:notes.trim()||'',lastVisit:'',createdAt:tod(),documents:[],source:'web',heardFrom:heard,heardFromOther:heard==='otro'?heardOther.trim():''};clientId=nc.id;updatedClients=[...updatedClients,nc];}
    let nextId=nid(D.appointments||[]);
    const legacy=sessions.map(se=>({...se,id:nextId++,clientId,clientName:name.trim()}));
    Promise.resolve(commit({...D,clients:updatedClients,appointments:[...(D.appointments||[]),...legacy]})).then(()=>notifyFn({action:'confirm',apptId:legacy[0].id})).catch(()=>{});
    setSaving(false);setStep(5);
  };

  const G=WEB.gold;
  const STEPS=['Servicios','Fecha','Hora','Datos'];
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(26,20,16,0.65)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:100,backdropFilter:'blur(4px)',padding:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:WEB.sf,borderRadius:24,width:'100%',maxWidth:560,maxHeight:'92vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.2)'}}>
        {/* Header */}
        <div style={{padding:'22px 24px 0',display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
          <div>
            <div style={{fontSize:11,color:G,letterSpacing:2,textTransform:'uppercase',fontWeight:600}}>Reservar</div>
            <div style={{fontSize:18,fontFamily:"'Playfair Display',serif",fontWeight:700,color:WEB.dark,marginTop:3}}>
              {selSvcs.length===0?'Elige tus tratamientos':selSvcs.length===1?selSvcs[0].name:`${selSvcs.length} tratamientos`}
            </div>
            {selSvcs.length>0&&<div style={{fontSize:13,color:WEB.muted,marginTop:2}}>{totalDur}min · {P>1?`${P} personas · `:''}{fmt(totalAll)}</div>}
          </div>
          <button onClick={onClose} style={{background:WEB.light,border:'none',borderRadius:10,padding:8,cursor:'pointer',color:WEB.muted}}><X size={16}/></button>
        </div>

        {/* Progress */}
        {step<5&&<div style={{padding:'14px 24px 0'}}>
          <div style={{display:'flex',gap:6,alignItems:'center'}}>
            {STEPS.map((lbl,i)=>{const n=i+1;return(<div key={n} style={{display:'flex',alignItems:'center',gap:6}}>
              <div style={{width:26,height:26,borderRadius:'50%',background:step>=n?G:`${G}20`,color:step>=n?'#fff':G,display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:700,border:`2px solid ${step>=n?G:`${G}40`}`}}>{step>n?<Check size={12}/>:n}</div>
              {n<4&&<div style={{height:2,width:24,background:step>n?G:`${G}20`,borderRadius:1}}/>}
            </div>);})}
            <span style={{fontSize:11,color:WEB.muted,marginLeft:6}}>{STEPS[step-1]}</span>
          </div>
        </div>}

        <div style={{padding:'16px 24px 28px'}}>

          {/* STEP 1 — Selección de servicios */}
          {step===1&&<div>
            <div style={{fontSize:14,fontWeight:600,color:WEB.text,marginBottom:4}}>¿Qué tratamientos deseas?</div>
            <div style={{fontSize:12,color:WEB.muted,marginBottom:14}}>Puedes combinar varios servicios en una misma cita.</div>
            {[...new Set(svcActive.map(s=>s.category))].map(cat=>(
              <div key={cat} style={{marginBottom:16}}>
                <div style={{fontSize:10,letterSpacing:2,color:G,textTransform:'uppercase',fontWeight:600,marginBottom:8}}>{cat}</div>
                {svcActive.filter(s=>s.category===cat).map(sv=>{
                  const sel=!!selSvcs.find(x=>x.id===sv.id);
                  return(
                    <Fragment key={sv.id}>
                    <button onClick={()=>toggleSvc(sv)} style={{display:'flex',alignItems:'center',gap:12,width:'100%',padding:'11px 14px',border:`2px solid ${sel?G:WEB.bd}`,borderRadius:12,background:sel?`${G}10`:WEB.sf,cursor:'pointer',fontFamily:'inherit',marginBottom:sel&&(sv.variants||[]).length>0?4:7,textAlign:'left',transition:'all .15s'}}>
                      <div style={{width:22,height:22,borderRadius:'50%',border:`2px solid ${sel?G:WEB.bd}`,background:sel?G:'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0,transition:'all .15s'}}>
                        {sel&&<Check size={12} style={{color:'#fff'}}/>}
                      </div>
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{fontSize:13,fontWeight:600,color:sel?G:WEB.text}}>{sv.name}</div>
                        <div style={{fontSize:11,color:WEB.muted,marginTop:2}}>{sv.duration}min</div>
                      </div>
                      <div style={{fontSize:14,fontWeight:700,color:sel?G:WEB.muted,flexShrink:0}}>
                        {(sv.variants||[]).length>0?`desde ${fmt(Math.min(...sv.variants.map(v=>v.price)))}`:fmt(sv.price)}
                      </div>
                    </button>
                    {sel&&(sv.variants||[]).length>0&&(
                      <div style={{paddingLeft:46,paddingBottom:8,marginBottom:3}}>
                        <div style={{fontSize:11,color:WEB.muted,marginBottom:6}}>Elige el tipo:</div>
                        <div style={{display:'flex',gap:6,flexWrap:'wrap'}}>
                          {sv.variants.map(v=>{
                            const isSelV=svcVariants[sv.id]===v.id||(svcVariants[sv.id]===undefined&&sv.variants[0].id===v.id);
                            return(
                              <button key={v.id} onClick={()=>selWebVariant(sv.id,v.id)} style={{padding:'6px 12px',border:`2px solid ${isSelV?G:WEB.bd}`,borderRadius:16,background:isSelV?`${G}15`:WEB.sf,color:isSelV?G:WEB.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',gap:4}}>
                                {isSelV&&<Check size={10}/>}{v.name} — {fmt(v.price)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    </Fragment>
                  );
                })}
              </div>
            ))}
            {selSvcs.length>0&&(
              <div style={{background:`${G}10`,border:`1px solid ${G}25`,borderRadius:12,padding:'12px 14px',marginBottom:14}}>
                {selSvcs.map(sv=><div key={sv.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:WEB.muted,marginBottom:3}}><span>{sv.name}</span><span>{fmt(sv.price)}</span></div>)}
                <div style={{display:'flex',justifyContent:'space-between',fontSize:14,fontWeight:700,color:G,borderTop:`1px solid ${G}25`,paddingTop:8,marginTop:6}}>
                  <span>{totalDur}min en total{P>1?` · ${P} personas`:''}</span><span>{fmt(totalAll)}</span>
                </div>
              </div>
            )}
            {selSvcs.length>0&&pMax>1&&(
              <div style={{background:WEB.light,borderRadius:12,padding:'12px 14px',marginBottom:14}}>
                <div style={{fontSize:13,fontWeight:600,color:WEB.text,marginBottom:2}}>👥 ¿Cuántas personas venís?</div>
                <div style={{fontSize:11,color:WEB.muted,marginBottom:10,lineHeight:1.5}}>Para venir en pareja o en grupo reservamos todo a la misma hora. Hasta {pMax} personas con {selSvcs.length>1?'esta combinación':'este servicio'}.</div>
                <div style={{display:'flex',alignItems:'center',gap:14}}>
                  <button type="button" aria-label="Menos personas" onClick={()=>{setParty(Math.max(1,P-1));setTime('');}} disabled={P<=1} style={{width:36,height:36,borderRadius:'50%',border:`2px solid ${G}`,background:WEB.sf,color:G,fontSize:20,fontWeight:700,cursor:P<=1?'not-allowed':'pointer',opacity:P<=1?.4:1,fontFamily:'inherit',lineHeight:1}}>−</button>
                  <div data-testid="party-count" style={{fontSize:18,fontWeight:700,color:WEB.dark,minWidth:90,textAlign:'center'}}>{P} {P===1?'persona':'personas'}</div>
                  <button type="button" aria-label="Más personas" onClick={()=>{setParty(Math.min(pMax,P+1));setTime('');}} disabled={P>=pMax} style={{width:36,height:36,borderRadius:'50%',border:`2px solid ${G}`,background:WEB.sf,color:G,fontSize:20,fontWeight:700,cursor:P>=pMax?'not-allowed':'pointer',opacity:P>=pMax?.4:1,fontFamily:'inherit',lineHeight:1}}>+</button>
                </div>
              </div>
            )}
            <button disabled={selSvcs.length===0} onClick={()=>setStep(2)} style={{width:'100%',padding:'13px',border:'none',borderRadius:12,background:selSvcs.length>0?G:'#ccc',color:'#fff',fontSize:14,fontWeight:600,cursor:selSvcs.length>0?'pointer':'not-allowed',fontFamily:'inherit'}}>
              {selSvcs.length===0?'Selecciona al menos un tratamiento':'Continuar →'}
            </button>
          </div>}

          {/* STEP 2 — Fecha */}
          {step===2&&<div>
            <button onClick={()=>setStep(1)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:14,padding:0}}><ChevronLeft size={14}/>Cambiar servicios</button>
            <div style={{fontSize:14,fontWeight:600,color:WEB.text,marginBottom:12}}>¿Qué día te viene bien?</div>
            <MiniCal value={date} onChange={d=>{setDate(d);setTime('');}} minDate={tod()}/>
            <div style={{marginTop:10,padding:12,background:WEB.light,borderRadius:10,fontSize:12,color:WEB.muted,lineHeight:1.6}}>🕙 Abrimos de lunes a sábado · 10:00 – 21:00h<br/>☀️ Domingos solo con cita previa y paga y señal del 50%</div>
            {isSun&&<div style={{marginTop:8,padding:'11px 13px',background:`${G}12`,border:`1px solid ${G}40`,borderRadius:10,fontSize:12,color:WEB.text,lineHeight:1.6}}>☀️ <strong>Has elegido un domingo.</strong> Para reservar necesitamos una paga y señal del 50% del servicio ({fmt(depositAmount)}). Te la descontamos cuando vengas. Elegirás cómo pagarla en el último paso.</div>}
            <button disabled={!date} onClick={()=>setStep(3)} style={{marginTop:14,width:'100%',padding:'13px',border:'none',borderRadius:12,background:date?G:'#ccc',color:'#fff',fontSize:14,fontWeight:600,cursor:date?'pointer':'not-allowed',fontFamily:'inherit'}}>Continuar →</button>
          </div>}

          {/* STEP 3 — Hora + Terapeuta */}
          {step===3&&<div>
            <button onClick={()=>setStep(2)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:14,padding:0}}><ChevronLeft size={14}/>{new Date(date+'T12:00').toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})}</button>
            {P>1&&<div style={{marginBottom:16,padding:'10px 13px',background:`${G}10`,border:`1px solid ${G}30`,borderRadius:10,fontSize:12,color:WEB.text,lineHeight:1.6}}>👥 Reserva para <strong>{P} personas</strong>: os asignamos terapeuta y espacio a la misma hora. Si no hay terapeutas libres a la vez, el servicio se hace en turnos seguidos (lo verás antes de confirmar).</div>}
            {P===1&&<div style={{fontSize:13,fontWeight:600,color:WEB.text,marginBottom:8}}>Terapeuta (opcional)</div>}
            {P===1&&<div style={{display:'flex',gap:6,flexWrap:'wrap',marginBottom:18}}>
              <button onClick={()=>{setStaffId('');setTime('');}} style={{padding:'7px 13px',border:`2px solid ${!effStaffId?G:WEB.bd}`,borderRadius:20,background:!effStaffId?`${G}15`:WEB.sf,color:!effStaffId?G:WEB.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Sin preferencia</button>
              {staffForDate.map(s=><button key={s.id} onClick={()=>{setStaffId(String(s.id));setTime('');}} style={{padding:'7px 13px',border:`2px solid ${effStaffId==s.id?G:WEB.bd}`,borderRadius:20,background:effStaffId==s.id?`${G}15`:WEB.sf,color:effStaffId==s.id?G:WEB.muted,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{s.name}</button>)}
            </div>}
            <div style={{fontSize:13,fontWeight:600,color:WEB.text,marginBottom:10}}>Horas disponibles · {totalDur}min</div>
            {isSun&&<div style={{marginBottom:12,padding:'9px 12px',background:`${G}12`,border:`1px solid ${G}40`,borderRadius:10,fontSize:12,color:WEB.text}}>☀️ Domingo: cita previa con paga y señal del 50%.</div>}
            {slots.length===0
              ?<div style={{padding:20,background:WEB.light,borderRadius:12,textAlign:'center',color:WEB.muted,fontSize:13}}>😔 Sin horas disponibles este día.<br/>Prueba otra fecha o terapeuta.</div>
              :<div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:7,marginBottom:16}}>{slots.map(s=><button key={s} onClick={()=>setTime(s)} style={{padding:'10px 4px',border:`2px solid ${time===s?G:WEB.bd}`,borderRadius:10,background:time===s?G:WEB.sf,color:time===s?'#fff':WEB.text,fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{s}</button>)}</div>}
            <button disabled={!time} onClick={()=>setStep(4)} style={{width:'100%',padding:'13px',border:'none',borderRadius:12,background:time?G:'#ccc',color:'#fff',fontSize:14,fontWeight:600,cursor:time?'pointer':'not-allowed',fontFamily:'inherit'}}>Continuar →</button>
          </div>}

          {/* STEP 4 — Datos personales */}
          {step===4&&<div>
            <button onClick={()=>setStep(3)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:14,padding:0}}><ChevronLeft size={14}/>{new Date(date+'T12:00').toLocaleDateString('es-ES',{day:'numeric',month:'long'})} · {time}</button>
            {(()=>{const pl=P>1?planAt(time):null;return pl&&pl.waves>1?<div style={{marginBottom:12,padding:'10px 13px',background:`${G}10`,border:`1px solid ${G}30`,borderRadius:10,fontSize:12,color:WEB.text,lineHeight:1.6}}>⏱ Para {P} personas a esta hora, el servicio se hace en <strong>{pl.waves} turnos seguidos</strong> ({totalDur} min cada uno): terminaréis sobre las <strong>{minToTime(Math.max(...pl.sessions.map(se=>se.start))+totalDur)}</strong>.</div>:null;})()}
            <div style={{background:WEB.light,borderRadius:12,padding:'12px 16px',marginBottom:18}}>
              {selSvcs.map(sv=><div key={sv.id} style={{display:'flex',justifyContent:'space-between',fontSize:12,color:WEB.muted,marginBottom:3}}><span>{sv.name}</span><span>{fmt(sv.price)}</span></div>)}
              <div style={{display:'flex',justifyContent:'space-between',fontSize:14,fontWeight:700,color:G,borderTop:`1px solid ${G}25`,paddingTop:7,marginTop:6}}>
                <span>{date} · {time}{P>1?` · ${P} personas`:''}{chosenStaff?` · ${chosenStaff.name}`:''}</span>
                <span>{fmt(totalAll)}</span>
              </div>
            </div>
            {[['NOMBRE *',name,setName,'Tu nombre y apellidos','text'],['EMAIL *',email,setEmail,'tu@email.com','email'],['TELÉFONO *',phone,setPhone,'+34 6XX XXX XXX','tel']].map(([lbl,val,fn,ph,type])=>(
              <div key={lbl} style={{marginBottom:11}}>
                <label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>{lbl}</label>
                {type==='tel'?<PhoneField value={val} onChange={fn} inputStyle={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>:<input type={type} value={val} onChange={e=>fn(e.target.value)} placeholder={ph} style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>}
              </div>
            ))}
            {P>1&&<div style={{marginBottom:11}}>
              <label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>NOMBRES DE QUIENES VENÍS CONTIGO (OPCIONAL)</label>
              <input value={companions} onChange={e=>setCompanions(e.target.value)} placeholder="Ej. Laura y Aya" style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>
            </div>}
            <div style={{marginBottom:18}}>
              <label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>NOTAS / ALERGIAS</label>
              <textarea value={notes} onChange={e=>setNotes(e.target.value)} rows={2} style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none',resize:'none'}}/>
            </div>
            <div style={{marginBottom:18}}>
              <label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:6,fontWeight:600}}>¿DÓNDE NOS CONOCISTE? *</label>
              <div style={{display:'flex',flexWrap:'wrap',gap:7}}>
                {HEARD_OPTS.map(([k,lbl])=>(
                  <button key={k} type="button" onClick={()=>setHeard(k)} style={{padding:'8px 12px',border:`2px solid ${heard===k?G:WEB.bd}`,borderRadius:20,background:heard===k?`${G}15`:WEB.sf,color:heard===k?G:WEB.text,fontSize:12,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>{lbl}</button>))}
              </div>
              {heard==='otro'&&<input value={heardOther} onChange={e=>setHeardOther(e.target.value)} placeholder="Cuéntanos dónde (opcional)" style={{width:'100%',marginTop:8,padding:'10px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>}
            </div>
            {isSun&&<div style={{background:`${G}10`,border:`1px solid ${G}40`,borderRadius:12,padding:'14px 16px',marginBottom:16}}>
              <div style={{fontSize:13,fontWeight:700,color:G,marginBottom:6}}>☀️ Reserva en domingo · paga y señal</div>
              <div style={{fontSize:12,color:WEB.text,lineHeight:1.7,marginBottom:10}}>Para las citas de los domingos pedimos una paga y señal del 50% del importe del servicio: <strong>{fmt(depositAmount)}</strong>. Se te descontará del precio cuando vengas a hacerte el servicio. Puedes cancelar o cambiar la reserva hasta 24 horas antes de la cita para conservar esa señal.</div>
              <div style={{fontSize:11,color:WEB.muted,fontWeight:600,marginBottom:6}}>¿CÓMO PREFIERES PAGAR LA SEÑAL?</div>
              <div style={{display:'flex',flexDirection:'column',gap:6}}>
                {[['enlace','🔗','Enlace de pago'],['bizum','📱','Bizum'],['transferencia','🏦','Transferencia']].map(([k,ico,lbl])=>(
                  <button key={k} type="button" onClick={()=>setDepMethod(k)} style={{display:'flex',alignItems:'center',gap:10,padding:'10px 12px',border:`2px solid ${depMethod===k?G:WEB.bd}`,borderRadius:10,background:depMethod===k?`${G}15`:WEB.sf,cursor:'pointer',fontFamily:'inherit',textAlign:'left'}}>
                    <span style={{fontSize:18}}>{ico}</span><span style={{fontSize:13,fontWeight:600,color:depMethod===k?G:WEB.text,flex:1}}>{lbl}</span>{depMethod===k&&<Check size={14} style={{color:G}}/>}
                  </button>))}
              </div>
            </div>}
            <button disabled={saving} onClick={confirm} style={{width:'100%',padding:'14px',border:'none',borderRadius:12,background:saving?'#aaa':G,color:'#fff',fontSize:15,fontWeight:700,cursor:saving?'wait':'pointer',fontFamily:'inherit'}}>
              {saving?'Guardando...':'✦ Confirmar Reserva'}
            </button>
            <p style={{fontSize:11,color:WEB.muted,textAlign:'center',marginTop:10}}>Te confirmaremos la cita. ¡Gracias! ✦</p>
          </div>}

          {/* STEP 5 — Confirmado */}
          {step===5&&<div style={{textAlign:'center',padding:'10px 0'}}>
            <div style={{width:64,height:64,borderRadius:'50%',background:`${G}20`,display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 16px'}}><Check size={28} style={{color:G}}/></div>
            <div style={{fontFamily:"'Playfair Display',serif",fontSize:24,color:WEB.dark,marginBottom:10}}>{isSun?'¡Reserva recibida!':'¡Reserva confirmada!'}</div>
            <div style={{background:WEB.light,borderRadius:12,padding:'12px 16px',marginBottom:16,textAlign:'left'}}>
              {selSvcs.map(sv=><div key={sv.id} style={{fontSize:13,color:WEB.muted,marginBottom:3}}>· {sv.name}</div>)}
              {P>1&&<div style={{fontSize:13,color:WEB.muted,marginBottom:3}}>👥 {P} personas</div>}
              <div style={{fontSize:13,fontWeight:600,color:WEB.text,marginTop:6}}>{new Date(date+'T12:00').toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long'})} a las {time}</div>
            </div>
            {isSun&&<div style={{background:`${G}10`,border:`1px solid ${G}40`,borderRadius:12,padding:'14px 16px',marginBottom:16,textAlign:'left'}}>
              <div style={{fontSize:13,fontWeight:700,color:G,marginBottom:6}}>☀️ Domingo: paga y señal del 50% · {fmt(depositAmount)}</div>
              <div style={{fontSize:12,color:WEB.text,lineHeight:1.7,marginBottom:8}}>Para las citas de los domingos hay que hacer una paga y señal del 50% del importe del servicio. Esa cantidad se te descontará cuando vengas a hacerte el servicio. Puedes cancelar o cambiar la reserva hasta 24 horas antes de la cita para conservar el anticipo.</div>
              <div style={{fontSize:12,color:WEB.text,lineHeight:1.7}}>
                {depMethod==='bizum'&&<>📱 <strong>Bizum:</strong> envía {fmt(depositAmount)} al +34 674 461 598 indicando tu nombre y la fecha de la cita.</>}
                {depMethod==='transferencia'&&<>🏦 <strong>Transferencia:</strong> te enviaremos los datos bancarios a {email}.</>}
                {depMethod==='enlace'&&(D.settings?.depositPaymentLink
                  ?<>🔗 <strong>Enlace de pago:</strong> <a href={D.settings.depositPaymentLink} target="_blank" rel="noopener noreferrer" style={{color:G,fontWeight:700}}>pagar {fmt(depositAmount)} ahora</a></>
                  :<>🔗 <strong>Enlace de pago:</strong> te lo enviaremos a {email} o por WhatsApp.</>)}
              </div>
            </div>}
            <div style={{fontSize:13,color:WEB.muted,marginBottom:20}}>Nos pondremos en contacto contigo para confirmar. ✦</div>
            <button onClick={onClose} style={{padding:'12px 32px',border:'none',borderRadius:12,background:G,color:'#fff',fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Cerrar</button>
          </div>}

        </div>
      </div>
    </div>
  );
}

function CheckoutModal({cart,D,commit,onClose,onDone}){
  const [step,setStep]=useState(1);
  const [name,setName]=useState('');const [email,setEmail]=useState('');const [phone,setPhone]=useState('');
  const [address,setAddress]=useState('');const [method,setMethod]=useState('transferencia');
  const [notes,setNotes]=useState('');const [saving,setSaving]=useState(false);
  const total=cart.reduce((s,i)=>s+i.price*i.qty,0);
  const confirm=async()=>{
    if(!name.trim()||!email.trim()||!phone.trim()){alert('Completa nombre, email y teléfono.');return;}
    setSaving(true);
    const order={id:nid(D.orders||[]),clientName:name.trim(),email:email.trim(),phone:phone.trim(),address:address.trim(),method,notes:notes.trim(),items:cart.map(i=>({id:i.id,name:i.name,price:i.price,qty:i.qty})),total,status:'pending',createdAt:tod()};
    commit({...D,orders:[...(D.orders||[]),order]});
    setSaving(false);setStep(3);onDone&&onDone();
  };
  const G=WEB.gold;
  const METS=[{id:'transferencia',label:'Transferencia bancaria',ico:'🏦'},{id:'efectivo',label:'Pago en tienda',ico:'💵'},{id:'bizum',label:'Bizum',ico:'📱'}];
  return(
    <div style={{position:'fixed',inset:0,background:'rgba(26,20,16,0.65)',display:'flex',alignItems:'center',justifyContent:'center',zIndex:100,backdropFilter:'blur(4px)',padding:16}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:WEB.sf,borderRadius:24,width:'100%',maxWidth:480,maxHeight:'92vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,0.2)'}}>
        <div style={{padding:'22px 24px 0',display:'flex',justifyContent:'space-between',alignItems:'center'}}><div style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700,color:WEB.dark}}>{step===3?'¡Pedido confirmado!':'Finalizar compra'}</div><button onClick={onClose} style={{background:WEB.light,border:'none',borderRadius:10,padding:8,cursor:'pointer',color:WEB.muted}}><X size={16}/></button></div>
        <div style={{padding:'16px 24px 28px'}}>
          {step===1&&<div>{cart.map(item=><div key={item.id} style={{display:'flex',justifyContent:'space-between',padding:'10px 0',borderBottom:`1px solid ${WEB.bd}`}}><div><div style={{fontSize:14,fontWeight:600}}>{item.name}</div><div style={{fontSize:12,color:WEB.muted}}>x{item.qty} · {fmt(item.price)}/ud</div></div><span style={{fontSize:14,fontWeight:700,color:G}}>{fmt(item.price*item.qty)}</span></div>)}<div style={{display:'flex',justifyContent:'space-between',padding:'14px 0 0',fontSize:18,fontWeight:700}}><span>Total</span><span style={{color:G,fontFamily:"'Playfair Display',serif",fontSize:22}}>{fmt(total)}</span></div><div style={{background:WEB.light,borderRadius:12,padding:14,fontSize:12,color:WEB.muted,margin:'14px 0 16px'}}>📦 Recogida en tienda o envío en Barcelona (24-48h).</div><button onClick={()=>setStep(2)} style={{width:'100%',padding:'13px',border:'none',borderRadius:12,background:G,color:'#fff',fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Continuar →</button></div>}
          {step===2&&<div>
            <button onClick={()=>setStep(1)} style={{background:'none',border:'none',cursor:'pointer',color:WEB.muted,fontSize:13,display:'flex',alignItems:'center',gap:4,marginBottom:16,padding:0}}><ChevronLeft size={14}/>Volver</button>
            {[['NOMBRE *',name,setName,'Tu nombre','text'],['EMAIL *',email,setEmail,'tu@email.com','email'],['TELÉFONO *',phone,setPhone,'+34 6XX XXX XXX','tel'],['DIRECCIÓN',address,setAddress,'Calle, número... Barcelona','text']].map(([lbl,val,fn,ph,type])=><div key={lbl} style={{marginBottom:11}}><label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:4,fontWeight:600}}>{lbl}</label>{type==='tel'?<PhoneField value={val} onChange={fn} inputStyle={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>:<input type={type} value={val} onChange={e=>fn(e.target.value)} placeholder={ph} style={{width:'100%',padding:'11px 13px',border:`1px solid ${WEB.bd}`,borderRadius:10,fontSize:14,fontFamily:'inherit',outline:'none'}}/>}</div>)}
            <div style={{marginBottom:16}}><label style={{fontSize:11,color:WEB.muted,display:'block',marginBottom:8,fontWeight:600}}>MÉTODO DE PAGO</label>{METS.map(m=><button key={m.id} onClick={()=>setMethod(m.id)} style={{display:'flex',alignItems:'center',gap:10,padding:'11px 14px',border:`2px solid ${method===m.id?G:WEB.bd}`,borderRadius:12,background:method===m.id?`${G}10`:WEB.sf,cursor:'pointer',fontFamily:'inherit',textAlign:'left',width:'100%',marginBottom:7}}><span style={{fontSize:18}}>{m.ico}</span><span style={{fontSize:13,fontWeight:600,color:method===m.id?G:WEB.text}}>{m.label}</span>{method===m.id&&<Check size={13} style={{color:G,marginLeft:'auto'}}/>}</button>)}</div>
            <div style={{background:WEB.light,borderRadius:10,padding:'10px 14px',display:'flex',justifyContent:'space-between',marginBottom:16}}><span style={{fontSize:14,color:WEB.muted}}>Total</span><span style={{fontSize:16,fontWeight:700,color:G,fontFamily:"'Playfair Display',serif"}}>{fmt(total)}</span></div>
            <button disabled={saving} onClick={confirm} style={{width:'100%',padding:'14px',border:'none',borderRadius:12,background:saving?'#aaa':G,color:'#fff',fontSize:15,fontWeight:700,cursor:saving?'wait':'pointer',fontFamily:'inherit'}}>{saving?'Confirmando...':'✦ Confirmar Pedido'}</button>
          </div>}
          {step===3&&<div style={{textAlign:'center',padding:'10px 0'}}><div style={{width:64,height:64,borderRadius:'50%',background:`${G}20`,display:'flex',alignItems:'center',justifyContent:'center',margin:'0 auto 16px'}}><Check size={28} style={{color:G}}/></div><div style={{fontFamily:"'Playfair Display',serif",fontSize:22,color:WEB.dark,marginBottom:10}}>¡Pedido confirmado!</div><div style={{fontSize:13,color:WEB.muted,lineHeight:1.8,marginBottom:20}}>Te contactaremos en 24h para coordinar la entrega.</div><button onClick={onClose} style={{padding:'12px 32px',border:'none',borderRadius:12,background:G,color:'#fff',fontSize:14,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}}>Cerrar</button></div>}
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// ██████ VISTA ADMIN ██████
// ═══════════════════════════════════════════════════════════════════════════════


// Une las citas/clientas que entraron en el servidor (reservas web) y este panel aún no conoce
function mergeNewFromServer(mine,srv,known){
  const extraA=(srv.appointments||[]).filter(a=>!known.a.has(a.id));
  if(!extraA.length)return mine;
  const same=a=>{const m=(mine.appointments||[]).find(x=>x.id===a.id);return !!m&&m.createdAt===a.createdAt&&m.clientName===a.clientName;};
  const toAdd=extraA.filter(a=>!same(a));
  if(!toAdd.length)return mine;
  const appts=[...(mine.appointments||[])],clients=[...(mine.clients||[])],cmap={};
  for(const c of (srv.clients||[]).filter(c=>!known.c.has(c.id))){
    const sameC=clients.find(x=>x.id===c.id&&(x.email||'')===(c.email||''));
    if(sameC){cmap[c.id]=c.id;continue;}
    const byMail=c.email&&clients.find(x=>(x.email||'').toLowerCase()===c.email.toLowerCase());
    if(byMail){cmap[c.id]=byMail.id;continue;}
    const id=clients.some(x=>x.id===c.id)?nid(clients):c.id;
    cmap[c.id]=id;clients.push({...c,id});
  }
  for(const a of toAdd){
    const id=appts.some(x=>x.id===a.id)?nid(appts):a.id;
    appts.push({...a,id,clientId:cmap[a.clientId]??a.clientId});
  }
  return {...mine,appointments:appts,clients};
}

// ─── Acceso rápido al panel ───────────────────────────────────────────────────
// /panel abre directamente el panel (sin la web detrás); es la dirección que se instala como app
const PANEL_MODE=/^\/panel(\/|$)/.test(window.location.pathname);
export default function App(){
  const[D,setD]=useState(null);
  const[view,setView]=useState(PANEL_MODE?'login':'web');
  const lastSave=useRef(0);
  const known=useRef({a:new Set(),c:new Set()}); // ids que este dispositivo ya conoce
  const remember=d=>{known.current={a:new Set((d.appointments||[]).map(x=>x.id)),c:new Set((d.clients||[]).map(x=>x.id))};};
  const load=useCallback(async()=>{
    if(Date.now()-lastSave.current<4000)return;
    await migrateFromLocalStorage();
    const saved=await dbRead();
    if(saved==='CONNECTION_ERROR'){
      // Error de red — intentar usar backup local antes de rendirse
      try {
        const backup = localStorage.getItem('sc:backup');
        if(backup){
          const parsed = JSON.parse(backup);
          if(parsed.data && !D){
            console.warn('Supabase no disponible — cargando backup local');
            setD(parsed.data);
            return;
          }
        }
      } catch(e){}
      console.warn('Supabase: error de conexión, manteniendo datos actuales');
      return;
    }
    if(saved){
      setD(saved);remember(saved);
      // Actualizar backup local con datos frescos de Supabase
      try { localStorage.setItem('sc:backup', JSON.stringify({data:saved, ts:Date.now()})); } catch(e){}
    } else {
      // saved===null → fila no existe → primera vez real
      await dbWrite(SEED);
      setD(SEED);remember(SEED);
    }
  },[]);
  // Recarga inmediata (sin esperar los 6 s del ciclo normal)
  const reload=useCallback(async()=>{lastSave.current=0;await load();},[load]);
  const commit=useCallback(async(newD)=>{
    lastSave.current=Date.now();
    setD(newD);
    let out=newD;
    try{
      // Si desde la web entró una reserva nueva mientras tanto, se conserva (no se pisa)
      const srv=await dbRead();
      if(srv&&srv!=='CONNECTION_ERROR')out=mergeNewFromServer(newD,srv,known.current);
    }catch(e){}
    if(out!==newD)setD(out);
    remember(out);
    return dbWrite(out);
  },[]);
  useEffect(()=>{load();},[]);
  useEffect(()=>{const id=setInterval(load,6000);return()=>clearInterval(id);},[load]);
  if(!D)return(
    <div style={{minHeight:'100vh',display:'flex',alignItems:'center',justifyContent:'center',background:'#0B0B0B',fontFamily:"'Playfair Display',serif",color:'#C9A96E',fontSize:22}}>
      Cargando ShinyCandle...
    </div>
  );
  return(
    <>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@300;400;600&family=Playfair+Display:ital,wght@0,400;0,600;0,700;1,400&family=Nunito:wght@300;400;500;600&display=swap');*{box-sizing:border-box;margin:0;padding:0}html,body{max-width:100vw;overflow-x:hidden}select option{background:#1D1D1D}::-webkit-scrollbar{width:3px}::-webkit-scrollbar-thumb{background:rgba(201,169,110,0.3);border-radius:2px}@media(max-width:767px){input,select,textarea{font-size:16px!important}}`}</style>
      {view==='web'&&<WebApp D={D} commit={commit} reload={reload} onAdminClick={()=>setView('login')}/>}
      {view==='login'&&PANEL_MODE&&<LoginScreen onLogin={()=>setView('admin')}/>}
      {view==='login'&&!PANEL_MODE&&<><WebApp D={D} commit={commit} reload={reload} onAdminClick={()=>{}}/><LoginScreen onLogin={()=>setView('admin')} onCancel={()=>setView('web')}/></>}
      {view==='admin'&&<AdminApp D={D} commit={commit} onExit={()=>setView(PANEL_MODE?'login':'web')}/>}
    </>
  );
}
