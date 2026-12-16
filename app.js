'use strict';
// ==================== KLEINANZEIGEN HERO – app.js (v2) ====================
// Neu in v2: sicherer Cloud-Sync (Token, Versionsprüfung, automatisches Zusammenführen, Backups),
// lokales Datum statt UTC, sichere Inline-Handler (J()), O(1)-Bestandsindex, entprellte Speicherung,
// Route ohne Race-Conditions mit Geocode-Cache, Profitshare-Korrektur, Bild-Deduplizierung.

const CONFIG = {
  DB_NAME: 'amp3db', DB_VER: 1, STORE: 'data', LS_KEY: 'amp3',
  LOCAL_DEBOUNCE: 300, CLOUD_DEBOUNCE: 1200, MAX_TOMBSTONES: 4000,
  HOME_DEFAULT: 'Josephstr. 14, 22041 Hamburg',
  ENERGY: { kwhPerKm: 0.15, eurPerKwh: 0.33 },
  ROAD_FACTOR: 1.30, AVG_KMH: 32, NEARBY_KM: 7,
  IMG_MAX: 300, IMG_QUALITY: 0.55
};

// ==================== HELPER ====================
const g = id => document.getElementById(id);
const gVal = id => { const el = g(id); return el ? el.value : ''; };
const setVal = (id, v) => { const el = g(id); if(el) el.value = v; };
const esc = s => {
  if(s == null) return '';
  if(typeof s === 'object'){ try{ s = JSON.stringify(s); }catch(e){ s = '[Objekt]'; } }
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
};
// Sicheres JS-Argument für Inline-Handler: onclick="window.fn(${J(wert)})"
const J = v => esc(JSON.stringify(v == null ? '' : v));
const norm = s => String(s == null ? '' : s).toLowerCase().trim();
const digits = s => String(s == null ? '' : s).toLowerCase().replace(/[^0-9]/g, '');
const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[€\s]/g, '').replace(',', '.')); return isNaN(n) ? 0 : n; };
const sortKeys = (a, b) => String(a||'').localeCompare(String(b||''), 'de');
const euro = v => Intl.NumberFormat('de-DE', { style:'currency', currency:'EUR' }).format(+v || 0);
const pad2 = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; }; // lokales Datum
const uid = () => {
  if(typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxx-xxxx-4xxx-yxxx-xxxx'.replace(/[xy]/g, c => { const r = Math.random()*16|0, v = c === 'x' ? r : (r&0x3|0x8); return v.toString(16); });
};
const parseDate = s => {
  if(!s) return null;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? new Date(s + 'T00:00:00') : new Date(s);
  return isNaN(t.getTime()) ? null : t;
};
function calcDays(s){ const t = parseDate(s); return t ? Math.max(0, Math.floor((Date.now() - t.getTime()) / 86400000)) : 0; }
const fmtDate = d => { const dt = parseDate(d); return !d ? '-' : (dt ? new Intl.DateTimeFormat('de-DE', { dateStyle:'medium' }).format(dt) : String(d)); };
const fmtMonth = d => { const dt = parseDate(d); return !d ? '-' : (dt ? new Intl.DateTimeFormat('de-DE', { month:'long', year:'numeric' }).format(dt) : String(d)); };
const stackKey = i => `${i.group}||${i.productType||''}||${i.article||''}||${i.size||''}||${i.color||''}`;
const hashKey = (prefix, str) => prefix + Math.abs(String(str).split('').reduce((a, b) => { a = ((a << 5) - a) + b.charCodeAt(0); return a & a; }, 0)).toString(36);
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

let toastTimer = null;
function toast(msg){
  const t = g('toast'); if(!t) return;
  t.innerHTML = '<span>✓</span> <span>' + esc(msg) + '</span>';
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function setAutoSaveIndicator(text, colorVar = 'var(--success)'){
  const b = g('autoSaveStatus'); if(!b) return;
  b.textContent = text; b.style.color = colorVar;
}
function fillSel(el, vals, ph){
  if(el) el.innerHTML = (ph ? '<option value="">' + esc(ph) + '</option>' : '') + vals.map(v => '<option value="' + esc(v) + '">' + esc(v) + '</option>').join('');
}

// ==================== FARBEN & BILDER ====================
const COLOR_HEX_MAP = {
  'weiß':'#ffffff', 'weiss':'#ffffff', 'hochglanz weiß':'linear-gradient(135deg, #ffffff 0%, #cbd5e1 100%)',
  'schwarzbraun':'#2c1e18', 'schwarz-braun':'#2c1e18', 'schwarz':'#141414',
  'beige':'#dfd3c3', 'grau':'#7a7a7a', 'dunkelgrau':'#3a3a3a', 'hellgrau':'#d1d5db',
  'eiche':'#c4a47c', 'eicheneffekt':'#c4a47c', 'walnuss':'#5c3a21',
  'blau':'#2563eb', 'dunkelblau':'#1e3a8a', 'grün':'#15803d', 'rot':'#b91c1c'
};
const IMG_DATA_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
function isValidImage(url){
  if(typeof url !== 'string') return false;
  const s = url.trim();
  if(/^https?:\/\//i.test(s)) return true;
  return IMG_DATA_RE.test(s) && s.length > 500;
}
const cssUrl = u => String(u).replace(/['"()\\\s]/g, c => encodeURIComponent(c));

function getColorStyle(colorName){
  const n = norm(colorName);
  const customImg = state.master?.colorImages?.[n];
  if(customImg && isValidImage(customImg)) return "background-image: url('" + cssUrl(customImg) + "'); border-color: rgba(255,255,255,0.4);";
  for(const [key, hex] of Object.entries(COLOR_HEX_MAP)){
    if(n.includes(key)){
      if(hex.startsWith('linear-gradient')) return 'background: ' + hex + '; border: 1px solid #cbd5e1;';
      return 'background-color: ' + hex + '; ' + (hex === '#ffffff' ? 'border: 1px solid #94a3b8;' : '');
    }
  }
  return 'background-color: #64748b;';
}

function compressImage(file, callback){
  const reader = new FileReader();
  reader.onerror = () => toast('Bild konnte nicht gelesen werden.');
  reader.onload = e => {
    const img = new Image();
    img.onerror = () => toast('Ungültiges Bildformat.');
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let w = img.width, h = img.height; const MAX = CONFIG.IMG_MAX;
      if(w > h && w > MAX){ h = Math.round(h*MAX/w); w = MAX; } else if(h > MAX){ w = Math.round(w*MAX/h); h = MAX; }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      callback(canvas.toDataURL('image/jpeg', CONFIG.IMG_QUALITY));
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// ==================== KONSTANTEN (DOMAIN) ====================
const DEFAULT_FAVORITE_SPOTS = [
  { name:'IKEA Schnelsen', addr:'Wunderbrunnen 1, 22457 Hamburg', lat:53.6405, lon:9.9160 },
  { name:'padel amigos (Halstenbek)', addr:'Am Bahndamm 88, 25469 Halstenbek', lat:53.6265, lon:9.8785 },
  { name:'Holmes Place Bahrenfeld', addr:'Gasstraße 6c, 22761 Hamburg', lat:53.5570, lon:9.9150 },
  { name:'IKEA Altona', addr:'Große Bergstraße 164, 22767 Hamburg', lat:53.5513, lon:9.9482 },
  { name:'Sports Club Alsterdorf', addr:'Alsterdorfer Markt 8, 22297 Hamburg', lat:53.6060, lon:10.0120 },
  { name:'IKEA Moorfleet', addr:'Unterer Landweg 77, 22113 Hamburg', lat:53.5049, lon:10.0886 },
  { name:'P3 Padel (Bergedorf)', addr:'Havighorster Weg 16, 21031 Hamburg', lat:53.4880, lon:10.1980 }
];
const DEFAULT_SET_RULES = [
  { id:'rule_1', customText:'Sideboard', doorSize:'64', doorCount:2, korpusModels:['Sideboard'] },
  { id:'rule_2', customText:'Longboard', doorSize:'64', doorCount:3, korpusModels:['Longboard'] },
  { id:'rule_3', customText:'TV-Bank 120', doorSize:'38', doorCount:2, korpusModels:['Sideboard (niedrig)','Sideboard TV'] },
  { id:'rule_4', customText:'TV-Bank 180', doorSize:'38', doorCount:3, korpusModels:['Longboard (niedrig)','Longboard TV (niedrig)'] }
];
const DEFAULT_BESTA_TUEREN = ['Björköviken','Djupviken','Förvaltare','Glassvik','Grundsviken','Hammarsmed','Hanviken','Hedeviken','Hjortviken','Kallviken','Krukmakare','Lappviken','Laxviken','Mjörtviken','Norum','Novum','Pippmakare','Riksviken','Selsviken','Sindvik','Smeviken','Studsviken','Sutterviken','Tofta','Tombo','Vara','Vassbo'];

const BESTA_KORPUS_MODELS = {
  'Hochschrank': { dim:'193 x 40 x 60', bom:{ 'Seite':{s:'193',q:2}, 'Oben/Unten':{s:'60',q:2} } },
  'Highboard': { dim:'128 x 40 x 60', bom:{ 'Seite':{s:'128',q:2}, 'Oben/Unten':{s:'60',q:2} } },
  'Sideboard': { dim:'64 x 40 x 120', bom:{ 'Seite':{s:'64',q:2}, 'Oben/Unten':{s:'120',q:2}, 'Mitte':{s:'64',q:1} } },
  'Sideboard (niedrig)': { dim:'38 x 40 x 120', bom:{ 'Seite':{s:'38',q:2}, 'Oben/Unten':{s:'120',q:2}, 'Mitte':{s:'38',q:1} } },
  'Sideboard Schmal': { dim:'64 x 20 x 120', bom:{ 'Seite':{s:'64s',q:2}, 'Oben/Unten':{s:'120s',q:2}, 'Mitte':{s:'64s',q:1} } },
  'Sideboard Schmal (niedrig)': { dim:'38 x 20 x 120', bom:{ 'Seite':{s:'38s',q:2}, 'Oben/Unten':{s:'120s',q:2}, 'Mitte':{s:'38s',q:1} } },
  'Sideboard TV': { dim:'38 x 40 x 120', bom:{ 'Seite':{s:'38',q:2}, 'Oben/Unten TV':{s:'120',q:2}, 'Mitte TV':{s:'38',q:1} } },
  'Longboard': { dim:'64 x 40 x 180', bom:{ 'Seite':{s:'64',q:2}, 'Oben/Unten':{s:'180',q:2}, 'Mitte':{s:'64',q:2} } },
  'Longboard (niedrig)': { dim:'38 x 40 x 180', bom:{ 'Seite':{s:'38',q:2}, 'Oben/Unten':{s:'180',q:2}, 'Mitte':{s:'38',q:2} } },
  'Longboard TV': { dim:'64 x 40 x 180', bom:{ 'Seite':{s:'64',q:2}, 'Oben/Unten TV':{s:'180',q:2}, 'Mitte TV':{s:'64',q:2} } },
  'Longboard TV (niedrig)': { dim:'38 x 40 x 180', bom:{ 'Seite':{s:'38',q:2}, 'Oben/Unten TV':{s:'180',q:2}, 'Mitte TV':{s:'38',q:2} } },
  'Einzelkorpus': { dim:'64 x 40 x 60', bom:{ 'Seite':{s:'64',q:2}, 'Oben/Unten':{s:'60',q:2} } },
  'Einzelkorpus (niedrig)': { dim:'38 x 40 x 60', bom:{ 'Seite':{s:'38',q:2}, 'Oben/Unten':{s:'60',q:2} } },
  'Einzelkorpus Schmal': { dim:'64 x 20 x 60', bom:{ 'Seite':{s:'64s',q:2}, 'Oben/Unten':{s:'60s',q:2} } },
  'Einzelkorpus Schmal (niedrig)': { dim:'38 x 20 x 60', bom:{ 'Seite':{s:'38s',q:2}, 'Oben/Unten':{s:'60s',q:2} } }
};
const BESTA_KORPUS_CATEGORIES = {
  'Einzelkorpus': ['Einzelkorpus','Einzelkorpus (niedrig)','Einzelkorpus Schmal','Einzelkorpus Schmal (niedrig)'],
  'Sideboard': ['Sideboard','Sideboard (niedrig)','Sideboard Schmal','Sideboard Schmal (niedrig)','Sideboard TV'],
  'Longboard': ['Longboard','Longboard (niedrig)','Longboard TV','Longboard TV (niedrig)'],
  'Highboard / Hochschrank': ['Highboard','Hochschrank']
};
const BESTA_BOM = {};
Object.entries(BESTA_KORPUS_MODELS).forEach(([name, def]) => {
  BESTA_BOM[name] = def.bom; BESTA_BOM[def.dim] = def.bom; BESTA_BOM[def.dim.replace(/\s+/g, '')] = def.bom;
});
const DEFAULT_IMAGE_CATEGORIES = ['Türen Bilder','Korpus Bilder','Farbbilder','Set Bilder','Sonstige'];

// ==================== STATE ====================
const state = {
  page:'new', sellCart:[], psMode:'pct', open:[],
  openFilters:{ text:'', group:'', type:'', article:'', size:'', color:'' },
  sellSelection:{ group:'', type:'', article:'', size:'', color:'' },
  sold:[], soldFilter:'', termine:[], year:'ALL', deletedIds:[], deletedGroups:[], updatedAt:0,
  master:{
    catalog:{}, badgeRules:[], groupLogos:{}, typeLogos:{}, articleLogos:{},
    images:[], imageCategories:[...DEFAULT_IMAGE_CATEGORIES], categorizedImages:{},
    colorImages:{}, doorOVP:{}, bestaCustomEks:{}, setRules:[...DEFAULT_SET_RULES],
    homeAddress: CONFIG.HOME_DEFAULT, favoriteSpots:[...DEFAULT_FAVORITE_SPOTS]
  },
  openCollapse:{}, hideZero:false
};
let isManualSellEk = false;
let globalExpandState = false, imagePickCallback = null, activeImageCategoryFilter = 'Alle';

window.bestaHideZero = false;
window.bestaActiveTab = 'tueren';
window.bestaTuerColors = {};
window.bestaGlobalKorpusColor = 'Weiß';

// Löschmarker (Tombstones): verhindern, dass gelöschte Datensätze beim Zusammenführen zurückkehren
function tomb(id){
  if(!id) return;
  if(!state.deletedIds) state.deletedIds = [];
  state.deletedIds.push(id);
  if(state.deletedIds.length > CONFIG.MAX_TOMBSTONES) state.deletedIds = state.deletedIds.slice(-CONFIG.MAX_TOMBSTONES);
}

// ==================== BESTANDS-INDEX (O(1) statt O(n) pro Zelle) ====================
let invCache = null;
const touch = () => { invCache = null; };
function inv(){
  if(invCache) return invCache;
  const tuer = new Map(), teil = new Map();
  for(const x of state.open){
    if(!x || norm(x.group) !== 'besta') continue;
    const pt = norm(x.productType), n = Array.isArray(x.instances) ? x.instances.length : 0;
    if(pt.includes('tür') || pt.includes('tuer')){
      const k = `${norm(x.article)}|${digits(x.size)}|${norm(x.color || 'Weiß')}`;
      tuer.set(k, (tuer.get(k) || 0) + n);
    } else if(pt.includes('bauteil')){
      const k = `${norm(x.article)}|${String(x.size || '').trim()}|${norm(x.color)}`;
      teil.set(k, (teil.get(k) || 0) + n);
    }
  }
  return (invCache = { tuer, teil });
}
const getTuerQty = (art, sz, col) => inv().tuer.get(`${norm(art)}|${digits(sz)}|${norm(col || 'Weiß')}`) || 0;
const getBestaComp = (p, s, c) => inv().teil.get(`${norm(p)}|${String(s).trim()}|${norm(c)}`) || 0;
function getBestaPoss(m, c){
  const r = BESTA_BOM[m]; if(!r) return 0;
  let min = Infinity;
  for(const [p, d] of Object.entries(r)) min = Math.min(min, Math.floor(getBestaComp(p, d.s, c) / d.q));
  return min === Infinity ? 0 : min;
}

// ==================== EK-STANDARDS ====================
function ekGet(key, fallback){ const v = state.master?.bestaCustomEks?.[key]; return v !== undefined ? v : fallback; }
function ekSet(key, val){
  if(!state.master.bestaCustomEks) state.master.bestaCustomEks = {};
  state.master.bestaCustomEks[key] = num(val); save();
}
window.getBestaTuerDefaultEk = (art, sz) => ekGet(`tuer_${art}_${sz}`, String(sz).trim() === '64' ? 5 : 3);
window.setBestaTuerDefaultEk = (art, sz, val) => ekSet(`tuer_${art}_${sz}`, val);
window.getBestaKorpusDefaultEk = model => ekGet(`korpus_${model}`, 0);
window.setBestaKorpusDefaultEk = (model, val) => ekSet(`korpus_${model}`, val);
window.getBestaBauteilDefaultEk = (p, s) => ekGet(`bauteil_${p}_${s}`, 0);
window.setBestaBauteilDefaultEk = (p, s, val) => ekSet(`bauteil_${p}_${s}`, val);

// ==================== DATENBANK (IndexedDB + localStorage) ====================
let dbPromise = null;
function openDB(){
  if(!dbPromise){
    dbPromise = new Promise((res, rej) => {
      if(typeof indexedDB === 'undefined') return rej(new Error('Kein IndexedDB'));
      const req = indexedDB.open(CONFIG.DB_NAME, CONFIG.DB_VER);
      req.onupgradeneeded = e => { const d = e.target.result; if(!d.objectStoreNames.contains(CONFIG.STORE)) d.createObjectStore(CONFIG.STORE); };
      req.onsuccess = e => res(e.target.result);
      req.onerror = e => { dbPromise = null; rej(e.target.error); };
    });
  }
  return dbPromise;
}
const idbPut = (key, val) => openDB().then(db => new Promise((res, rej) => {
  const tx = db.transaction(CONFIG.STORE, 'readwrite');
  tx.objectStore(CONFIG.STORE).put(val, key);
  tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => rej(tx.error);
}));
const idbGet = key => openDB().then(db => new Promise((res, rej) => {
  const r = db.transaction(CONFIG.STORE, 'readonly').objectStore(CONFIG.STORE).get(key);
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const backupLocal = tag => idbPut('backup-' + tag, buildCloudPayload()).catch(() => {});

function buildCloudPayload(){
  return {
    open: Array.isArray(state.open) ? state.open : [],
    sold: Array.isArray(state.sold) ? state.sold : [],
    termine: Array.isArray(state.termine) ? state.termine : [],
    master: state.master || {},
    year: state.year || 'ALL',
    deletedIds: Array.isArray(state.deletedIds) ? state.deletedIds : [],
    deletedGroups: Array.isArray(state.deletedGroups) ? state.deletedGroups : [],
    updatedAt: state.updatedAt || Date.now()
  };
}

let localTimer = null, cloudTimer = null;
function persistLocal(){
  const pl = buildCloudPayload();
  try{ localStorage.setItem(CONFIG.LS_KEY, JSON.stringify(pl)); }
  catch(e){ try{ localStorage.removeItem(CONFIG.LS_KEY); }catch(_){} } // zu groß → IndexedDB ist maßgeblich
  return idbPut('state', pl).then(() => true).catch(() => false);
}
function save(skipCloud = false){
  touch();
  if(!skipCloud){
    state.updatedAt = Date.now(); SYNC.dirty = true;
    setAutoSaveIndicator('⏳ Speichert...', 'var(--warn)');
  }
  clearTimeout(localTimer);
  localTimer = setTimeout(() => {
    persistLocal().then(ok => { if(!skipCloud) setAutoSaveIndicator(ok ? '✓ Lokal gesichert' : '⚠ Lokal speichern fehlgeschlagen', ok ? 'var(--success)' : 'var(--err)'); });
  }, CONFIG.LOCAL_DEBOUNCE);
  if(!skipCloud){
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => window.autoSaveToCloud(), CONFIG.CLOUD_DEBOUNCE);
  }
}
function flushLocal(){ clearTimeout(localTimer); persistLocal(); }
window.addEventListener('pagehide', flushLocal);
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState === 'hidden') flushLocal();
  else pullIfIdle();
});
window.addEventListener('online', () => { if(SYNC.dirty) window.autoSaveToCloud(); else pullIfIdle(); });

async function load(){
  const cands = [];
  try{ const s = await idbGet('state'); if(s) cands.push(s); }catch(e){}
  try{ const s = JSON.parse(localStorage.getItem(CONFIG.LS_KEY) || 'null'); if(s) cands.push(s); }catch(e){}
  cands.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if(cands[0]) applyState(cands[0]);
  initApp();
}

function ensureCatalogIntegrity(){
  if(!state.master) state.master = {};
  const m = state.master;
  if(!m.catalog || typeof m.catalog !== 'object') m.catalog = {};
  ['articleLogos','typeLogos','groupLogos','colorImages','doorOVP','bestaCustomEks','liveAds','setPrices'].forEach(k => { if(!isObj(m[k])) m[k] = {}; });
  if(!Array.isArray(m.images)) m.images = [];
  if(!Array.isArray(m.imageCategories) || !m.imageCategories.length) m.imageCategories = [...DEFAULT_IMAGE_CATEGORIES];
  if(!isObj(m.categorizedImages)) m.categorizedImages = {};
  if(!Array.isArray(m.setRules) || !m.setRules.length) m.setRules = [...DEFAULT_SET_RULES];
  if(!m.homeAddress) m.homeAddress = CONFIG.HOME_DEFAULT;
  if(!Array.isArray(m.favoriteSpots) || !m.favoriteSpots.length) m.favoriteSpots = [...DEFAULT_FAVORITE_SPOTS];
  // Altlast: m.images war eine doppelte Kopie aller Bilder → in Kategorien überführen und leeren (spart Speicher/Sync-Volumen)
  if(m.images.length){
    const known = new Set(); Object.values(m.categorizedImages).forEach(a => (a || []).forEach(u => known.add(u)));
    const sonst = m.categorizedImages['Sonstige'] || (m.categorizedImages['Sonstige'] = []);
    m.images.forEach(u => { if(!known.has(u)){ sonst.push(u); known.add(u); } });
    m.images = [];
  }
  if(!m.catalog.Besta) m.catalog.Besta = {};
  if(!m.catalog.Besta['Tür']) m.catalog.Besta['Tür'] = { articles:[...DEFAULT_BESTA_TUEREN], sizes:['64','38','26'], colors:['Weiß','Schwarzbraun'] };
  if(!m.catalog.Besta['Deckplatte']) m.catalog.Besta['Deckplatte'] = { articles:['Deckplatte'], sizes:['180','240'], colors:['Weiß','Schwarzbraun'] };
  if(!m.catalog.Besta['Korpus Bauteil']) m.catalog.Besta['Korpus Bauteil'] = { articles:['Seite','Oben/Unten','Oben/Unten TV','Mitte','Mitte TV'], sizes:[], colors:['Weiß','Schwarzbraun'] };
}

function applyState(d){
  try{
    const delSet = new Set(d.deletedIds || state.deletedIds || []); state.deletedIds = Array.from(delSet);
    const delGrps = new Set(d.deletedGroups || state.deletedGroups || []); state.deletedGroups = Array.from(delGrps);
    state.open = Array.isArray(d.open)
      ? d.open.filter(i => i && !delSet.has(i.id) && !delGrps.has(i.group)).map(i => ({ ...i, instances: (i.instances || []).filter(x => x && !delSet.has(x.id)) }))
      : [];
    if(Array.isArray(d.sold)) state.sold = d.sold.filter(s => s && !delSet.has(s.id));
    if(Array.isArray(d.termine)) state.termine = d.termine.filter(t => t && !delSet.has(t.id));
    if(d.year) state.year = d.year;
    if(d.master && typeof d.master === 'object') state.master = { ...state.master, ...d.master };
    state.updatedAt = d.updatedAt || state.updatedAt || 0;
    ensureCatalogIntegrity(); touch();
  }catch(e){ console.error(e); }
}

function renderEverything(){
  ensureCatalogIntegrity(); touch();
  window.bestaTuerColors = {};
  window.updateMasterForm(); window.renderAllQuick(); window.render();
}

// ==================== CLOUD-SYNC (Token · Versionsprüfung · Merge · Backup) ====================
const SYNC = {
  get token(){ return localStorage.getItem('gasToken') || ''; },
  get base(){ return +localStorage.getItem('cloudBaseAt') || 0; },
  set base(v){ localStorage.setItem('cloudBaseAt', String(v || 0)); },
  get dirty(){ return localStorage.getItem('cloudDirty') === '1'; },
  set dirty(v){ localStorage.setItem('cloudDirty', v ? '1' : '0'); }
};
const gasUrl = () => (gVal('gasUrl') || localStorage.getItem('gasUrl') || '').trim();
let isCloudSaving = false, cloudSaveQueued = false, lastPullAt = 0;

function describeSyncError(e){
  const m = String((e && e.message) || e || '');
  if(m === 'auth') return 'Token falsch oder fehlt';
  if(m === 'refused-empty') return 'Server schützt vor leerem Überschreiben';
  if(m === 'busy') return 'Server ist beschäftigt – gleich nochmal';
  if(e && e.name === 'AbortError') return 'Zeitüberschreitung';
  if(/Unexpected token|JSON|<!DOCTYPE/i.test(m)) return 'Server liefert HTML statt Daten (Skript nicht autorisiert, URL falsch oder nicht neu bereitgestellt)';
  if(/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Server nicht erreichbar (offline, URL falsch oder Zugriff nicht auf „Jeder“)';
  if(/^HTTP/.test(m)) return m + ' – Bereitstellung/URL prüfen';
  return m || 'Unbekannter Fehler';
}
async function fetchJson(url, opts = {}, ms = 25000){
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try{
    const res = await fetch(url, { ...opts, signal: ac.signal });
    if(!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(t); }
}
const srvErr = r => {
  const base = String(r.error);
  if(['auth','busy','refused-empty'].includes(base)) return base;
  return base + ' [Server v' + (r.version || 'ALT – neue Version nicht bereitgestellt') + (r.step ? ', Schritt: ' + r.step : '') + ']';
};
async function pullCloud(url){
  const u = url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(SYNC.token) + '&nocache=' + Date.now();
  const d = await fetchJson(u);
  if(d && d.error) throw Object.assign(new Error(srvErr(d)), { code: d.error });
  return d.data || d.state || d;
}
function askToken(){
  const t = prompt('Cloud-Token eingeben (siehe Apps-Script → Skripteigenschaften „TOKEN“):');
  if(t === null || !t.trim()) return false;
  localStorage.setItem('gasToken', t.trim()); setVal('gasToken', t.trim()); return true;
}
window.saveGasToken = function(val){
  localStorage.setItem('gasToken', String(val || '').trim());
  toast('Cloud-Token gespeichert ✓'); window.autoSaveToCloud();
};
window.saveGasUrl = function(val){
  const url = String(val || '').trim();
  if(url) localStorage.setItem('gasUrl', url); else localStorage.removeItem('gasUrl');
  save(); toast('Cloud-URL gespeichert ✓');
};

// Zusammenführen zweier Stände (lokal gewinnt bei Konflikten, Löschmarker beider Seiten gelten)
function consolidateStacks(list, del){
  const byKey = new Map(), out = [];
  list.forEach(it => {
    const k = stackKey(it), first = byKey.get(k);
    if(!first){ byKey.set(k, it); out.push(it); return; }
    const ids = new Set(first.instances.map(i => i.id));
    it.instances.forEach(i => { if(!ids.has(i.id)){ first.instances.push(i); ids.add(i.id); } });
    del.add(it.id);
  });
  return out;
}
function mergeOpen(local, cloud, del){
  const m = new Map();
  (cloud || []).forEach(x => { if(x && x.id && !del.has(x.id)) m.set(x.id, { ...x, instances:(x.instances || []).filter(i => i && !del.has(i.id)) }); });
  (local || []).forEach(x => {
    if(!x || !x.id || del.has(x.id)) return;
    const li = (x.instances || []).filter(i => i && !del.has(i.id)), c = m.get(x.id);
    if(!c){ m.set(x.id, { ...x, instances: li }); return; }
    const ids = new Map(); c.instances.forEach(i => ids.set(i.id, i)); li.forEach(i => ids.set(i.id, i));
    m.set(x.id, { ...c, ...x, instances: [...ids.values()] });
  });
  return consolidateStacks([...m.values()], del);
}
function mergeById(local, cloud, del){
  const m = new Map();
  [...(cloud || []), ...(local || [])].forEach(x => { if(x && x.id && !del.has(x.id)) m.set(x.id, x); });
  return [...m.values()];
}
function mergeMaster(local, cloud){
  if(Array.isArray(local) || Array.isArray(cloud)){
    const out = [], seen = new Set();
    [...(Array.isArray(local) ? local : []), ...(Array.isArray(cloud) ? cloud : [])].forEach(v => {
      const k = typeof v === 'string' ? v : (v && typeof v === 'object' ? 'k:' + (v.id || v.name || JSON.stringify(v)) : String(v));
      if(!seen.has(k)){ seen.add(k); out.push(v); }
    });
    return out;
  }
  if(isObj(local) && isObj(cloud)){
    const out = { ...cloud };
    Object.keys(local).forEach(k => { out[k] = (k in cloud) ? mergeMaster(local[k], cloud[k]) : local[k]; });
    return out;
  }
  return local !== undefined ? local : cloud;
}
function mergeStates(local, cloud){
  const del = new Set([...(local.deletedIds || []), ...(cloud.deletedIds || [])]);
  const delGrps = new Set([...(local.deletedGroups || []), ...(cloud.deletedGroups || [])]);
  const open = mergeOpen(local.open, cloud.open, del).filter(i => !delGrps.has(i.group));
  return {
    open, sold: mergeById(local.sold, cloud.sold, del), termine: mergeById(local.termine, cloud.termine, del),
    master: mergeMaster(local.master || {}, cloud.master || {}), year: local.year || cloud.year || 'ALL',
    deletedIds: [...del].slice(-CONFIG.MAX_TOMBSTONES), deletedGroups: [...delGrps]
  };
}
function applyMerged(m){
  state.open = m.open; state.sold = m.sold; state.termine = m.termine; state.master = m.master;
  state.year = m.year; state.deletedIds = m.deletedIds; state.deletedGroups = m.deletedGroups;
  state.updatedAt = Date.now(); ensureCatalogIntegrity(); touch();
  persistLocal(); renderEverything();
}

window.autoSaveToCloud = async function(force = false){
  const url = gasUrl(); if(!url) return;
  if(isCloudSaving){ cloudSaveQueued = true; return; }
  isCloudSaving = true; setAutoSaveIndicator('⏳ Cloud-Sync...', 'var(--warn)');
  try{
    for(let attempt = 0; attempt < 4; attempt++){
      const snapshotAt = state.updatedAt;
      const r = await fetchJson(url, {
        method:'POST', headers:{ 'Content-Type':'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: SYNC.token, baseUpdatedAt: SYNC.base, force, data: buildCloudPayload() })
      });
      if(r.error === 'auth'){ if(attempt === 0 && askToken()) continue; throw new Error('auth'); }
      if(r.error) throw new Error(srvErr(r));
      if(r.conflict){
        await backupLocal('vor-merge');
        const cloud = await pullCloud(url);
        applyMerged(mergeStates(buildCloudPayload(), cloud));
        SYNC.base = cloud.updatedAt || r.cloudUpdatedAt || 0;
        toast('Cloud-Änderungen zusammengeführt ✓');
        continue;
      }
      if(r.ok){
        SYNC.base = r.updatedAt || Date.now();
        if(state.updatedAt === snapshotAt) SYNC.dirty = false; else cloudSaveQueued = true;
        setAutoSaveIndicator('☁️ Cloud & Lokal ✓', 'var(--success)');
        return;
      }
      throw new Error('Unerwartete Server-Antwort (alter Server-Code? Neue Version bereitstellen)');
    }
    throw new Error('Konflikt nicht lösbar');
  }catch(e){
    window.lastSyncError = describeSyncError(e);
    console.warn('Cloud-Sync Fehler:', e);
    setAutoSaveIndicator('⚠ Sync-Fehler (antippen)', 'var(--err)');
    const badge = g('autoSaveStatus');
    if(badge){ badge.title = window.lastSyncError; badge.style.cursor = 'pointer'; badge.onclick = () => alert('Cloud-Sync: ' + window.lastSyncError); }
  }finally{
    isCloudSaving = false;
    if(cloudSaveQueued){ cloudSaveQueued = false; window.autoSaveToCloud(); }
  }
};
window.saveToCloud = async function(){
  if(!gasUrl()) return toast('Bitte Script-URL in Stammdaten eintragen.');
  localStorage.setItem('gasUrl', gasUrl());
  state.updatedAt = Date.now(); SYNC.dirty = true;
  await window.autoSaveToCloud();
  if(SYNC.dirty) alert('Cloud-Upload fehlgeschlagen: ' + (window.lastSyncError || 'unbekannt') + '\n\nDeine Daten sind lokal gesichert.');
  toast(SYNC.dirty ? 'Cloud-Upload fehlgeschlagen – lokal gesichert' : `In Cloud gespeichert (${state.sold.length} Verkäufe) ✓`);
};
window.loadFromCloud = async function(silent = false, force = false){
  const url = gasUrl();
  if(!url){ if(!silent) toast('Bitte Script-URL eintragen.'); return; }
  localStorage.setItem('gasUrl', url);
  try{
    if(!silent) toast('Lade aus Cloud...');
    setAutoSaveIndicator('⏳ Lädt...', 'var(--warn)');
    const payload = await pullCloud(url);
    const cloudAt = payload.updatedAt || 0;
    if(!force){
      if(SYNC.dirty){ await window.autoSaveToCloud(); return; } // lokale Änderungen → zusammenführen statt überschreiben
      if(cloudAt && cloudAt <= SYNC.base){ setAutoSaveIndicator('☁️ Cloud & Lokal ✓', 'var(--success)'); if(!silent) toast('Bereits aktuell ✓'); return; }
      const localCount = state.open.length + state.sold.length, cloudCount = (payload.open || []).length + (payload.sold || []).length;
      if(localCount > 0 && cloudCount === 0 && (silent || !confirm('Die Cloud ist leer. Lokale Daten wirklich überschreiben?'))){ setAutoSaveIndicator('⚠ Cloud leer – nichts überschrieben', 'var(--warn)'); return; }
    }
    await backupLocal('vor-cloud-load');
    applyState(payload);
    SYNC.base = cloudAt; SYNC.dirty = false;
    save(true); renderEverything();
    setAutoSaveIndicator('☁️ Cloud & Lokal ✓', 'var(--success)');
    if(!silent) toast(`Geladen (${state.sold.length} Verkäufe) ✓`);
  }catch(e){
    if(e.code === 'auth' && !silent && askToken()) return window.loadFromCloud(silent, force);
    window.lastSyncError = describeSyncError(e); console.warn('Cloud-Laden Fehler:', e);
    setAutoSaveIndicator('⚠ Sync-Fehler (antippen)', 'var(--err)');
    const badge = g('autoSaveStatus'); if(badge){ badge.title = window.lastSyncError; badge.style.cursor = 'pointer'; badge.onclick = () => alert('Cloud-Sync: ' + window.lastSyncError); }
    if(!silent) alert('Laden fehlgeschlagen: ' + window.lastSyncError);
  }
};
function pullIfIdle(){
  if(!gasUrl() || Date.now() - lastPullAt < 30000) return;
  lastPullAt = Date.now();
  window.loadFromCloud(true);
}

// ==================== NAVIGATION / THEME ====================
window.switchPage = function(pageName){ state.page = pageName; window.render(); };
window.toggleTheme = function(){
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try{ localStorage.setItem('theme', next); }catch(e){}
};

// ==================== BILD-VERWALTUNG & UPLOAD-POOL ====================
function addImageToCategory(url, cat){
  const m = state.master;
  if(!m.categorizedImages[cat]) m.categorizedImages[cat] = [];
  if(!m.categorizedImages[cat].includes(url)) m.categorizedImages[cat].unshift(url);
  if(!m.imageCategories.includes(cat)) m.imageCategories.push(cat);
}
function getEntityImage(grp, pt, art){
  const m = state.master;
  if(grp && pt && art && isValidImage(m.articleLogos?.[`${grp}||${pt}||${art}`])) return m.articleLogos[`${grp}||${pt}||${art}`];
  if(grp && pt && !art && isValidImage(m.typeLogos?.[`${grp}||${pt}`])) return m.typeLogos[`${grp}||${pt}`];
  if(grp && !pt && !art && isValidImage(m.groupLogos?.[grp])) return m.groupLogos[grp];
  return '';
}
window.setGroupLogo = function(grp){
  imagePickCallback = url => {
    state.master.groupLogos[grp] = url; save();
    window.updateMasterForm(); window.renderAllQuick(); window.renderMaster(); window.renderOpenFilters(); window.renderSellQuick();
    toast(`Logo für Gruppe "${grp}" gespeichert ✓`);
  };
  window.openImagePicker(state.master.groupLogos?.[grp] || '', 'Sonstige');
};
window.addNewImageCategory = function(){
  const val = prompt('Name der neuen Bild-Gruppe:'); if(!val || !val.trim()) return;
  const cat = val.trim();
  if(!state.master.imageCategories.includes(cat)){
    state.master.imageCategories.push(cat);
    if(!state.master.categorizedImages[cat]) state.master.categorizedImages[cat] = [];
    save(); window.renderMasterImageSection(); window.renderImagePickerCategories(); toast(`Gruppe "${cat}" angelegt ✓`);
  }
};
window.openImagePicker = function(currentUrl = '', preferredCategory = ''){
  const m = g('imagePickerModal'); if(!m) return;
  activeImageCategoryFilter = preferredCategory || 'Alle';
  window.renderImagePickerCategories(); window.renderImagePickerGrid(currentUrl);
  m.classList.add('show'); m.style.display = 'flex';
};
window.closeImagePicker = function(){ const m = g('imagePickerModal'); if(m){ m.classList.remove('show'); m.style.display = 'none'; } };
window.selectPoolImage = function(url){ if(imagePickCallback) imagePickCallback(url); window.closeImagePicker(); };
window.renderImagePickerCategories = function(){
  const cCont = g('imagePickerCategoryChips'), sEl = g('modalUploadTargetCat');
  const cats = state.master.imageCategories || DEFAULT_IMAGE_CATEGORIES;
  if(cCont) cCont.innerHTML = ['Alle', ...cats].map(c => `<span class="chip ${c === activeImageCategoryFilter ? 'active' : ''}" onclick="window.setImagePickerFilter(${J(c)})">${esc(c)}</span>`).join('');
  if(sEl) sEl.innerHTML = cats.map(c => `<option value="${esc(c)}" ${c === activeImageCategoryFilter ? 'selected' : ''}>Zu: ${esc(c)}</option>`).join('');
};
window.setImagePickerFilter = function(cat){ activeImageCategoryFilter = cat; window.renderImagePickerCategories(); window.renderImagePickerGrid(); };
window.renderImagePickerGrid = function(currentUrl = ''){
  const l = g('imagePickerList'); if(!l) return;
  const cats = state.master.categorizedImages || {};
  let imgs;
  if(activeImageCategoryFilter === 'Alle'){
    const set = new Set(); Object.values(cats).forEach(arr => (arr || []).forEach(u => set.add(u)));
    imgs = Array.from(set).filter(isValidImage);
  } else imgs = (cats[activeImageCategoryFilter] || []).filter(isValidImage);
  if(!imgs.length){ l.innerHTML = '<div class="empty" style="grid-column:1/-1;">Keine Bilder in dieser Gruppe vorhanden. Lade oben ein neues Bild hoch!</div>'; return; }
  window.__pickImgs = imgs; // Bilder per Index referenzieren statt riesige Data-URLs ins HTML zu schreiben
  l.innerHTML = imgs.map((u, i) => `<div class="img-pick-item" style="border-color:${u === currentUrl ? 'var(--primary)' : 'var(--border)'};" onclick="window.selectPoolImage(window.__pickImgs[${i}])"><img src="${esc(u)}" loading="lazy" alt=""></div>`).join('');
};
window.handleSingleModalUpload = function(file){
  if(!file) return;
  const cat = gVal('modalUploadTargetCat') || (activeImageCategoryFilter !== 'Alle' ? activeImageCategoryFilter : 'Sonstige');
  compressImage(file, u => {
    addImageToCategory(u, cat); save(); toast(`Bild zu "${cat}" hinzugefügt ✓`);
    if(imagePickCallback){ imagePickCallback(u); window.closeImagePicker(); } else window.renderImagePickerGrid(u);
    window.renderMasterImageSection();
  });
};
window.handleMasterDirectUpload = function(file){
  if(!file) return;
  const cat = gVal('masterUploadTargetCat') || 'Sonstige';
  compressImage(file, u => { addImageToCategory(u, cat); save(); toast(`Bild direkt zu "${cat}" hochgeladen ✓`); window.renderMasterImageSection(); });
};
window.setArticleLogo = function(grp, typ, art){
  imagePickCallback = url => { state.master.articleLogos[`${grp}||${typ}||${art}`] = url; save(); window.renderBestaManager(); window.renderOpen(); toast(`Bild für "${art}" gespeichert ✓`); };
  window.openImagePicker(getEntityImage(grp, typ, art), 'Türen Bilder');
};
window.setBestaKorpusImage = function(modelName){
  imagePickCallback = url => { state.master.articleLogos[`Besta||Korpus||${modelName}`] = url; save(); window.renderBestaManager(); toast(`Bild für Korpus "${modelName}" gespeichert ✓`); };
  window.openImagePicker(getEntityImage('Besta', 'Korpus', modelName), 'Korpus Bilder');
};
window.uploadColorSwatch = function(colorName){
  const n = norm(colorName);
  imagePickCallback = url => { state.master.colorImages[n] = url; save(); window.renderBestaManager(); toast('Farbmuster gespeichert ✓'); };
  window.openImagePicker(state.master.colorImages?.[n] || '', 'Farbbilder');
};
window.openSellSetImgPicker = function(){
  imagePickCallback = url => {
    const v = g('sellSetImgValue'), p = g('sellSetImgPreview'), l = g('sellSetImgLabel');
    if(v) v.value = url;
    if(p) p.innerHTML = url ? `<img src="${esc(url)}" style="width:36px;height:36px;object-fit:cover;border-radius:6px;" alt="">` : '🖼';
    if(l) l.textContent = url ? 'Set-Bild gewählt ✓' : 'Set-Bild wählen…';
  };
  window.openImagePicker(gVal('sellSetImgValue'), 'Set Bilder');
};
let activeMasterCatView = 'Türen Bilder';
window.renderMasterImageSection = function(){
  const bCont = g('masterImageCategoriesBar'), gCont = g('masterImagesGrid'), uSel = g('masterUploadTargetCat');
  const cats = state.master.imageCategories || DEFAULT_IMAGE_CATEGORIES;
  if(!cats.includes(activeMasterCatView)) activeMasterCatView = cats[0] || 'Türen Bilder';
  if(bCont) bCont.innerHTML = cats.map(c => `<span class="chip ${c === activeMasterCatView ? 'active' : ''}" onclick="window.switchMasterCatView(${J(c)})">${esc(c)}</span>`).join('');
  if(uSel) uSel.innerHTML = cats.map(c => `<option value="${esc(c)}" ${c === activeMasterCatView ? 'selected' : ''}>${esc(c)}</option>`).join('');
  if(gCont){
    const imgs = (state.master.categorizedImages?.[activeMasterCatView] || []);
    const valid = imgs.map((u, idx) => ({ u, idx })).filter(x => isValidImage(x.u));
    gCont.innerHTML = valid.length
      ? valid.map(x => `<div class="img-pick-item" style="position:relative;"><img src="${esc(x.u)}" alt=""><button type="button" class="btn btn-danger" style="position:absolute; top:4px; right:4px; padding:2px 5px; font-size:10px;" onclick="window.deleteImageFromCategory(${J(activeMasterCatView)}, ${x.idx})">✕</button></div>`).join('')
      : `<div class="empty" style="grid-column:1/-1;">Keine Bilder in "${esc(activeMasterCatView)}".</div>`;
  }
};
window.switchMasterCatView = function(cat){ activeMasterCatView = cat; window.renderMasterImageSection(); };
window.deleteImageFromCategory = function(cat, idx){
  if(!confirm('Bild aus dieser Gruppe entfernen?')) return;
  state.master.categorizedImages[cat].splice(idx, 1);
  save(); window.renderMasterImageSection(); toast('Bild entfernt ✓');
};

// ==================== BESTA: BESTANDS-OPERATIONEN ====================
function addBestaInst(p, s, c, q, ek = 0, ps = false, def = ''){
  const pl = { group:'Besta', productType:'Korpus Bauteil', article:p, size:s, color:c, defect:def, purchasePrice:ek, profitshare:ps, entryDate:today() };
  const k = stackKey(pl);
  let ex = state.open.find(x => x && stackKey(x) === k);
  if(!ex){ ex = { id: uid(), ...pl, instances: [] }; state.open.unshift(ex); }
  for(let i = 0; i < q; i++) ex.instances.push({ id: uid(), purchasePrice: ek, profitshare: ps, entryDate: today(), defect: def });
  touch();
}
// Entfernt die ÄLTESTEN Bauteile zuerst (passt zur EK-Berechnung im Warenkorb)
function remBestaInst(p, s, c, q){
  const cl = norm(c), art = norm(p); let remaining = q;
  for(const x of state.open){
    if(remaining <= 0) break;
    if(x && norm(x.group) === 'besta' && norm(x.productType).includes('bauteil') && norm(x.article) === art && String(x.size || '').trim() === String(s).trim() && norm(x.color) === cl && x.instances){
      while(x.instances.length && remaining > 0){ tomb(x.instances.shift().id); remaining--; }
    }
  }
  touch();
}
const bomTotalParts = bom => Object.values(bom).reduce((s, d) => s + d.q, 0);

window.increaseBestaKorpus = function(model, color){
  const c = color || window.bestaGlobalKorpusColor || 'Weiß', bom = BESTA_BOM[model]; if(!bom) return;
  const totalEk = window.getBestaKorpusDefaultEk(model), parts = bomTotalParts(bom);
  const pieceEk = parts > 0 ? +(totalEk / parts).toFixed(2) : 0;
  for(const [p, d] of Object.entries(bom)) addBestaInst(p, d.s, c, d.q, pieceEk, false, '');
  save(); window.renderBestaManager(); window.renderOpen();
  toast(`+1 ${model} (${c}) aufgebaut · EK: ${euro(totalEk)} ✓`);
};
window.reduceBestaKorpus = function(model, color){
  const c = color || window.bestaGlobalKorpusColor || 'Weiß';
  if(getBestaPoss(model, c) <= 0) return toast(`Kein ${model} (${c}) vorhanden.`);
  const bom = BESTA_BOM[model]; if(!bom) return;
  for(const [p, d] of Object.entries(bom)) remBestaInst(p, d.s, c, d.q);
  save(); window.renderBestaManager(); window.renderOpen(); toast(`−1 ${model} (${c}) abgebaut ✓`);
};
window.deleteBestaTuerColor = function(art, color){
  if(!confirm(`Farbe "${color}" bei "${art}" wirklich entfernen?`)) return;
  const cl = norm(color), bCat = state.master?.catalog?.Besta?.['Tür'];
  if(bCat){
    if(!bCat.articleData) bCat.articleData = {};
    const base = bCat.articleData[art] || { sizes:['64','38','26'], colors:[...(bCat.colors || ['Weiß','Schwarzbraun'])] };
    base.colors = (base.colors || []).filter(c => norm(c) !== cl);
    bCat.articleData[art] = base;
  }
  state.open.forEach(i => {
    if(i && norm(i.group) === 'besta' && norm(i.productType).includes('tür') && i.article === art && norm(i.color) === cl){
      tomb(i.id); (i.instances || []).forEach(x => tomb(x.id));
    }
  });
  state.open = state.open.filter(i => !(i && norm(i.group) === 'besta' && norm(i.productType).includes('tür') && i.article === art && norm(i.color) === cl));
  if(window.bestaTuerColors[art] === color) delete window.bestaTuerColors[art];
  save(); window.renderBestaManager(); window.renderOpen(); toast('Farbe entfernt ✓');
};
window.changeBestaTuerQty = function(art, sz, c, d){
  const col = c || 'Weiß', artN = norm(art), szN = digits(sz), colN = norm(col);
  const matches = state.open.filter(x => x && norm(x.group) === 'besta' && /tür|tuer/.test(norm(x.productType)) && norm(x.article) === artN && digits(x.size) === szN && norm(x.color || 'Weiß') === colN);
  if(d > 0){
    const ek = window.getBestaTuerDefaultEk(art, sz), inst = { id: uid(), purchasePrice: ek, profitshare: false, entryDate: today() };
    if(matches.length){
      if(!Array.isArray(matches[0].instances)) matches[0].instances = [];
      matches[0].instances.push(inst);
      for(let i = 1; i < matches.length; i++){ // doppelte Stacks zusammenlegen
        if(matches[i].instances?.length){ matches[0].instances.push(...matches[i].instances); matches[i].instances = []; }
      }
    } else {
      state.open.unshift({ id: uid(), group:'Besta', productType:'Tür', article:art, size:String(sz).trim(), color:col, purchasePrice:ek, profitshare:false, instances:[inst] });
    }
    toast(`+1 ${art} (${col}, Gr. ${sz}) · EK: ${euro(ek)} ✓`);
  } else if(d < 0){
    const target = matches.find(m => m.instances?.length);
    if(target){ tomb(target.instances.pop().id); toast(`-1 ${art} (${col}, Gr. ${sz})`); }
  }
  save(); window.renderBestaManager(); window.renderOpen();
};
window.updateDoorOVP = function(art, sz, val){
  const key = `${art}_${sz}`, n = num(val);
  if(n > 0) state.master.doorOVP[key] = n; else delete state.master.doorOVP[key];
  save();
};
window.onOvpFocus = function(el){ el.value = el.value.replace(/\s*€/g, '').trim(); el.select(); };
window.onOvpBlur = function(art, sz, el){
  window.updateDoorOVP(art, sz, el.value);
  const val = state.master?.doorOVP?.[`${art}_${sz}`];
  el.value = val ? `${val % 1 === 0 ? val : val.toFixed(2).replace('.', ',')} €` : '';
};
window.toggleBestaKorpusPs = function(){
  const btn = g('bestaQuickPsBtn'), val = g('bestaQuickPs'); if(!btn || !val) return;
  const isPs = val.value === 'true'; val.value = isPs ? 'false' : 'true';
  btn.classList.toggle('active', !isPs); btn.textContent = !isPs ? '🤝 PS: An' : '🤝 PS: Aus';
};
window.addBestaKorpusDirect = function(){
  const m = gVal('bestaQuickModel'), q = Math.max(1, parseInt(gVal('bestaQuickQty')) || 1);
  const c = window.bestaGlobalKorpusColor || 'Weiß', totalEk = num(gVal('bestaQuickPrice')), isPs = gVal('bestaQuickPs') === 'true';
  if(!m) return toast('Bitte Modell wählen.');
  const bom = BESTA_BOM[m]; if(!bom) return;
  const parts = bomTotalParts(bom), pieceEk = parts > 0 ? totalEk / parts : 0;
  for(const [p, d] of Object.entries(bom)) addBestaInst(p, d.s, c, d.q * q, pieceEk, isPs, '');
  save(); window.renderBestaManager(); window.renderOpen();
  toast(`${q}x ${m} (${c}) erfasst ✓`); setVal('bestaQuickPrice', '0');
};
window.changeBestaBauteilQty = function(p, s, d){
  const c = window.bestaGlobalKorpusColor || 'Weiß';
  if(d > 0){ const ek = window.getBestaBauteilDefaultEk(p, s); addBestaInst(p, s, c, 1, ek, false, ''); toast(`+1 ${p} (${s}) · EK: ${euro(ek)}`); }
  else { remBestaInst(p, s, c, 1); toast(`-1 ${p} (${s})`); }
  save(); window.renderBestaManager(); window.renderOpen();
};
window.toggleBestaHideZero = function(){
  window.bestaHideZero = !window.bestaHideZero;
  const tr = g('bestaHideZeroBtn'), kn = g('bestaHideZeroKnob');
  if(tr) tr.style.background = window.bestaHideZero ? 'var(--primary)' : 'var(--surface2)';
  if(kn) kn.style.left = window.bestaHideZero ? '22px' : '2px';
  window.renderBestaManager();
};
window.setBestaTab = function(tab){
  window.bestaActiveTab = tab;
  const bt = g('btn-besta-tueren'), bk = g('btn-besta-korpus'), vt = g('besta-tueren-view'), vk = g('besta-korpus-view');
  if(bt) bt.className = tab === 'tueren' ? 'btn btn-primary' : 'btn btn-ghost';
  if(bk) bk.className = tab === 'korpus' ? 'btn btn-primary' : 'btn btn-ghost';
  if(vt) vt.style.display = tab === 'tueren' ? 'block' : 'none';
  if(vk) vk.style.display = tab === 'korpus' ? 'block' : 'none';
  window.renderBestaManager();
};
window.onBestaTuerColorSelect = function(a, c){ window.bestaTuerColors[a] = c; window.renderBestaManager(); };
window.addBestaModel = function(){
  const v = prompt('Tür-Artikelname:'); if(!v || !v.trim()) return; const m = v.trim();
  const t = state.master.catalog.Besta['Tür'];
  if(!t.articles.includes(m)){ t.articles.push(m); t.articles.sort(sortKeys); save(); window.renderBestaManager(); toast('Hinzugefügt ✓'); }
};
window.addBestaColorToArticle = function(a){
  const v = prompt(`Neue Farbe für ${a}:`); if(!v || !v.trim()) return; const c = v.trim();
  const t = state.master.catalog.Besta['Tür']; if(!t.articleData) t.articleData = {};
  if(!t.articleData[a]) t.articleData[a] = { sizes:['64','38','26'], colors:['Weiß','Schwarzbraun'] };
  if(!t.articleData[a].colors.includes(c)){ t.articleData[a].colors.push(c); t.articleData[a].colors.sort(sortKeys); window.bestaTuerColors[a] = c; save(); window.renderBestaManager(); toast('Farbe hinzugefügt ✓'); }
};
window.addBestaKorpusColor = function(){
  const v = prompt('Neue Korpus-Farbe:'); if(!v || !v.trim()) return; const c = v.trim();
  const kb = state.master.catalog.Besta['Korpus Bauteil'];
  if(!kb.colors.includes(c)){ kb.colors.push(c); kb.colors.sort(sortKeys); window.bestaGlobalKorpusColor = c; save(); window.renderBestaManager(); toast('Farbe hinzugefügt ✓'); }
};
window.onBestaKorpusColorChange = function(c){ window.bestaGlobalKorpusColor = c; window.renderBestaManager(); };

// ==================== BESTA: MANAGER-RENDERING ====================
const fmtOvp = v => v ? `${v % 1 === 0 ? v : v.toFixed(2).replace('.', ',')} €` : '';

function renderBestaTueren(){
  const tt = g('bestaTuerenTable'); if(!tt) return;
  const bCat = state.master?.catalog?.Besta || {}, ovpMap = state.master?.doorOVP || {};
  const defaultDoorColors = bCat['Tür']?.colors || ['Weiß','Schwarzbraun'], allSzs = ['64','38','26'];
  const dArts = new Set(DEFAULT_BESTA_TUEREN), dc = {};
  (bCat['Tür']?.articles || []).forEach(a => dArts.add(a));
  state.open.forEach(i => {
    if(i && norm(i.group) === 'besta' && norm(i.productType).includes('tür') && i.article){
      dArts.add(i.article); (dc[i.article] = dc[i.article] || new Set());
      if(i.color) dc[i.article].add(i.color);
    }
  });
  dArts.forEach(a => {
    const set = dc[a] || (dc[a] = new Set());
    const artColors = bCat['Tür']?.articleData?.[a]?.colors;
    (Array.isArray(artColors) ? artColors : defaultDoorColors).forEach(c => set.add(c));
  });
  const sArts = Array.from(dArts).sort(sortKeys);
  const totalFor = (art, c) => allSzs.reduce((s, sz) => s + getTuerQty(art, sz, c), 0);
  let visSzs = [...allSzs];
  if(window.bestaHideZero) visSzs = allSzs.filter(sz => sArts.some(art => Array.from(dc[art]).some(col => getTuerQty(art, sz, col) > 0)));

  const th = '<thead><tr><th style="width:70px;">Bild</th><th style="text-align:left;">Name <button type="button" class="btn-icon-subtle" style="padding:0; color:var(--primary); font-size:14px;" onclick="window.addBestaModel()">✚</button></th><th style="text-align:left;">Farbe</th>'
    + visSzs.map(s => `<th>Gr. ${esc(s)}<br><span style="font-size:9px;color:var(--muted);font-weight:normal;">EK / Bestand / OVP</span></th>`).join('') + '</tr></thead>';
  let tb = '', rowIdx = 0;
  sArts.forEach(art => {
    const ac = Array.from(dc[art]).sort(sortKeys);
    let sel = window.bestaTuerColors[art];
    if(!sel || totalFor(art, sel) === 0){
      sel = ac.find(c => totalFor(art, c) > 0) || sel || ac[0] || 'Weiß';
      window.bestaTuerColors[art] = sel;
    }
    const totalAll = ac.reduce((s, c) => s + totalFor(art, c), 0);
    if(window.bestaHideZero && totalAll === 0) return;
    const al = getEntityImage('Besta', 'Tür', art);
    const imH = al
      ? `<img src="${esc(al)}" class="tuer-thumb-img" onclick="window.setArticleLogo('Besta','Tür',${J(art)})" title="Bild ändern" alt="">`
      : `<div class="tuer-thumb-placeholder" onclick="window.setArticleLogo('Besta','Tür',${J(art)})" title="Bild auswählen">📷</div>`;
    const cChips = ac.map(c => {
      const hasLogo = Boolean(state.master?.colorImages?.[norm(c)]), colorTotal = totalFor(art, c);
      const countLabel = colorTotal > 0 ? ` <b style="color:var(--primary);">(${colorTotal})</b>` : '';
      return `<div class="color-dot-btn ${c === sel ? 'active' : ''} ${hasLogo ? 'has-logo' : ''}" onclick="window.onBestaTuerColorSelect(${J(art)},${J(c)})"><span class="color-swatch-circle" style="${getColorStyle(c)}" title="${esc(c)}"></span>${hasLogo ? (colorTotal > 0 ? `<span><b>${colorTotal}</b></span>` : '') : `<span>${esc(c)}${countLabel}</span>`}<span class="color-btn-actions"><span class="color-btn-del" title="Farbe löschen" onclick="event.stopPropagation(); window.deleteBestaTuerColor(${J(art)},${J(c)})">✕</span><span class="color-btn-img" title="Muster wählen" onclick="event.stopPropagation(); window.uploadColorSwatch(${J(c)})">🖼</span></span></div>`;
    }).join('') + `<span class="chip" style="cursor:pointer; border-style:dashed;" onclick="window.addBestaColorToArticle(${J(art)})">✚</span>`;
    const qC = visSzs.map(s => {
      const qty = getTuerQty(art, s, sel), defaultEk = window.getBestaTuerDefaultEk(art, s);
      return `<td style="white-space:nowrap;"><div style="display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px;">
        <div class="ek-above-wrap"><span>EK</span><input type="number" step="0.5" class="ek-mini-input" value="${esc(defaultEk)}" onchange="window.setBestaTuerDefaultEk(${J(art)},${J(s)}, this.value)" title="Einkaufspreis bei + (Standard: 5€ für 64, 3€ für 38 & 26)"><span>€</span></div>
        <div style="display:flex; align-items:center; justify-content:center; gap:6px;">
          <div class="qty-ctrl ${qty === 0 ? 'is-zero' : ''}"><button type="button" onclick="window.changeBestaTuerQty(${J(art)},${J(s)},${J(sel)},-1)">-</button><span>${qty}</span><button type="button" onclick="window.changeBestaTuerQty(${J(art)},${J(s)},${J(sel)},1)">+</button></div>
          <input type="text" inputmode="decimal" class="ovp-input" placeholder="OVP €" value="${esc(fmtOvp(ovpMap[`${art}_${s}`]))}" onfocus="window.onOvpFocus(this)" onblur="window.onOvpBlur(${J(art)},${J(s)},this)" onkeydown="if(event.key==='Enter') this.blur();" title="OVP Neupreis">
        </div></div></td>`;
    }).join('');
    const trBg = (rowIdx++ % 2 === 0) ? 'background:var(--surface2);' : 'background:transparent;';
    tb += `<tr style="${trBg}" class="${totalAll === 0 ? 'is-zero' : ''}"><td>${imH}</td><td style="font-weight:800; font-size:1.15rem; text-align:left;">${esc(art)}</td><td style="text-align:left;"><div class="chips" style="gap:4px;">${cChips}</div></td>${qC}</tr>`;
  });
  tt.innerHTML = th + '<tbody>' + (tb || '<tr><td colspan="6" class="empty">Alle Türen 0.</td></tr>') + '</tbody>';
}

function renderBestaKorpus(){
  const kt = g('bestaKorpusTable'), bc = g('bestaBauteileContainer'); if(!kt || !bc) return;
  const bCat = state.master?.catalog?.Besta || {}, gc = new Set(['Weiß', 'Schwarzbraun']);
  state.open.forEach(i => { if(i && norm(i.group) === 'besta' && norm(i.productType).includes('bauteil') && i.color) gc.add(i.color); });
  (bCat['Korpus Bauteil']?.colors || []).forEach(c => gc.add(c));
  const gCA = Array.from(gc).sort(sortKeys), gcol = () => window.bestaGlobalKorpusColor;
  if(!gCA.includes(gcol())) window.bestaGlobalKorpusColor = gCA[0] || 'Weiß';

  const topBar = g('bestaKorpusTopBar');
  if(topBar){
    const prevModel = gVal('bestaQuickModel');
    const mOpts = Object.keys(BESTA_KORPUS_MODELS).map(m => `<option value="${esc(m)}">${esc(m)} (${esc(BESTA_KORPUS_MODELS[m].dim)})</option>`).join('');
    const colorPills = gCA.map(c => `<div class="color-dot-btn ${c === gcol() ? 'active' : ''}" onclick="window.onBestaKorpusColorChange(${J(c)})"><span class="color-swatch-circle" style="${getColorStyle(c)}"></span><b>${esc(c)}</b></div>`).join('');
    topBar.innerHTML = `<div style="display:flex; align-items:center; gap:8px; margin-bottom:12px; flex-wrap:wrap;"><span style="font-size:12px; font-weight:800; color:var(--muted); text-transform:uppercase;">Aktive Korpus-Farbe:</span>${colorPills}<button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.addBestaKorpusColor()">✚ Neue Farbe</button></div><div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><div style="display:flex; align-items:center; gap:4px;"><span style="font-weight:800; font-size:12px; color:var(--text); white-space:nowrap;">Modell:</span><select id="bestaQuickModel" class="select" style="min-width:180px; padding:6px; font-size:12px;">${mOpts}</select></div><div style="display:flex; align-items:center; gap:4px;"><span style="font-weight:800; font-size:12px; color:var(--text); white-space:nowrap;">Anzahl:</span><input type="number" id="bestaQuickQty" class="input" style="width:50px; padding:6px; text-align:center; font-size:12px;" min="1" value="1"></div><div style="display:flex; align-items:center; gap:4px;"><span style="font-weight:800; font-size:12px; color:var(--text); white-space:nowrap;">EK (€):</span><input type="number" step="0.01" id="bestaQuickPrice" class="input" style="width:70px; padding:6px; font-size:12px;" placeholder="0.00" value="0"></div><span id="bestaQuickPsBtn" class="ps-badge-btn" style="padding:4px 10px; font-size:11px;" onclick="window.toggleBestaKorpusPs()">🤝 PS: Aus</span><input type="hidden" id="bestaQuickPs" value="false"><button type="button" class="btn btn-primary" style="width:auto; min-height:32px; padding:4px 12px; font-size:12px; font-weight:700; white-space:nowrap; margin-left:auto;" onclick="window.addBestaKorpusDirect()">✚ Einpflegen</button></div>`;
    if(prevModel) setVal('bestaQuickModel', prevModel); // Auswahl bleibt beim Neuzeichnen erhalten
  }

  const col = gcol();
  const kth = `<thead><tr><th style="width:70px;">Bild</th><th style="text-align:left;">Modell & Maße</th><th style="text-align:center;">EK / Baubar (${esc(col)})</th><th style="text-align:right;">Status</th></tr></thead>`;
  let ktb = '', kRowIdx = 0;
  Object.keys(BESTA_KORPUS_MODELS).forEach(m => {
    const def = BESTA_KORPUS_MODELS[m], poss = getBestaPoss(m, col);
    if(window.bestaHideZero && poss === 0) return;
    const al = getEntityImage('Besta', 'Korpus', m);
    const imH = al
      ? `<img src="${esc(al)}" class="tuer-thumb-img" onclick="window.setBestaKorpusImage(${J(m)})" title="Bild ändern / uploaden" alt="">`
      : `<div class="tuer-thumb-placeholder" onclick="window.setBestaKorpusImage(${J(m)})" title="Bild auswählen / hochladen">🗄</div>`;
    const trBg = (kRowIdx++ % 2 === 0) ? 'background:var(--surface2);' : 'background:transparent;';
    ktb += `<tr style="${trBg}" class="${poss === 0 ? 'is-zero' : ''}"><td>${imH}</td>
      <td style="text-align:left;"><div style="font-weight:800; font-size:1.15rem; color:var(--text);">${esc(m)}</div><div style="font-size:var(--text-xs); color:var(--muted);">${esc(def.dim)} cm</div></td>
      <td style="text-align:center;"><div style="display:flex; flex-direction:column; align-items:center; justify-content:center; gap:3px;">
        <div class="ek-above-wrap"><span>EK</span><input type="number" step="1" class="ek-mini-input" value="${esc(window.getBestaKorpusDefaultEk(m))}" onchange="window.setBestaKorpusDefaultEk(${J(m)}, this.value)" title="Gesamt-EK bei Aufbau (+)"><span>€</span></div>
        <div class="qty-ctrl ${poss === 0 ? 'is-zero' : ''}"><button type="button" onclick="window.reduceBestaKorpus(${J(m)}, ${J(col)})" title="1x abbauen">−</button><span style="min-width:32px;">${poss}</span><button type="button" onclick="window.increaseBestaKorpus(${J(m)}, ${J(col)})" title="1x aufbauen">+</button></div>
      </div></td>
      <td style="text-align:right;"><span style="font-size:var(--text-xs); color:${poss > 0 ? 'var(--success)' : 'var(--muted)'}; font-weight:700;">${poss > 0 ? '✓ Vorrätig' : '– Unvollständig'}</span></td></tr>`;
  });
  kt.innerHTML = kth + `<tbody>${ktb || '<tr><td colspan="4" class="empty">Aus den vorhandenen Einzelteilen ist aktuell kein vollständiger Korpus baubar.</td></tr>'}</tbody>`;

  const psz = { 'Seite':['193','128','64','64s','38','38s'], 'Oben/Unten':['180','120','120s','60','60s'], 'Oben/Unten TV':['180','120'], 'Mitte':['64','64s','38','38s'], 'Mitte TV':['64','38'] };
  let bHtml = '';
  Object.keys(psz).forEach(p => {
    let inner = '';
    psz[p].forEach(sz => {
      const cnt = getBestaComp(p, sz, col);
      if(window.bestaHideZero && cnt === 0) return;
      inner += `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;background:var(--bg);padding:4px 8px;border-radius:6px;border:1px solid var(--border);" class="${cnt === 0 ? 'is-zero' : ''}">
        <div style="display:flex;justify-content:space-between;width:100%;align-items:center;gap:6px;"><span style="font-size:11px;font-weight:700;color:var(--muted);">Gr. ${esc(sz)}</span>
        <div class="ek-above-wrap" style="margin-bottom:0;"><span>EK</span><input type="number" step="0.5" class="ek-mini-input" style="width:38px;" value="${esc(window.getBestaBauteilDefaultEk(p, sz))}" onchange="window.setBestaBauteilDefaultEk(${J(p)},${J(sz)}, this.value)"><span>€</span></div></div>
        <div class="qty-ctrl"><button type="button" onclick="window.changeBestaBauteilQty(${J(p)},${J(sz)},-1)">-</button><span>${cnt}</span><button type="button" onclick="window.changeBestaBauteilQty(${J(p)},${J(sz)},1)">+</button></div></div>`;
    });
    bHtml += `<div style="margin-bottom:12px;background:var(--surface2);padding:10px;border-radius:8px;border:1px solid var(--border);"><div style="font-weight:800;color:var(--text);margin-bottom:8px;font-size:13px;text-transform:uppercase;">${esc(p)} (${esc(col)})</div><div style="display:flex;gap:10px;flex-wrap:wrap;">${inner || '<div class="muted" style="font-size:12px;">Keine Bestände in dieser Farbe vorhanden.</div>'}</div></div>`;
  });
  bHtml += plateSectionHtml(col);
  bc.innerHTML = bHtml;
}
window.renderBestaManager = function(){
  try{
    if(window.bestaActiveTab === 'tueren') renderBestaTueren();
    if(window.bestaActiveTab === 'korpus') renderBestaKorpus();
  }catch(err){ console.error(err); }
};

// ==================== FORMULAR „NEU" ====================
window.renderAllQuick = function(){
  try{
    const gv = gVal('group'), pv = gVal('productType'), av = gVal('article');
    const cat = state.master.catalog || {};
    const show = (id, on) => { const el = g(id); if(el) el.style.display = on ? 'grid' : 'none'; };
    show('field-productType', gv); show('field-article', gv && pv);
    const ag = new Set(Object.keys(cat)); state.open.forEach(i => { if(i.group) ag.add(i.group); });
    renderQChips('group', Array.from(ag).sort(sortKeys), gv);
    const at = new Set(); if(gv && cat[gv]) Object.keys(cat[gv]).forEach(t => at.add(t));
    state.open.forEach(i => { if(i.group === gv && i.productType) at.add(i.productType); });
    renderQChips('productType', Array.from(at).sort(sortKeys), pv);
    const aa = new Set(); (cat[gv]?.[pv]?.articles || []).forEach(a => aa.add(a));
    state.open.forEach(i => { if(i.group === gv && i.productType === pv && i.article) aa.add(i.article); });
    renderQChips('article', Array.from(aa).sort(sortKeys), av);
    const na = aa.size > 0, ssc = gv && pv && (!na || av);
    show('field-size-color', ssc);
    const sz = new Set(), cl = new Set();
    if(ssc){
      const tg = cat[gv]?.[pv] || {};
      if(na && av){ (tg.articleData?.[av]?.sizes || []).forEach(s => sz.add(s)); (tg.articleData?.[av]?.colors || []).forEach(c => cl.add(c)); }
      else if(!na){ (tg.sizes || []).forEach(s => sz.add(s)); (tg.colors || []).forEach(c => cl.add(c)); }
      state.open.forEach(i => { if(i.group === gv && i.productType === pv && (!na || i.article === av)){ if(i.size) sz.add(i.size); if(i.color) cl.add(i.color); } });
    }
    renderQChips('size', Array.from(sz).sort(sortKeys), gVal('size')); renderQChips('color', Array.from(cl).sort(sortKeys), gVal('color'));
  }catch(e){ console.error(e); }
};
function renderQChips(id, vals, sel){
  const sEl = g(id); if(sEl){ fillSel(sEl, vals, ''); sEl.value = sel || ''; }
  const cont = g(`qb-${id}`); if(!cont) return;
  const lvl = id === 'group' ? 'grp' : (id === 'productType' ? 'typ' : (id === 'article' ? 'art' : 'var'));
  cont.innerHTML = (vals || []).map(v => {
    const logo = id === 'group' && isValidImage(state.master.groupLogos?.[v]) ? `<img src="${esc(state.master.groupLogos[v])}" class="grp-logo-thumb" alt="">` : '';
    return `<div class="qb-chip lvl-${lvl} ${v === sel ? 'active' : ''}" onclick="window.selectFormChip(${J(id)}, ${J(v)})">${logo}<span>${esc(v)}</span></div>`;
  }).join('') + `<div class="qb-chip qb-add" onclick="window.promptAddNewChip(${J(id)})" style="cursor:pointer; border-style:dashed; color:var(--primary); font-weight:bold;"><span>✚ Neu</span></div>`;
}
window.selectFormChip = function(id, val){
  const el = g(id); if(!el) return;
  el.value = (el.value === val) ? '' : val;
  const resets = { group:['productType','article','size','color'], productType:['article','size','color'], article:['size','color'] };
  (resets[id] || []).forEach(x => setVal(x, ''));
  window.renderAllQuick();
};
window.promptAddNewChip = function(type){
  const cat = state.master.catalog;
  const ensureType = (grp, typ) => { if(!cat[grp]) cat[grp] = {}; if(!cat[grp][typ]) cat[grp][typ] = { articles:[], sizes:[], colors:[] }; return cat[grp][typ]; };
  if(type === 'group'){
    const val = prompt('Neue Gruppe:'); if(!val || !val.trim()) return;
    const v = val.trim(); if(!cat[v]) cat[v] = {};
    save(); setVal('group', v); window.renderAllQuick(); toast(`Gruppe "${v}" hinzugefügt`);
  } else if(type === 'productType'){
    const grp = gVal('group'); if(!grp) return toast('Bitte zuerst Gruppe wählen.');
    const val = prompt(`Neuer Produkttyp für "${grp}":`); if(!val || !val.trim()) return;
    ensureType(grp, val.trim()); save(); setVal('productType', val.trim()); window.renderAllQuick(); toast(`Produkttyp "${val.trim()}" hinzugefügt`);
  } else if(type === 'article'){
    const grp = gVal('group'), typ = gVal('productType'); if(!grp || !typ) return toast('Bitte Gruppe & Typ wählen.');
    const val = prompt('Neuer Artikelname:'); if(!val || !val.trim()) return;
    const t = ensureType(grp, typ), v = val.trim(); if(!t.articles) t.articles = [];
    if(!t.articles.includes(v)){ t.articles.push(v); t.articles.sort(sortKeys); }
    save(); setVal('article', v); window.renderAllQuick(); toast(`Artikel "${v}" hinzugefügt`);
  } else if(type === 'size' || type === 'color'){
    const grp = gVal('group'), typ = gVal('productType'), art = gVal('article'); if(!grp || !typ) return toast('Bitte Gruppe & Typ wählen.');
    const val = prompt(`Neuer Wert für ${type === 'size' ? 'Größe (z.B. 60x60)' : 'Farbe (z.B. Weiß)'}:`); if(!val || !val.trim()) return;
    const v = val.trim(); let target = ensureType(grp, typ);
    if(art){ if(!target.articleData) target.articleData = {}; if(!target.articleData[art]) target.articleData[art] = { sizes:[], colors:[] }; target = target.articleData[art]; }
    const key = type === 'size' ? 'sizes' : 'colors'; if(!target[key]) target[key] = [];
    if(!target[key].includes(v)){ target[key].push(v); target[key].sort(sortKeys); }
    save(); setVal(type, v); window.renderAllQuick(); toast('Gespeichert ✓');
  }
};
window.onGroupChange = function(){ setVal('productType', ''); setVal('article', ''); window.renderAllQuick(); };
window.onProductTypeChange = function(){ setVal('article', ''); window.renderAllQuick(); };
window.onArticleChange = function(){ window.renderAllQuick(); };
window.toggleProfitshareNew = function(){
  const b = g('profitshareBtn'), v = g('profitshare'); if(!b || !v) return;
  const isPs = v.value === 'true'; v.value = isPs ? 'false' : 'true';
  b.classList.toggle('active', !isPs); b.textContent = !isPs ? '🤝 Profitshare: An' : '🤝 Profitshare: Aus';
};
window.resetItemForm = function(){
  const f = g('itemForm'); if(f) f.reset();
  setVal('profitshare', 'false');
  const psb = g('profitshareBtn'); if(psb){ psb.classList.remove('active'); psb.textContent = '🤝 Profitshare: Aus'; }
  ['group','productType','article','size','color'].forEach(id => setVal(id, ''));
  window.renderAllQuick();
};
function submitItemForm(e){
  e.preventDefault();
  const grp = gVal('group'), typ = gVal('productType'), art = gVal('article'), sz = gVal('size'), col = gVal('color');
  const ek = num(gVal('purchasePrice')), qty = Math.max(1, parseInt(gVal('quantity')) || 1), def = gVal('defect').trim(), ps = gVal('profitshare') === 'true';
  if(!grp) return toast('Bitte Gruppe wählen.');
  const pl = { group:grp, productType:typ, article:art, size:sz, color:col, defect:def, purchasePrice:ek, profitshare:ps, entryDate:today() };
  const k = stackKey(pl); let ex = state.open.find(x => x && stackKey(x) === k);
  if(!ex){ ex = { id: uid(), ...pl, instances: [] }; state.open.unshift(ex); }
  for(let i = 0; i < qty; i++) ex.instances.push({ id: uid(), purchasePrice: ek, profitshare: ps, entryDate: today(), defect: def });
  save(); toast(`${qty}x eingepflegt ✓`); window.resetItemForm(); window.renderOpen(); window.renderBestaManager();
}

// ==================== BESTAND ====================
window.renderOpenFilters = function(){
  const f = state.openFilters, ct = state.master.catalog || {};
  const chip = (lvl, active, fn, label, img = '') => `<div class="qb-chip lvl-${lvl} ${active ? 'active' : ''}" onclick="${fn}">${img}<span>${label}</span></div>`;
  const ag = new Set(Object.keys(ct)); state.open.forEach(i => { if(i.group) ag.add(i.group); });
  const gc = g('qb-open-group');
  if(gc) gc.innerHTML = Array.from(ag).sort(sortKeys).map(grp => chip('grp', f.group === grp, `window.handleOpenFilterChip('group',${J(grp)})`, esc(grp), isValidImage(state.master.groupLogos?.[grp]) ? `<img src="${esc(state.master.groupLogos[grp])}" class="grp-logo-thumb" alt="">` : '')).join('');

  const fpt = g('open-field-productType'); if(fpt) fpt.style.display = f.group ? 'grid' : 'none';
  const tc = g('qb-open-productType');
  if(tc && f.group){
    const at = new Set(); if(ct[f.group]) Object.keys(ct[f.group]).forEach(t => at.add(t));
    state.open.forEach(i => { if(i.group === f.group && i.productType) at.add(i.productType); });
    tc.innerHTML = Array.from(at).sort(sortKeys).map(t => chip('typ', f.type === t, `window.handleOpenFilterChip('type',${J(t)})`, esc(t))).join('');
  }
  const aa = new Set();
  if(f.group && f.type){
    (ct[f.group]?.[f.type]?.articles || []).forEach(a => aa.add(a));
    state.open.forEach(i => { if(i.group === f.group && i.productType === f.type && i.article) aa.add(i.article); });
  }
  const fa = g('open-field-article'); if(fa) fa.style.display = (f.group && f.type && aa.size > 0) ? 'grid' : 'none';
  const ac = g('qb-open-article');
  if(ac && f.group && f.type){
    ac.innerHTML = Array.from(aa).sort(sortKeys).map(a => {
      const logo = state.master.articleLogos?.[`${f.group}||${f.type}||${a}`];
      return chip('art', f.article === a, `window.handleOpenFilterChip('article',${J(a)})`, esc(a), isValidImage(logo) ? `<img src="${esc(logo)}" class="grp-logo-thumb" alt="">` : '');
    }).join('');
  }
  const hasArticles = aa.size > 0, showSC = Boolean(f.group && f.type && (!hasArticles || f.article));
  const fsc = g('open-field-size-color'); if(fsc) fsc.style.display = showSC ? 'grid' : 'none';
  if(!showSC) return;
  const sz = new Set(), cl = new Set(), tg = ct[f.group]?.[f.type] || {};
  const src = (f.article && tg.articleData?.[f.article]) ? tg.articleData[f.article] : tg;
  (src.sizes || []).forEach(s => sz.add(String(s).trim())); (src.colors || []).forEach(c => cl.add(String(c).trim()));
  state.open.forEach(i => {
    if(i.group === f.group && i.productType === f.type && (!hasArticles || !f.article || i.article === f.article)){
      if(i.size && String(i.size).trim()) sz.add(String(i.size).trim());
      if(i.color && String(i.color).trim()) cl.add(String(i.color).trim());
    }
  });
  const szc = g('qb-open-size');
  if(szc) szc.innerHTML = Array.from(sz).filter(Boolean).sort(sortKeys).map(s => chip('var', String(f.size).trim() === s, `window.handleOpenFilterChip('size',${J(s)})`, 'Gr. ' + esc(s))).join('') || '<span class="muted" style="font-size:11px;">–</span>';
  const clc = g('qb-open-color');
  if(clc) clc.innerHTML = Array.from(cl).filter(Boolean).sort(sortKeys).map(c => chip('var', norm(f.color) === norm(c), `window.handleOpenFilterChip('color',${J(c)})`, esc(c), `<span class="color-swatch-circle" style="${getColorStyle(c)}"></span>`)).join('') || '<span class="muted" style="font-size:11px;">–</span>';
};
window.handleOpenFilterChip = function(type, val){
  const f = state.openFilters; f[type] = (f[type] === val) ? '' : val;
  const resets = { group:['type','article','size','color'], type:['article','size','color'], article:['size','color'] };
  (resets[type] || []).forEach(k => f[k] = '');
  window.renderOpenFilters(); window.renderOpen();
};
window.setInlineFilter = function(key, val){ const f = state.openFilters; f[key] = f[key] === val ? '' : val; window.renderOpenFilters(); window.renderOpen(); };
window.toggleZeroFilter = function(){ state.hideZero = !state.hideZero; save(true); window.renderOpen(); };
window.updateOpenFilters = function(){ state.openFilters.text = gVal('openSearchText').trim(); window.renderOpen(); };
window.clearOpenSearch = function(){ setVal('openSearchText', ''); state.openFilters.text = ''; window.renderOpen(); };

function openItemMatches(i, f, terms){
  if(state.hideZero && (!i.instances || !i.instances.length)) return false;
  if(f.group && i.group !== f.group) return false;
  if(f.type && i.productType !== f.type) return false;
  if(f.article && i.article !== f.article) return false;
  if(f.size && i.size !== f.size) return false;
  if(f.color && i.color !== f.color) return false;
  if(terms.length){ const hay = `${i.group||''} ${i.productType||''} ${i.article||''} ${i.size||''} ${i.color||''}`.toLowerCase(); if(!terms.every(t => hay.includes(t))) return false; }
  return true;
}
function inlineChips(sizes, colors, border, f){
  let h = '<div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:6px;">';
  sizes.forEach(s => h += `<span class="inline-filter-chip ${f.size === s ? 'active' : ''}" style="border-color:${border}; padding:2px 8px; font-size:11px;" onclick="event.stopPropagation(); window.setInlineFilter('size',${J(s)})">Gr. ${esc(s)}</span>`);
  colors.forEach(c => h += `<span class="inline-filter-chip ${f.color === c ? 'active' : ''}" style="border-color:${border}; padding:2px 8px; font-size:11px;" onclick="event.stopPropagation(); window.setInlineFilter('color',${J(c)})">${esc(c)}</span>`);
  return h + '</div>';
}
function openCardHtml(fi, ai){
  const mg = ai.length, es = ai.reduce((s, x) => s + num(x.purchasePrice), 0), ez = mg > 0 ? es / mg : num(fi.purchasePrice);
  const hp = mg > 0 ? ai.some(x => x.profitshare) : fi.profitshare, od = mg ? Math.max(...ai.map(x => calcDays(x.entryDate))) : 0, id = J(fi.id);
  return `<div class="item-card ${mg === 0 ? 'is-zero' : ''}"><div class="item-card-main"><div class="item-info"><div style="display:flex;justify-content:space-between;align-items:flex-start;"><div><div class="item-title" style="color:var(--text);">${esc(fi.article) || esc(fi.productType) || '–'} · <span style="font-weight:normal;color:var(--muted);">${esc(fi.color) || '-'}</span></div></div><div style="font-size:var(--text-xs);color:var(--muted);font-weight:bold;text-align:right;">${mg} × Ø${euro(ez)} = <b style="color:var(--text);font-size:var(--text-sm);">${euro(es)}</b></div></div><div class="chips" style="margin-top:6px;"><span class="chip">Gr. ${esc(fi.size) || '-'}</span><span class="chip days">⏱ ${od} Tage im Bestand</span></div></div></div><div class="item-footer"><div class="item-actions"><span class="chip" style="cursor:pointer;" onclick="window.editEK(${id})">EK ${euro(ez)} ✎</span><button type="button" class="chip" style="cursor:pointer;border:none" onclick="window.toggleItemProfitshare(${id})">${hp ? 'PS ✓' : 'PS ✎'}</button><span class="chip stack" style="display:inline-flex;gap:3px;align-items:center;padding:0 6px"><button type="button" onclick="window.changeQty(${id},1)" style="width:16px;height:16px;border-radius:50%;background:#4CAF50;color:white;font-size:10px;border:none;cursor:pointer">+</button>${mg}<button type="button" onclick="window.changeQty(${id},-1)" style="width:16px;height:16px;border-radius:50%;background:#f44336;color:white;font-size:10px;border:none;cursor:pointer">−</button></span><button type="button" class="btn-icon-subtle danger" onclick="window.deleteItem(${id})" title="Löschen">🗑️</button></div></div></div>`;
}
const isOpenNode = (key) => state.openCollapse[key] !== undefined ? state.openCollapse[key] : globalExpandState;

window.renderOpen = function(){
  window.renderOpenSetBadgesBanner?.();
  const tr = g('zeroFilterBtn'), kn = g('zeroFilterKnob');
  if(tr) tr.style.background = state.hideZero ? 'var(--primary)' : '#ccc'; if(kn) kn.style.left = state.hideZero ? '22px' : '2px';
  const oc = g('openContent'); if(!oc) return;
  if(!state.open || !state.open.length){ oc.innerHTML = '<div class="empty">Keine offenen Artikel.</div>'; return; }
  const f = state.openFilters, terms = f.text.toLowerCase().split(' ').filter(Boolean), tree = {};
  state.open.forEach(i => {
    if(!i || !openItemMatches(i, f, terms)) return;
    const gp = i.group || '–', pt = i.productType || '–', ar = i.article || '', col = i.color || '–';
    (((tree[gp] ||= {})[pt] ||= {})[ar] ||= {})[col] ||= [];
    tree[gp][pt][ar][col].push(i);
  });
  let html = '';
  Object.keys(tree).sort(sortKeys).forEach(gp => {
    let gh = '', grpTotal = 0;
    Object.keys(tree[gp]).sort(sortKeys).forEach(pt => {
      let ph = '', ptT = 0; const pS = new Set(), pC = new Set();
      Object.keys(tree[gp][pt]).sort(sortKeys).forEach(ar => {
        let aT = 0, ah = ''; const aS = new Set(), aC = new Set();
        Object.keys(tree[gp][pt][ar]).sort(sortKeys).forEach(col => {
          const it = tree[gp][pt][ar][col], ct = it.reduce((s, i) => s + (i.instances ? i.instances.length : 0), 0);
          if(ct === 0 && state.hideZero) return;
          aT += ct;
          const bySize = {}; it.forEach(i => (bySize[i.size || '–'] ||= []).push(i));
          let ch = '';
          Object.values(bySize).forEach(si => {
            const ai = [];
            si.forEach(sItem => {
              if(sItem.instances?.length){
                if(sItem.size){ aS.add(sItem.size); pS.add(sItem.size); } if(sItem.color){ aC.add(sItem.color); pC.add(sItem.color); }
                sItem.instances.forEach(x => ai.push(x));
              }
            });
            if(!ai.length && state.hideZero) return;
            ch += openCardHtml(si[0], ai);
          });
          if(ch) ah += `<div style="margin-top:var(--sp2);">${ch}</div>`;
        });
        if(!ah) return;
        ptT += aT;
        if(!ar.trim()){ ph += ah; return; }
        const ak = hashKey('a_', gp + pt + ar), io = isOpenNode(ak);
        ph += `<div style="margin-bottom:var(--sp3);"><div class="group-head" onclick="window.toggleGrp(this)" data-key="${ak}" style="cursor:pointer; border-left:4px solid var(--c-art-border); background:var(--c-art-bg); border-radius:8px; padding:10px; display:flex; flex-direction:column; align-items:flex-start;"><div style="display:flex; align-items:center; width:100%;"><h4 class="group-title" style="font-size:1.15rem; color:#fef3c7; flex:1;">${io ? '▼' : '▶'} ${esc(ar)} <span style="font-weight:normal;color:var(--muted);font-size:var(--text-xs);">(${aT} Stk)</span></h4></div>${inlineChips(aS, aC, 'rgba(245,158,11,0.4)', f)}</div></div><div class="grp-body" data-body="${ak}" style="display:${io ? 'block' : 'none'}; margin-top:6px;">${ah}</div>`;
      });
      if(!ph) return;
      grpTotal += ptT;
      const pk = hashKey('p_', gp + pt), io = isOpenNode(pk);
      gh += `<div style="margin-bottom:var(--sp4);"><div class="group-head" onclick="window.toggleGrp(this)" data-key="${pk}" style="cursor:pointer; border-left:4px solid var(--c-typ-border); background:var(--c-typ-bg); border-radius:8px; padding:10px; display:flex; flex-direction:column; align-items:flex-start;"><div style="display:flex; align-items:center; width:100%;"><h3 class="group-title" style="font-size:1.2rem; color:#e0e7ff; flex:1;">${io ? '▼' : '▶'} 🏷 ${esc(pt)} <span style="font-weight:normal;color:var(--muted);font-size:var(--text-xs);">(${ptT} Stk)</span></h3></div>${inlineChips(pS, pC, 'rgba(99,102,241,0.4)', f)}</div></div><div class="grp-body" data-body="${pk}" style="display:${io ? 'block' : 'none'}; margin-top:6px;">${ph}</div>`;
    });
    if(!gh) return;
    const gk = hashKey('g_', gp), io = isOpenNode(gk);
    html += `<div style="margin-bottom:var(--sp6);"><div class="group-head" onclick="window.toggleGrp(this)" data-key="${gk}" style="cursor:pointer; border-left:4px solid var(--c-grp-border); background:var(--c-grp-bg); border-radius:8px; padding:12px; display:flex; justify-content:space-between; align-items:center;"><div style="display:flex;align-items:center;"><h2 class="group-title" style="font-size:1.40rem; color:#f0f9ff;">${io ? '▼' : '▶'} ${esc(gp)} <span style="font-weight:normal;color:var(--muted);font-size:var(--text-sm);">(${grpTotal} Stk)</span></h2></div><span class="chip stack" style="background:var(--c-grp);color:#fff;">${grpTotal} Stk</span></div><div class="grp-body" data-body="${gk}" style="display:${io ? 'block' : 'none'}; margin-top:8px;">${gh}</div></div>`;
  });
  oc.innerHTML = html || '<div class="empty">Keine Treffer.</div>';
};
window.toggleGrp = function(el){
  const k = el.dataset.key, b = document.querySelector(`[data-body="${CSS.escape(k)}"]`); if(!b) return;
  const wasOpen = b.style.display !== 'none'; b.style.display = wasOpen ? 'none' : 'block';
  state.openCollapse[k] = !wasOpen;
  const h = el.querySelector('h2,h3,h4'); if(h) h.innerHTML = h.innerHTML.replace(wasOpen ? '▼' : '▶', wasOpen ? '▶' : '▼');
};
window.toggleAllGroups = function(){ globalExpandState = !globalExpandState; state.openCollapse = {}; window.renderOpen(); };
window.changeQty = function(id, delta){
  const it = state.open.find(x => x.id === id); if(!it) return;
  if(!it.instances) it.instances = [];
  if(delta > 0){ it.instances.push({ id: uid(), purchasePrice: it.purchasePrice || 0, profitshare: it.profitshare || false, entryDate: today() }); toast('Menge erhöht ✓'); }
  else if(delta < 0 && it.instances.length){ tomb(it.instances.pop().id); toast('Menge verringert'); }
  save(); window.renderOpen(); window.renderBestaManager();
};
window.editEK = function(id){
  const it = state.open.find(x => x.id === id); if(!it) return;
  const cur = it.instances?.length ? it.instances.reduce((s, x) => s + num(x.purchasePrice), 0) / it.instances.length : it.purchasePrice;
  const val = prompt('Neuer Ø Einkaufspreis (€):', cur || 0);
  if(val !== null){ const p = num(val); it.purchasePrice = p; (it.instances || []).forEach(x => x.purchasePrice = p); save(); window.renderOpen(); toast('EK aktualisiert ✓'); }
};
window.toggleItemProfitshare = function(id){
  const it = state.open.find(x => x.id === id); if(!it) return;
  it.profitshare = !it.profitshare; (it.instances || []).forEach(x => x.profitshare = it.profitshare);
  save(); window.renderOpen(); toast('Profitshare geändert');
};
window.deleteItem = function(id){
  if(!confirm('Artikel löschen?')) return;
  const it = state.open.find(x => x.id === id);
  tomb(id); (it?.instances || []).forEach(x => tomb(x.id));
  state.open = state.open.filter(x => x.id !== id);
  save(); window.renderOpen(); window.renderBestaManager(); toast('Artikel gelöscht');
};

// ==================== EXPORT / IMPORT ====================
function triggerDownload(data, filename){
  const b = new Blob([JSON.stringify(data, null, 2)], { type:'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 1000);
}
window.exportData = () => { triggerDownload(buildCloudPayload(), `kleinanzeigen-hero-backup-${today()}.json`); toast('Gesamt-Backup exportiert ✓'); };
window.exportBestand = () => { triggerDownload({ open: state.open }, `bestand-${today()}.json`); toast('Bestand exportiert ✓'); };
window.exportBesta = () => { triggerDownload({ bestaInventory: state.open.filter(i => i.group === 'Besta'), catalog: state.master?.catalog?.Besta || {}, models: BESTA_KORPUS_MODELS }, `besta-korpusse-${today()}.json`); toast('Besta & Korpusse exportiert ✓'); };
window.exportSold = () => { triggerDownload({ sold: state.sold }, `historie-${today()}.json`); toast('Historie exportiert ✓'); };
window.importData = function(file){
  if(!file) return;
  toast('Lese Datei...');
  const r = new FileReader();
  r.onerror = () => alert('Datei konnte nicht gelesen werden.');
  r.onload = async e => {
    try{
      let d = JSON.parse(e.target.result);
      if(Array.isArray(d)) d = { open: d }; else if(d.state) d = d.state; else if(d.data) d = d.data;
      if(!isObj(d) || !(Array.isArray(d.open) || Array.isArray(d.sold) || isObj(d.master))) throw new Error('Keine gültige Backup-Datei.');
      if(!confirm('Import ersetzt die aktuellen Daten (ein automatisches Sicherheits-Backup wird angelegt). Fortfahren?')) return;
      await backupLocal('vor-import');
      applyState(d); save(false); renderEverything(); toast('Import erfolgreich ✓');
    }catch(err){ alert('Fehler: ' + err.message); }
  };
  r.readAsText(file);
};

// ==================== VERKAUF ====================
window.onManualEKInput = function(){
  isManualSellEk = true;
  const b = g('sellEkLockBadge'); if(b){ b.textContent = '(Manuell)'; b.style.color = 'var(--primary)'; }
  window.updateSellPreview();
};
window.renderSellQuick = function(){
  const sel = state.sellSelection;
  const cIds = new Set(state.sellCart.filter(c => !c.isBestaKorpusVirtual).map(c => c.inst.id));
  const aI = [];
  state.open.forEach(i => { const vI = (i.instances || []).filter(x => !cIds.has(x.id)); if(vI.length) aI.push({ ...i, validInsts: vI }); });
  const groupSet = new Set(); aI.forEach(i => { if(i.group) groupSet.add(i.group); });
  state.open.forEach(i => { if(i.group) groupSet.add(i.group); });
  Object.keys(state.master.catalog || {}).forEach(n => groupSet.add(n));
  const logo = (v) => isValidImage(v) ? `<img src="${esc(v)}" class="grp-logo-thumb" alt="">` : '';
  const none = t => `<span class="muted" style="font-size:var(--text-xs);">${t}</span>`;
  const qc = (lvl, act, t, v, label, img = '') => `<div class="qb-chip lvl-${lvl} ${act ? 'active' : ''}" onclick="window.handleSellChipSelect(${J(t)},${J(v)})">${img}<span>${label}</span></div>`;

  const gc = g('qb-sell-group');
  if(gc) gc.innerHTML = Array.from(groupSet).sort(sortKeys).map(grp => qc('grp', sel.group === grp, 'group', grp, esc(grp), logo(state.master.groupLogos?.[grp]))).join('') || none('Keine Gruppen angelegt');

  const iG = sel.group ? aI.filter(i => i.group === sel.group) : [];
  const aTRaw = [...new Set(iG.map(i => i.productType).filter(Boolean))].filter(t => !t.toLowerCase().includes('bauteil') && t !== 'Korpus');
  if(sel.group === 'Besta' && !aTRaw.includes('Korpus (Komplett)')) aTRaw.push('Korpus (Komplett)');
  const fpt = g('sell-field-productType'); if(fpt) fpt.style.display = sel.group ? 'grid' : 'none';
  const tc = g('qb-sell-productType');
  if(tc && sel.group) tc.innerHTML = aTRaw.sort(sortKeys).map(t => qc('typ', sel.type === t, 'type', t, esc(t), logo(state.master.typeLogos?.[`${sel.group}||${t}`]))).join('') || none('Keine Typen');

  const ik = (sel.group === 'Besta' && sel.type === 'Korpus (Komplett)');
  const fa = g('sell-field-article'); if(fa) fa.style.display = (sel.group && sel.type) ? 'grid' : 'none';
  const ac = g('qb-sell-article');
  if(ac && sel.group && sel.type){
    if(ik){
      ac.innerHTML = Object.entries(BESTA_KORPUS_CATEGORIES).map(([title, models]) =>
        `<div style="width:100%; margin:6px 0 2px; font-size:11px; font-weight:800; color:var(--muted); text-transform:uppercase;">${esc(title)}</div><div class="chips" style="gap:6px; margin-bottom:8px;">${models.map(a => qc('art', sel.article === a, 'article', a, esc(a))).join('')}</div>`).join('');
    } else {
      const iT = iG.filter(i => i.productType === sel.type);
      const aA = [...new Set(iT.map(i => String(i.article || '')).filter(Boolean))].sort(sortKeys);
      ac.innerHTML = aA.map(a => qc('art', sel.article === a, 'article', a, esc(a), logo(state.master.articleLogos?.[`${sel.group}||${sel.type}||${a}`]))).join('') || none('Keine Artikel');
    }
  }
  const fsc = g('sell-field-size-color'); let aS = [], aC = [];
  if(ik){
    if(sel.article){
      const cS = new Set(); state.open.forEach(i => { if(i && norm(i.group) === 'besta' && norm(i.productType).includes('bauteil') && i.color) cS.add(i.color); });
      aC = Array.from(cS).sort(sortKeys); if(!aC.length) aC.push('Weiß');
    }
    if(fsc) fsc.style.display = (aC.length > 0) ? 'grid' : 'none';
  } else {
    const iT = (sel.group && sel.type) ? iG.filter(i => (i.productType || '') === sel.type) : [];
    const iA = iT.filter(i => !sel.article || (i.article || '') === sel.article);
    aS = [...new Set(iA.map(i => String(i.size || '').trim()).filter(Boolean))].sort(sortKeys);
    aC = [...new Set(iA.map(i => String(i.color || '').trim()).filter(Boolean))].sort(sortKeys);
    if(fsc) fsc.style.display = (sel.group && sel.type && (aS.length || aC.length)) ? 'grid' : 'none';
  }
  const sc = g('qb-sell-size'); if(sc && sel.group && sel.type) sc.innerHTML = aS.map(s => qc('var', sel.size === s, 'size', s, 'Gr. ' + esc(s))).join('') || none('–');
  const cc = g('qb-sell-color'); if(cc && sel.group && sel.type) cc.innerHTML = aC.map(c => qc('var', sel.color === c, 'color', c, esc(c))).join('') || none('–');
  window.renderSellInstanceList();
};
window.handleSellChipSelect = function(t, v){
  const s = state.sellSelection; s[t] = (s[t] === v) ? '' : v;
  const resets = { group:['type','article','size','color'], type:['article','size','color'], article:['size','color'] };
  (resets[t] || []).forEach(k => s[k] = '');
  window.renderSellQuick();
};
window.renderSellInstanceList = function(){
  const l = g('sellInstanceList'); if(!l) return;
  const s = state.sellSelection;
  if(s.group === 'Besta' && s.type === 'Korpus (Komplett)'){
    if(!s.article || !s.color){ l.innerHTML = '<div class="empty" style="padding:8px;">Bitte Modell und Farbe wählen.</div>'; return; }
    const p = getBestaPoss(s.article, s.color), inCart = state.sellCart.filter(c => c.isBestaKorpusVirtual && c.model === s.article && norm(c.color) === norm(s.color)).length;
    l.innerHTML = (p - inCart) > 0
      ? `<div style="display:flex; justify-content:space-between; align-items:center; background:rgba(16,185,129,0.1); border:1px dashed var(--c-var-border); padding:6px 10px; border-radius:6px;"><div><b>${esc(s.article)} (${esc(s.color)})</b><div style="font-size:12px; color:var(--success);">${p - inCart} Stück baubar</div></div><button type="button" class="btn btn-primary" onclick="window.addSellKorpusComplete(${J(s.article)}, ${J(s.color)})">✚ Set Hinzufügen</button></div>`
      : '<div class="empty" style="color:var(--err);">Nicht genügend Bauteile vorhanden.</div>';
    return;
  }
  if(!s.group){ l.innerHTML = '<div class="empty">Bitte zuerst eine Gruppe wählen.</div>'; return; }
  const cid = new Set(state.sellCart.filter(c => !c.isBestaKorpusVirtual).map(c => c.inst.id)), m = [];
  state.open.forEach(i => {
    if(!i) return;
    if(s.group && (i.group || '') !== s.group) return; if(s.type && (i.productType || '') !== s.type) return;
    if(s.article && (i.article || '') !== s.article) return; if(s.size && String(i.size || '').trim() !== s.size.trim()) return;
    if(s.color && norm(i.color) !== norm(s.color)) return;
    (i.instances || []).forEach(x => { if(!cid.has(x.id)) m.push({ item: i, inst: x }); });
  });
  l.innerHTML = m.length ? m.map(x => `<div style="display:flex; justify-content:space-between; align-items:center; background:var(--surface2); padding:6px 10px; border-radius:var(--rad-sm); margin-bottom:6px;"><div><b style="font-size:var(--text-sm);">${esc(x.item.article || x.item.productType)} · ${esc(x.item.color || '–')} ${x.item.size ? '(Gr. ' + esc(x.item.size) + ')' : ''}</b><div style="font-size:var(--text-xs); color:var(--muted);">EK: ${euro(x.inst.purchasePrice)} · ⏱️ ${calcDays(x.inst.entryDate)} Tage</div></div><button type="button" class="btn btn-primary" style="width:auto; min-height:28px; padding:2px 10px;" onclick="window.addSellDirect(${J(x.item.id)}, ${J(x.inst.id)})">✚</button></div>`).join('') : '<div class="empty">Keine Lager-Exemplare vorrätig.</div>';
};
// Kosten eines Korpus-Bausatzes: nimmt – wie beim Abbuchen – die ältesten Bauteile zuerst
function korpusCost(m, c, skip = 0){
  const r = BESTA_BOM[m]; if(!r) return 0; let sum = 0;
  for(const [pt, d] of Object.entries(r)){
    const need = d.q * (skip + 1), pool = [];
    state.open.forEach(i => { if(i && norm(i.group) === 'besta' && norm(i.productType).includes('bauteil') && norm(i.article) === norm(pt) && String(i.size || '').trim() === String(d.s).trim() && norm(i.color) === norm(c)) (i.instances || []).forEach(x => pool.push(x)); });
    pool.slice(d.q * skip, need).forEach(x => sum += num(x.purchasePrice));
  }
  return sum;
}
window.addSellKorpusComplete = function(m, c){
  const r = BESTA_BOM[m]; if(!r) return;
  const already = state.sellCart.filter(x => x.isBestaKorpusVirtual && x.model === m && norm(x.color) === norm(c)).length;
  if(getBestaPoss(m, c) <= already) return toast('Nicht genügend Bauteile vorhanden.');
  state.sellCart.push({ isBestaKorpusVirtual:true, model:m, color:c, reqs:r, item:{ group:'Besta', productType:'Korpus', article:m, color:c }, inst:{ id:'virt_' + uid(), purchasePrice: korpusCost(m, c, already), entryDate: today(), profitshare:false } });
  window.renderSellCart(); window.renderSellQuick(); toast(`Korpus "${m}" im Warenkorb ✓`);
};
window.addSellDirect = function(iId, inId){
  const i = state.open.find(x => x.id === iId), x = i ? i.instances.find(y => y.id === inId) : null;
  if(i && x){ state.sellCart.push({ item: i, inst: x }); window.renderSellCart(); window.renderSellQuick(); toast('Position in Warenkorb'); }
};
window.removeSellPosition = function(i){ state.sellCart.splice(i, 1); window.renderSellCart(); window.renderSellQuick(); };
window.renderSellCart = function(){
  const c = g('sellCartContainer'); if(!c) return;
  if(!state.sellCart.length){
    c.innerHTML = '<div class="empty">Warenkorb leer.</div>'; isManualSellEk = false;
    const b = g('sellEkLockBadge'); if(b){ b.textContent = '(Auto)'; b.style.color = 'var(--muted)'; }
    window.updateSellPreview(); return;
  }
  c.innerHTML = state.sellCart.map((p, i) => `<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px solid var(--border);"><div><b>${i + 1}.</b> ${p.isBestaKorpusVirtual ? esc(p.model) + ' (' + esc(p.color) + ') [BAUSATZ]' : esc(p.item.article || p.item.productType) + ' (' + esc(p.item.color || '') + (p.item.size ? ', ' + esc(p.item.size) : '') + ')'} <span style="color:var(--primary); font-weight:700;">${euro(p.inst.purchasePrice)}</span></div><button type="button" class="btn btn-danger" onclick="window.removeSellPosition(${i})">✕</button></div>`).join('');
  window.updateSellPreview();
};
window.onPsPctInput = function(){ state.psMode = 'pct'; window.updateSellPreview(); };
window.onPsEuroInput = function(){ state.psMode = 'euro'; window.updateSellPreview(); };

// Gemeinsame Berechnung für Vorschau & Buchung
function calcSale(){
  const cartEk = state.sellCart.reduce((s, c) => s + num(c.inst.purchasePrice), 0);
  const ek = isManualSellEk ? num(gVal('sellEKInput')) : cartEk, sp = num(gVal('sellPrice')), roh = sp - ek;
  let psEuro = 0, psPct = 0;
  if(roh > 0){
    if(state.psMode === 'euro'){ psEuro = Math.min(num(gVal('sellPsEuroInput')), roh); psPct = psEuro / roh * 100; }
    else { psPct = Math.min(num(gVal('sellPsInput')), 100); psEuro = roh * psPct / 100; }
  }
  return { cartEk, ek, sp, roh, psEuro, psPct, net: roh - psEuro };
}
window.updateSellPreview = function(){
  const eT = g('sellEKTotal'), nT = g('sellNetto'), fP = g('sellFinalProfit'); if(!g('sellPrice') || !eT || !nT || !fP) return;
  const c = calcSale(), ekIn = g('sellEKInput');
  if(!isManualSellEk && ekIn) ekIn.value = c.cartEk > 0 ? c.cartEk.toFixed(2) : '';
  eT.textContent = euro(c.ek); nT.textContent = euro(c.roh); nT.style.color = c.roh < 0 ? 'var(--err)' : 'var(--text)';
  if(c.roh > 0){
    if(state.psMode === 'euro'){ setVal('sellPsInput', Math.round(c.psPct)); }
    else setVal('sellPsEuroInput', c.psEuro > 0 ? c.psEuro.toFixed(2) : '');
  } else { setVal('sellPsEuroInput', ''); setVal('sellPsInput', 0); }
  if(c.sp > 0){
    const col = c.net >= 0 ? 'var(--success)' : 'var(--err)';
    fP.innerHTML = c.psEuro > 0
      ? `Dein Reingewinn: <b style="color:var(--success); font-size:14px;">${euro(c.net)}</b> <span style="color:var(--muted); font-size:11px;">(Partner: ${euro(c.psEuro)} / ${Math.round(c.psPct)}%)</span>`
      : `Dein Reingewinn: <b style="color:${col}; font-size:14px;">${euro(c.net)}</b>`;
  } else fP.innerHTML = '';
};
window.executeSale = function(){
  if(!state.sellCart.length) return alert('Warenkorb leer.');
  const c = calcSale();
  if(c.sp <= 0) return alert('Bitte Verkaufspreis angeben.');
  const bomCuts = [];
  state.sellCart.forEach(x => { if(x.isBestaKorpusVirtual) for(const [p, d] of Object.entries(x.reqs)) bomCuts.push({ p, s:d.s, c:x.color, q:d.q }); });
  const saleId = uid();
  state.sold.unshift({
    id: saleId, setName: gVal('sellBaseName').trim() || 'Set', isSet: state.sellCart.length > 1,
    salePrice: c.sp, purchaseTotal: c.ek, netProfit: c.net, psEuro: c.psEuro, psPct: c.psPct,
    saleDate: today(), hasProfitshare: c.psEuro > 0, previewImage: gVal('sellSetImgValue') || '',
    avgDaysInStock: Math.round(state.sellCart.reduce((s, x) => s + calcDays(x.inst.entryDate), 0) / state.sellCart.length),
    items: state.sellCart.map(x => ({ article: x.item.article || x.model || '', productType: x.item.productType || 'Korpus', group: x.item.group, size: x.item.size || '', color: x.color || x.item.color || '', quantity: 1, entryDate: x.inst.entryDate }))
  });
  bomCuts.forEach(x => remBestaInst(x.p, x.s, x.c, x.q));
  const soldIds = new Set(state.sellCart.filter(x => !x.isBestaKorpusVirtual && x.inst?.id).map(x => String(x.inst.id)));
  state.open.forEach(item => {
    if(!item.instances?.length) return;
    item.instances = item.instances.filter(inst => { if(soldIds.has(String(inst.id))){ tomb(inst.id); return false; } return true; });
  });
  state.sellCart = []; isManualSellEk = false; touch();
  ['sellBaseName','sellPrice','sellEKInput','sellPsEuroInput','sellSetImgValue'].forEach(id => setVal(id, ''));
  setVal('sellPsInput', '0');
  const b = g('sellEkLockBadge'); if(b){ b.textContent = '(Auto)'; b.style.color = 'var(--muted)'; }
  save(false); toast('Verkauf gebucht & Bestand reduziert ✓');
  state.page = 'sold'; window.render();
};

// ==================== HISTORIE ====================
window.editSoldImage = function(id){
  const s = state.sold.find(x => x.id === id); if(!s) return;
  imagePickCallback = url => { s.previewImage = url; save(); window.renderSold(); toast('Bild gespeichert ✓'); };
  window.openImagePicker(s.previewImage || '', 'Set Bilder');
};
window.editSoldName = function(id){
  const s = state.sold.find(x => x.id === id); if(!s) return;
  const n = prompt('Neuer Name:', s.setName || '');
  if(n !== null){ s.setName = n.trim() || 'Set'; save(); window.renderSold(); toast('Name aktualisiert ✓'); }
};
window.editSoldPrice = function(id){
  const s = state.sold.find(x => x.id === id); if(!s) return;
  const val = prompt('Neuer Verkaufspreis (€):', s.salePrice || 0); if(val === null) return;
  const sp = num(val), roh = sp - (s.purchaseTotal || 0);
  // Partneranteil: gespeicherter Prozentsatz; ältere Verkäufe ohne Wert → aus altem Gewinn ableiten, sonst 50 %
  let pct = 0;
  if(s.hasProfitshare){
    if(typeof s.psPct === 'number') pct = s.psPct;
    else { const oldRoh = (s.salePrice || 0) - (s.purchaseTotal || 0); pct = oldRoh > 0 ? Math.max(0, Math.min(100, (1 - (s.netProfit || 0) / oldRoh) * 100)) : 50; }
  }
  const psEuro = roh > 0 ? roh * pct / 100 : 0;
  Object.assign(s, { salePrice: sp, psPct: pct, psEuro, netProfit: roh - psEuro, hasProfitshare: s.hasProfitshare && psEuro > 0 });
  save(); window.renderSold(); window.renderStats(); toast('Preis aktualisiert ✓');
};
window.deleteSoldSet = function(id){
  if(!confirm('Diesen Verkauf wirklich löschen?')) return;
  tomb(id); state.sold = state.sold.filter(x => x.id !== id);
  save(); window.renderSold(); window.renderStats(); toast('Verkauf gelöscht');
};
window.renderSold = function(){
  const sc = g('soldContent'), badge = g('soldCountBadge'); if(!sc) return;
  const term = gVal('soldSearch').trim().toLowerCase();
  const sorted = [...(state.sold || [])].sort((a, b) => String(b.saleDate || '1970-01-01').localeCompare(String(a.saleDate || '1970-01-01')));
  const filtered = term ? sorted.filter(s => `${s.setName || ''} ${s.saleDate || ''} ${(s.items || []).map(i => i.article + ' ' + i.color).join(' ')}`.toLowerCase().includes(term)) : sorted;
  if(badge) badge.textContent = `${filtered.length} Verkäufe`;
  if(!filtered.length){ sc.innerHTML = '<div class="empty">Keine Verkäufe gefunden.</div>'; return; }
  sc.innerHTML = filtered.map(s => {
    const profit = s.netProfit !== undefined ? s.netProfit : ((s.salePrice || 0) - (s.purchaseTotal || 0)), isProf = profit >= 0;
    const itemsSummary = (s.items || []).map(i => `${i.article || i.productType || 'Artikel'} ${i.color ? '(' + i.color + ')' : ''}`.trim()).filter(Boolean).join(' · '), id = J(s.id);
    return `<div class="sold-card"><div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px;"><div style="display:flex; gap:12px; align-items:center; flex:1; min-width:0;"><div class="thumb" onclick="window.editSoldImage(${id})" title="Bild ändern/hinzufügen">${isValidImage(s.previewImage) ? `<img src="${esc(s.previewImage)}" alt="">` : '<span style="font-size:20px; opacity:0.6;">🖼️</span>'}</div><div style="min-width:0; flex:1;"><div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;"><b style="font-size:1.05rem; color:var(--text);">${esc(s.setName || 'Set')}</b><b style="font-size:1.05rem; color:var(--${isProf ? 'success' : 'err'});">${isProf ? '+' : ''}${euro(profit)}</b></div><div class="chips" style="margin-top:4px;"><span class="chip">📅 ${esc(fmtDate(s.saleDate))}</span><span class="chip days">⏱ ${s.avgDaysInStock || 0}d Lager</span>${s.hasProfitshare ? '<span class="chip stack" style="color:var(--warn); border-color:var(--warn);">🤝 Profitshare</span>' : ''}</div>${itemsSummary ? `<div style="font-size:11px; color:var(--muted); margin-top:4px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(itemsSummary)}</div>` : ''}</div></div><div style="display:flex; flex-direction:column; align-items:flex-end; gap:6px; flex-shrink:0;"><div style="font-size:11px; color:var(--muted); white-space:nowrap;">VK ${euro(s.salePrice)} · EK ${euro(s.purchaseTotal)}</div><div style="display:flex; gap:4px; align-items:center;"><button type="button" class="btn btn-ghost" style="padding:2px 6px; font-size:11px;" onclick="window.editSoldImage(${id})">🖼 Bild</button><button type="button" class="btn-icon-subtle" onclick="window.editSoldName(${id})">✏️</button><button type="button" class="btn-icon-subtle" onclick="window.editSoldPrice(${id})">🏷</button><button type="button" class="btn-icon-subtle danger" onclick="window.deleteSoldSet(${id})">🗑️</button></div></div></div></div>`;
  }).join('');
};

// ==================== STATISTIK ====================
window.onStatsFilterChange = function(t){
  const order = ['grp','typ','art','size','col'], ids = { grp:'statsFilterGrp', typ:'statsFilterTyp', art:'statsFilterArt', size:'statsFilterSize', col:'statsFilterCol' };
  order.slice(order.indexOf(t) + 1).forEach(k => setVal(ids[k], ''));
  window.renderStats();
};
function populateStatsFilters(){
  const gS = g('statsFilterGrp'), tS = g('statsFilterTyp'), aS = g('statsFilterArt'), szS = g('statsFilterSize'), cS = g('statsFilterCol'); if(!gS || !tS || !aS) return;
  const cg = gS.value, ct = tS.value, ca = aS.value, cSz = szS ? szS.value : '', cc = cS ? cS.value : '';
  const gr = new Set(), ty = new Set(), ar = new Set(), si = new Set(), cl = new Set();
  (state.sold || []).forEach(s => (s.items || []).forEach(i => {
    if(i.group) gr.add(i.group);
    if(!cg || i.group === cg){ if(i.productType) ty.add(i.productType); if(!ct || i.productType === ct){ if(i.article) ar.add(i.article); if(i.size) si.add(i.size); if(i.color) cl.add(i.color); } }
  }));
  fillSel(gS, [...gr].sort(sortKeys), 'Gruppe (Alle)'); gS.value = cg; fillSel(tS, [...ty].sort(sortKeys), 'Typ (Alle)'); tS.value = ct;
  fillSel(aS, [...ar].sort(sortKeys), 'Artikel (Alle)'); aS.value = ca;
  if(szS){ fillSel(szS, [...si].sort(sortKeys), 'Größe (Alle)'); szS.value = cSz; } if(cS){ fillSel(cS, [...cl].sort(sortKeys), 'Farbe (Alle)'); cS.value = cc; }
}
window.renderStats = function(){
  populateStatsFilters();
  const fg = gVal('statsFilterGrp'), ft = gVal('statsFilterTyp'), fa = gVal('statsFilterArt'), fs = gVal('statsFilterSize'), fc = gVal('statsFilterCol');
  const years = [...new Set((state.sold || []).map(s => String(s.saleDate || today()).slice(0, 4)))].filter(Boolean).sort().reverse();
  const sy = g('statsYear');
  if(sy) sy.innerHTML = `<option value="ALL" ${state.year === 'ALL' ? 'selected' : ''}>Alle Jahre</option>` + years.map(yr => `<option value="${esc(yr)}" ${state.year === yr ? 'selected' : ''}>${esc(yr)}</option>`).join('');
  let ys = state.sold || [];
  if(state.year && state.year !== 'ALL') ys = ys.filter(s => String(s.saleDate || today()).startsWith(state.year));
  if(fg || ft || fa || fs || fc) ys = ys.filter(s => (s.items || []).some(i => (!fg || i.group === fg) && (!ft || i.productType === ft) && (!fa || i.article === fa) && (!fs || String(i.size) === String(fs)) && (!fc || norm(i.color) === norm(fc))));
  const totalSets = ys.length, rev = ys.reduce((s, x) => s + num(x.salePrice), 0), net = ys.reduce((s, x) => s + num(x.netProfit), 0), days = ys.reduce((s, x) => s + num(x.avgDaysInStock), 0);
  const avgDays = totalSets ? Math.round(days / totalSets) : 0, avgMargin = rev > 0 ? Math.round(net / rev * 100) : 0;
  const sc = g('statsCards');
  if(sc) sc.innerHTML = [{ k:'Verkaufte Sets', v: totalSets }, { k:'Gesamtumsatz', v: euro(rev) }, { k:'Reingewinn', v: euro(net) }, { k:'Ø Marge / Rotation', v: `${avgMargin}% · ${avgDays}d` }].map(c => `<div class="stat-card"><div class="k">${c.k}</div><div class="v">${esc(c.v)}</div></div>`).join('');
  const monthly = new Map();
  ys.forEach(s => {
    const sd = s.saleDate || today(), key = sd.slice(0, 7);
    if(!monthly.has(key)) monthly.set(key, { name: fmtMonth(sd), year: key.slice(0, 4), sets:0, revenue:0, profit:0, psAmount:0 });
    const m = monthly.get(key), vk = num(s.salePrice), ek = num(s.purchaseTotal), n = num(s.netProfit);
    m.sets++; m.revenue += vk; m.profit += n;
    m.psAmount += s.hasProfitshare ? (typeof s.psEuro === 'number' ? s.psEuro : Math.max(0, Math.max(0, vk - ek) - n)) : 0;
  });
  const rows = [...monthly.entries()].sort((a, b) => b[0].localeCompare(a[0])), mtt = g('monthTable');
  if(mtt) mtt.innerHTML = rows.length
    ? `<thead><tr><th>Monat</th><th>Jahr</th><th style="text-align:center;">Sets</th><th>Umsatz</th><th>Reingewinn</th><th style="color:var(--warn);">Profitshare</th></tr></thead><tbody>${rows.map(([k, d]) => `<tr><td><b>${esc(d.name.split(' ')[0])}</b></td><td>${esc(d.year)}</td><td style="text-align:center;"><span class="chip stack">${d.sets}</span></td><td><b>${euro(d.revenue)}</b></td><td style="color:${d.profit >= 0 ? 'var(--success)' : 'var(--err)'}; font-weight:800;">${d.profit >= 0 ? '+' : ''}${euro(d.profit)}</td><td style="color:var(--warn); font-weight:700;">${d.psAmount > 0 ? euro(d.psAmount) : '–'}</td></tr>`).join('')}</tbody>`
    : '<tbody><tr><td class="empty">Keine Verkaufsdaten vorhanden.</td></tr></tbody>';
};

// ==================== TERMINE ====================
window.renderTermine = function(){
  const c = g('terminContent'); if(!c) return;
  if(!state.termine?.length){ c.innerHTML = '<div class="empty">Keine Termine.</div>'; return; }
  const ts = t => new Date(`${t.datum}T${t.uhrzeit || '00:00'}:00`).getTime() || 0;
  c.innerHTML = [...state.termine].sort((a, b) => ts(b) - ts(a)).map(t => {
    const col = t.art === 'Verkauf' ? 'var(--success)' : (t.art === 'Lieferung' ? 'var(--warn)' : 'var(--primary)');
    return `<div class="card" style="margin-bottom:var(--sp3); border-left:4px solid ${col};"><div class="card-body" style="padding:var(--sp3);"><div style="display:flex; justify-content:space-between; align-items:flex-start;"><div><span class="chip" style="font-weight:700; padding:2px 8px; margin-right:6px;">${esc(t.art)}</span><b>${esc(t.name)}</b></div><span style="font-size:12px; font-weight:600;">${esc(fmtDate(t.datum))} · ${esc(t.uhrzeit)} Uhr</span></div>${t.ort ? `<div style="font-size:12px; color:var(--muted); margin-top:6px;">📍 Ort: <b style="color:var(--text);">${esc(t.ort)}</b></div>` : ''}<div style="display:flex; gap:8px; margin-top:8px;">${t.ort ? `<button type="button" class="btn btn-ghost" style="padding:2px 8px; font-size:11px; width:auto;" onclick="window.open('https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(t.ort)}','_blank','noopener')">🗺️ Maps</button>` : ''}<button type="button" class="btn btn-danger" style="padding:2px 8px; font-size:11px; width:auto;" onclick="window.deleteTermin(${J(t.id)})">🗑 Löschen</button></div></div></div>`;
  }).join('');
};
window.deleteTermin = function(id){ tomb(id); state.termine = state.termine.filter(t => t.id !== id); save(); window.renderTermine(); };
function submitTerminForm(e){
  e.preventDefault();
  if(!gVal('terminName').trim() || !gVal('terminDatum')) return toast('Name und Datum sind nötig.');
  state.termine.unshift({ id: uid(), art: gVal('terminArt'), name: gVal('terminName').trim(), ort: gVal('terminOrt').trim(), datum: gVal('terminDatum'), uhrzeit: gVal('terminUhrzeit') });
  save(); toast('Termin gespeichert ✓'); e.target.reset(); setVal('terminDatum', today()); window.renderTermine();
}
function populateUhrzeit(){
  const s = g('terminUhrzeit'); if(!s) return;
  let h = '<option value="" disabled selected>Zeit wählen</option>';
  for(let i = 7; i <= 23; i++){ const hh = pad2(i); h += `<option value="${hh}:00">${hh}:00 Uhr</option><option value="${hh}:30">${hh}:30 Uhr</option>`; }
  s.innerHTML = h; if(g('terminDatum') && !g('terminDatum').value) setVal('terminDatum', today());
}

// ==================== ROUTENPLANER (Geocode-Cache, Throttling, Race-sicher) ====================
let routeWaypoints = [], routeRun = 0;
const KNOWN_GEO = {
  'josephstr': { lat:53.5714, lon:10.0760 }, 'wunderbrunnen': { lat:53.6405, lon:9.9160 }, 'ikea schnelsen': { lat:53.6405, lon:9.9160 },
  'schnelsen': { lat:53.6405, lon:9.9160 }, 'halstenbek': { lat:53.6265, lon:9.8785 }, 'padel amigos': { lat:53.6265, lon:9.8785 },
  'gasstraße': { lat:53.5570, lon:9.9150 }, 'bahrenfeld': { lat:53.5570, lon:9.9150 }, 'große bergstraße': { lat:53.5513, lon:9.9482 },
  'ikea altona': { lat:53.5513, lon:9.9482 }, 'altona': { lat:53.5513, lon:9.9482 }, 'alsterdorfer markt': { lat:53.6060, lon:10.0120 },
  'alsterdorf': { lat:53.6060, lon:10.0120 }, 'unterer landweg': { lat:53.5049, lon:10.0886 }, 'ikea moorfleet': { lat:53.5049, lon:10.0886 },
  'moorfleet': { lat:53.5049, lon:10.0886 }, 'havighorster weg': { lat:53.4880, lon:10.1980 }, 'p3 padel': { lat:53.4880, lon:10.1980 }, 'bergedorf': { lat:53.4880, lon:10.1980 }
};
const HAMBURG_CENTER = { lat:53.5511, lon:9.9937 };
const geoCache = (() => { try{ return JSON.parse(localStorage.getItem('geoCache') || '{}'); }catch(e){ return {}; } })();
const persistGeo = () => { try{ localStorage.setItem('geoCache', JSON.stringify(geoCache)); }catch(e){} };
let lastGeoCall = 0;

function getPredefinedCoords(raw){
  const s = String(raw || '').toLowerCase().replace(/[,.-]/g, ' ').replace(/\s+/g, ' ').trim(); if(!s) return null;
  if(s.includes('kieler')){
    const nr = parseInt((s.match(/\b\d+\b/) || [0])[0]);
    return nr >= 350 ? { lat:53.5975, lon:9.9230 } : nr >= 180 ? { lat:53.5850, lon:9.9380 } : { lat:53.5680, lon:9.9510 };
  }
  for(const [k, v] of Object.entries(KNOWN_GEO)) if(s.includes(k)) return v;
  return null;
}
// Liefert { lat, lon, approx } – approx=true, wenn nur grob geschätzt werden konnte
async function fetchCoordinates(addressText){
  const raw = String(addressText || '').trim().toLowerCase(); if(!raw) return null;
  if(geoCache[raw]) return geoCache[raw];
  const pre = getPredefinedCoords(raw); if(pre) return pre;
  try{
    const wait = 1100 - (Date.now() - lastGeoCall); if(wait > 0) await new Promise(r => setTimeout(r, wait)); // Nominatim: max. 1 Anfrage/Sek.
    lastGeoCall = Date.now();
    const q = encodeURIComponent(/hamburg|halstenbek/.test(raw) ? raw : raw + ', Hamburg');
    const data = await fetchJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}`, {}, 8000);
    if(data?.length){ const c = { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) }; geoCache[raw] = c; persistGeo(); return c; }
  }catch(e){}
  return { ...HAMBURG_CENTER, approx: true };
}
function calcRealRoadInfo(c1, c2){
  if(!c1 || !c2) return { km:12, min:20 };
  const R = 6371, rad = Math.PI / 180, dLat = (c2.lat - c1.lat) * rad, dLon = (c2.lon - c1.lon) * rad;
  const a = Math.sin(dLat/2) ** 2 + Math.cos(c1.lat * rad) * Math.cos(c2.lat * rad) * Math.sin(dLon/2) ** 2;
  const km = Math.max(1, Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * CONFIG.ROAD_FACTOR));
  return { km, min: Math.max(2, Math.round(km / CONFIG.AVG_KMH * 60) + 2) };
}
window.saveCustomHome = function(val){
  if(!val || !val.trim()) return;
  state.master.homeAddress = val.trim(); save(); toast('Standard-Startadresse gespeichert ✓'); window.calcRoutePage();
};
window.addRouteWaypoint = function(addr = ''){ routeWaypoints.push(addr); window.renderRouteWaypoints(); if(addr) toast('Stopp hinzugefügt ✓'); window.calcRoutePage(); };
window.removeRouteWaypoint = function(idx){ routeWaypoints.splice(idx, 1); window.renderRouteWaypoints(); window.calcRoutePage(); };
window.setRouteWaypoint = function(idx, val){ routeWaypoints[idx] = val; window.calcRoutePage(); };
window.renderRouteWaypoints = function(){
  const c = g('routeWaypointsContainer'); if(!c) return;
  c.innerHTML = routeWaypoints.map((w, idx) => `<div style="display:flex; gap:6px; margin-top:6px; align-items:center;"><input type="text" class="input" style="font-size:12px;" value="${esc(w)}" placeholder="Zwischenstopp..." onchange="window.setRouteWaypoint(${idx}, this.value)"><button type="button" class="btn btn-danger" style="width:auto; padding:4px 8px;" onclick="window.removeRouteWaypoint(${idx})">✕</button></div>`).join('');
};
window.renderRouteFavorites = function(){
  const chipsBar = g('routeFavoriteChipsBar'), mgmt = g('routeFavoritesManagementList'), favs = state.master?.favoriteSpots || [];
  if(chipsBar) chipsBar.innerHTML = favs.length ? favs.map(f => `<span class="chip" style="cursor:pointer;" onclick="window.setRouteDestAddress(${J(f.addr)})">📍 ${esc(f.name)}</span>`).join('') : '<span class="muted" style="font-size:11px;">Keine Favoriten hinterlegt. Klicke auf "✚ Neuer Favorit".</span>';
  if(mgmt) mgmt.innerHTML = favs.length ? favs.map((f, idx) => `<div style="display:flex; justify-content:space-between; align-items:center; background:var(--surface2); padding:8px 12px; border-radius:6px; border:1px solid var(--border); margin-bottom:4px; gap:8px;"><div style="min-width:0; flex:1;"><b style="font-size:13px; color:var(--text);">${esc(f.name)}</b><div style="font-size:11px; color:var(--muted); text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">${esc(f.addr)}</div></div><div style="display:flex; gap:4px; flex-shrink:0;"><button type="button" class="btn btn-ghost" style="padding:3px 7px; font-size:11px;" onclick="window.setRouteDestAddress(${J(f.addr)})">Ziel</button><button type="button" class="btn btn-ghost" style="padding:3px 7px; font-size:11px;" onclick="window.addRouteWaypoint(${J(f.addr)})">✚ Stopp</button><button type="button" class="btn btn-ghost" style="padding:3px 7px; font-size:11px;" onclick="window.editFavoriteSpot(${idx})">✏️</button><button type="button" class="btn btn-danger" style="padding:3px 7px; font-size:11px;" onclick="window.deleteFavoriteSpot(${idx})">🗑</button></div></div>`).join('') : '<div class="empty" style="padding:10px;">Noch keine Favoriten gespeichert.</div>';
};
window.setRouteDestAddress = function(addr){ const d = g('routeDestInput'); if(d){ d.value = addr; window.calcRoutePage(); toast('Zieladresse übernommen ✓'); } };
window.promptAddFavoriteSpot = function(){
  const name = prompt('Name des neuen Favoriten (z.B. Padel Amigos, IKEA Schnelsen, FitX):'); if(!name || !name.trim()) return;
  const addr = prompt(`Exakte Adresse für "${name}":`); if(!addr || !addr.trim()) return;
  state.master.favoriteSpots.push({ name: name.trim(), addr: addr.trim() });
  save(); window.renderRouteFavorites(); toast(`Favorit "${name}" gespeichert ✓`); window.calcRoutePage();
};
window.editFavoriteSpot = function(idx){
  const cur = state.master?.favoriteSpots?.[idx]; if(!cur) return;
  const newName = prompt('Name des Favoriten bearbeiten:', cur.name); if(newName === null) return;
  const newAddr = prompt(`Adresse für "${newName || cur.name}" bearbeiten:`, cur.addr); if(newAddr === null) return;
  const addrChanged = (newAddr.trim() || cur.addr) !== cur.addr;
  cur.name = newName.trim() || cur.name; cur.addr = newAddr.trim() || cur.addr;
  if(addrChanged){ delete cur.lat; delete cur.lon; }
  save(); window.renderRouteFavorites(); toast('Favorit aktualisiert ✓'); window.calcRoutePage();
};
window.deleteFavoriteSpot = function(idx){
  if(!confirm('Diesen Favoriten entfernen?')) return;
  state.master.favoriteSpots.splice(idx, 1); save(); window.renderRouteFavorites(); toast('Favorit entfernt ✓'); window.calcRoutePage();
};
window.calcRoutePage = async function(){
  const run = ++routeRun, res = g('routeCalculationResult'), dest = gVal('routeDestInput').trim();
  if(!dest){ if(res) res.innerHTML = ''; return; }
  const start = gVal('routeStartInput').trim() || state.master?.homeAddress || CONFIG.HOME_DEFAULT;
  if(res) res.innerHTML = '<div style="padding:10px; text-align:center; color:var(--muted); font-size:12px;">⏳ Berechne Koordinaten, Entfernungen & Fahrzeiten…</div>';
  const stops = routeWaypoints.filter(w => w && w.trim());
  const startC = await fetchCoordinates(start); if(run !== routeRun) return;
  const destC = await fetchCoordinates(dest); if(run !== routeRun) return;
  const stopCs = [];
  for(const st of stops){ stopCs.push(await fetchCoordinates(st)); if(run !== routeRun) return; }
  let totalKm = 0, totalMin = 0, prev = startC;
  for(const c of [...stopCs, destC, startC]){ const leg = calcRealRoadInfo(prev, c); totalKm += leg.km; totalMin += leg.min; prev = c; }
  const approx = [startC, destC, ...stopCs].some(c => c?.approx);
  const cost = totalKm * CONFIG.ENERGY.kwhPerKm * CONFIG.ENERGY.eurPerKwh;

  let favHtml = '';
  const favs = state.master?.favoriteSpots || [];
  if(favs.length && destC){
    const calc = []; let changed = false;
    for(const f of favs){
      let c = (typeof f.lat === 'number' && typeof f.lon === 'number') ? { lat:f.lat, lon:f.lon } : await fetchCoordinates(f.addr);
      if(run !== routeRun) return;
      if(c && !c.approx && f.lat === undefined){ f.lat = c.lat; f.lon = c.lon; changed = true; }
      const info = calcRealRoadInfo(destC, c); calc.push({ ...f, ...info, isClose: info.km <= CONFIG.NEARBY_KM, approx: c?.approx });
    }
    if(changed) save(true);
    calc.sort((a, b) => a.km - b.km);
    favHtml = `<div style="margin-top:12px; border-top:1px solid var(--border); padding-top:10px;"><div style="font-weight:800; font-size:11px; text-transform:uppercase; color:var(--muted); margin-bottom:6px;">📍 Entfernung & Fahrzeit vom Ziel zu deinen Favoriten:</div><div style="display:grid; gap:5px;">${calc.map(f => `<div style="display:flex; justify-content:space-between; align-items:center; background:var(--bg); padding:6px 10px; border-radius:6px; border:1px solid ${f.isClose ? 'var(--success)' : 'var(--border)'}; font-size:11px;"><div style="min-width:0; flex:1; margin-right:8px;"><b>${esc(f.name)}:</b> ca. <span style="font-weight:800; color:${f.isClose ? 'var(--success)' : 'var(--text)'};">${f.km} km</span> · <span style="font-weight:700; color:var(--muted);">${f.min} Min.</span>${f.approx ? ' <span title="Adresse nicht gefunden – grob geschätzt">⚠</span>' : ''}${f.isClose ? ' <span class="chip stack" style="font-size:9px; padding:1px 6px; color:var(--success); border-color:var(--success); margin-left:4px;">In der Nähe!</span>' : ''}</div><button type="button" class="btn btn-ghost" style="padding:2px 8px; font-size:10px; white-space:nowrap;" onclick="window.addRouteWaypoint(${J(f.addr)})">✚ Als Stopp</button></div>`).join('')}</div></div>`;
  }
  const mapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(start)}&destination=${encodeURIComponent(start)}&waypoints=${encodeURIComponent([...stops, dest].join('|'))}`;
  if(res) res.innerHTML = `<div style="background:var(--surface2); padding:12px; border-radius:8px; border:1px solid var(--border); font-size:12px;"><div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;"><b>Rundreise: ca. ${totalKm} km · ${totalMin} Min. Fahrzeit</b><span style="font-weight:700; color:var(--text);">⚡ Stromkosten: ${euro(cost)}</span></div><div style="font-size:11px; color:var(--muted); margin-bottom:6px;">Start & Ende: <b>${esc(start)}</b></div>${approx ? '<div style="font-size:11px; color:var(--warn); margin-bottom:6px;">⚠ Mindestens eine Adresse wurde nicht gefunden – Werte sind grob geschätzt.</div>' : ''}${favHtml}<button type="button" class="btn btn-primary" style="margin-top:10px; width:100%; font-weight:700;" onclick="window.open(${esc(JSON.stringify(mapsUrl))},'_blank','noopener')">🗺️ In Google Maps öffnen</button></div>`;
};

// ==================== STAMMDATEN ====================
window.updateMasterForm = function(){
  const cat = gVal('masterType'), grpSel = g('masterGroup'), typSel = g('masterProdType'), artSel = g('masterArticle');
  const mfG = document.querySelector('.mf-grp'), mfT = document.querySelector('.mf-typ'), mfA = document.querySelector('.mf-art'), catObj = state.master?.catalog || {};
  const prevGrp = grpSel ? grpSel.value : '', prevTyp = typSel ? typSel.value : '', prevArt = artSel ? artSel.value : '';
  if(grpSel){ fillSel(grpSel, Object.keys(catObj).sort(sortKeys), 'Gruppe wählen…'); grpSel.value = prevGrp; }
  if(mfG) mfG.style.display = (cat !== 'groups') ? 'grid' : 'none';
  const selGrp = grpSel ? grpSel.value : '';
  if(typSel){ fillSel(typSel, (selGrp && catObj[selGrp]) ? Object.keys(catObj[selGrp]).sort(sortKeys) : [], 'Produkttyp wählen…'); typSel.value = prevTyp; }
  if(mfT) mfT.style.display = (cat === 'articles' || cat === 'sizes' || cat === 'colors') ? 'grid' : 'none';
  const selTyp = typSel ? typSel.value : '';
  if(artSel){ fillSel(artSel, (selGrp && selTyp && catObj[selGrp]?.[selTyp]?.articles) || [], 'Artikel wählen…'); artSel.value = prevArt; }
  if(mfA) mfA.style.display = (cat === 'sizes' || cat === 'colors') ? 'grid' : 'none';
};
function submitMasterForm(e){
  e.preventDefault();
  const cat = gVal('masterType'), val = gVal('masterValue').trim(); if(!val) return toast('Bitte Wert eingeben.');
  const c = state.master.catalog, gr = gVal('masterGroup'), t = gVal('masterProdType');
  const ensure = () => { if(!c[gr]) c[gr] = {}; if(!c[gr][t]) c[gr][t] = { articles:[], sizes:[], colors:[] }; return c[gr][t]; };
  if(cat === 'groups'){ if(!c[val]) c[val] = {}; }
  else if(cat === 'producttypes'){ if(!gr) return toast('Bitte Gruppe wählen.'); if(!c[gr]) c[gr] = {}; if(!c[gr][val]) c[gr][val] = { articles:[], sizes:[], colors:[] }; }
  else if(cat === 'articles'){ if(!gr || !t) return toast('Gruppe & Typ nötig.'); const o = ensure(); if(!o.articles.includes(val)) o.articles.push(val); }
  else if(cat === 'sizes' || cat === 'colors'){ if(!gr || !t) return toast('Gruppe & Typ nötig.'); const o = ensure(), k = cat; o[k] = o[k] || []; if(!o[k].includes(val)) o[k].push(val); }
  save(); window.updateMasterForm(); window.renderAllQuick(); window.renderMaster(); toast('Stammdaten gespeichert ✓'); setVal('masterValue', '');
}
window.renderMaster = function(){
  window.renderMasterImageSection();
  const c = g('masterContent'); if(!c) return;
  const cat = state.master?.catalog || {};
  c.innerHTML = Object.keys(cat).sort(sortKeys).map(grp => {
    const gl = state.master.groupLogos?.[grp];
    return `<div class="card" style="margin-bottom:var(--sp3);"><div class="card-head" style="display:flex; justify-content:space-between; align-items:center;"><div style="display:flex; align-items:center; gap:8px;">${isValidImage(gl) ? `<img src="${esc(gl)}" style="width:36px;height:36px;border-radius:6px;object-fit:cover;" alt="">` : ''}<b>${esc(grp)}</b></div><div><button type="button" class="btn btn-ghost" style="padding:2px 8px; font-size:11px;" onclick="window.setGroupLogo(${J(grp)})">🖼 Logo</button><button type="button" class="btn btn-danger" style="padding:2px 8px; font-size:11px;" data-rm="group" data-grp="${esc(grp)}">🗑</button></div></div><div class="card-body">${Object.keys(cat[grp] || {}).sort(sortKeys).map(tp => `<div style="margin-bottom:6px;"><b>🏷 ${esc(tp)}:</b> <span class="muted">${esc((cat[grp][tp].articles || []).join(', '))}</span></div>`).join('')}</div></div>`;
  }).join('');
};

// ==================== SET-BADGES ====================
let activeSetTab = 'matches', setFilterCategory = '';
window.selectedRuleKorpusse = new Set();
window.openSetBadgesModal = function(filterCat = ''){
  setFilterCategory = filterCat || '';
  const m = g('setBadgesModal'); if(!m) return;
  m.classList.add('show'); m.style.display = 'flex';
  window.populateRuleKorpusSelect(); window.setSetBadgesTab('matches');
};
window.closeSetBadgesModal = function(){ setFilterCategory = ''; const m = g('setBadgesModal'); if(m){ m.classList.remove('show'); m.style.display = 'none'; } };
window.populateRuleKorpusSelect = function(){
  const cont = g('ruleKorpusContainer'); if(!cont) return;
  cont.innerHTML = Object.keys(BESTA_KORPUS_MODELS).map(m => { const s = window.selectedRuleKorpusse.has(m); return `<span class="chip ${s ? 'active' : ''}" style="cursor:pointer;" onclick="window.toggleRuleKorpusChip(${J(m)})">${s ? '✓ ' : ''}${esc(m)}</span>`; }).join('');
};
window.toggleRuleKorpusChip = function(m){ const s = window.selectedRuleKorpusse; s.has(m) ? s.delete(m) : s.add(m); window.populateRuleKorpusSelect(); };
window.setSetBadgesTab = function(tab){
  activeSetTab = tab;
  const on = tab === 'matches', show = (id, v) => { const el = g(id); if(el) el.style.display = v ? 'block' : 'none'; };
  show('viewPossibleSetsMatches', on); show('viewPossibleSetsRules', !on);
  const a = g('tabBtnPossibleSets'), b = g('tabBtnSetRules'); if(a) a.className = on ? 'btn btn-primary' : 'btn btn-ghost'; if(b) b.className = on ? 'btn btn-ghost' : 'btn btn-primary';
  on ? window.renderPossibleSets() : window.renderSetRulesList();
};
window.saveNewSetRule = function(){
  const customText = gVal('ruleNamePattern').trim(); if(!customText) return toast('Bitte den anzuzeigenden Text eingeben.');
  state.master.setRules.push({ id: 'rule_' + uid(), customText, doorSize: String(gVal('ruleDoorSize') || '64'), doorCount: Math.max(1, parseInt(gVal('ruleDoorCount')) || 2), korpusModels: Array.from(window.selectedRuleKorpusse) });
  save(); toast('Badge-Regel gespeichert ✓'); setVal('ruleNamePattern', '');
  window.selectedRuleKorpusse.clear(); window.populateRuleKorpusSelect(); window.renderSetRulesList(); window.renderOpenSetBadgesBanner();
};
window.deleteSetRule = function(id){
  if(!confirm('Diese Badge-Regel wirklich löschen?')) return;
  state.master.setRules = state.master.setRules.filter(r => r.id !== id);
  save(); window.renderSetRulesList(); window.renderOpenSetBadgesBanner(); toast('Regel gelöscht ✓');
};
const ruleDoorSize = r => String(r.doorSize || (r.reqs?.['38'] > 0 ? '38' : (r.reqs?.['26'] > 0 ? '26' : '64'))).trim();
const ruleKorpusse = r => Array.isArray(r.korpusModels) ? r.korpusModels : (r.korpusModel ? [r.korpusModel] : (r.model ? [r.model] : []));
window.renderSetRulesList = function(){
  const cont = g('setRulesList'); if(!cont) return;
  const rules = state.master.setRules || [];
  const note = '<div style="font-size:11px; color:var(--muted); margin-bottom:8px;">Ein Set = Korpus + Türen <b>eines Modells in einer Farbe</b>. Angezeigt werden <b>nur Korpusse, die zu einer deiner Regeln passen</b> (z. B. Longboard = 3× Gr. 64, TV Bank 120 = 2× Gr. 38) – Einzelkorpusse 60 cm erscheinen also nicht. Kombis: <b>Longboard 180 = Korpus 120 + Korpus 60 + Deckplatte 180</b> und <b>240 = zwei Korpusse mit zusammen 240 cm + Deckplatte 240</b> (z. B. 2× TV Bank 120 → TV Bank 240) (Deckplatten unter Besta → Korpusse).</div>';
  cont.innerHTML = note + (rules.length ? rules.map(r => {
    const dSz = ruleDoorSize(r), dCnt = Math.max(1, parseInt(r.doorCount || r.reqs?.[dSz] || 2)), kList = ruleKorpusse(r);
    return `<div style="background:var(--surface2); border:1px solid var(--border); border-radius:8px; padding:10px 12px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; gap:10px;"><div><b style="font-size:13px; color:var(--text);">„${esc(r.customText || r.pattern || r.namePattern || 'Eigenes Set')}“</b><div style="font-size:11px; color:var(--muted); margin-top:3px;">Bedingung: <b>Mind. ${dCnt}x Türen</b> gleicher Farbe in <b>Gr. ${esc(dSz)}</b>${kList.length ? `<br>Korpusse: <b>${esc(kList.join(', '))}</b>` : ' (Nur Türen)'}</div></div><button type="button" class="btn btn-danger" style="padding:4px 8px; font-size:11px; min-height:26px;" onclick="window.deleteSetRule(${J(r.id)})">🗑</button></div>`;
  }).join('') : '<div class="empty">Keine Badge-Regeln hinterlegt.</div>');
};
// ==================== SET-ASSISTENT ====================
// Regel-Logik: ein Set = Korpus (oder Kombination) + Türen EINES Modells in EINER Farbe.
// Türen pro Korpus aus den Maßen: Spalten à 60 cm; Höhe 64 → 1× Gr. 64 oder Gr. 38 + Gr. 26 je Spalte; Höhe 38 → Gr. 38.
// Kombination: zwei Korpusse gleicher Höhe/Tiefe/Farbe + Deckplatte mit der Summe der Breiten (z. B. 120 + 60 + Deckplatte 180).
let setMixed = false, setOnlyMatch = false;
const COL_W = 60, TITLE_MAX = 65;

function korpusGeom(model){
  const def = BESTA_KORPUS_MODELS[model]; if(!def) return null;
  const [h, t, w] = def.dim.split('x').map(s => parseInt(s.trim()));   // interne Schreibweise: H x T x B
  const cols = Math.max(1, Math.round(w / COL_W)), levels = h >= 190 ? 3 : (h >= 120 ? 2 : 1);
  return { h, t, w, cols, levels, slots: cols * levels };
}
const needsSig = needs => Object.keys(needs).sort().map(k => k + ':' + needs[k]).join(',');
const needsLabel = needs => Object.keys(needs).sort((a, b) => b - a).map(sz => `${needs[sz]}× Gr. ${sz}`).join(' + ');
const ruleCount = r => Math.max(1, parseInt(r.doorCount || r.reqs?.[ruleDoorSize(r)] || 2));
const ruleName = r => String(r.customText || r.pattern || r.namePattern || '').trim();
// Name der passenden Regel (z. B. „TV Bank 180“ für 3× Gr. 38) – nur zur Anzeige
function ruleLabel(needs, models){
  const sizes = Object.keys(needs); if(sizes.length !== 1) return '';
  const r = (state.master.setRules || []).find(x => ruleDoorSize(x) === sizes[0] && ruleCount(x) === needs[sizes[0]] && (!ruleKorpusse(x).length || models.some(m => ruleKorpusse(x).includes(m))));
  return r ? ruleName(r) : '';
}
const mainNeeds = (h, slots) => (h <= 40 ? { '38': slots } : { '64': slots });
// Passt ein Korpus (oder die Kombi) zu einer deiner Regeln? → Name der Regel, sonst ''
function korpusRule(models, h, slots){
  const rules = state.master.setRules || [], need = mainNeeds(h, slots), sz = Object.keys(need)[0];
  const r = rules.find(x => ruleKorpusse(x).length ? models.every(m => ruleKorpusse(x).includes(m)) : (ruleDoorSize(x) === sz && ruleCount(x) === need[sz]));
  return r ? (ruleName(r) || needsLabel(need)) : '';
}
function variantsFor(h, slots, models){
  const list = [], add = needs => { const sig = needsSig(needs); if(!list.some(v => v.sig === sig)) list.push({ sig, needs }); };
  if(h <= 40) add({ '38': slots });
  else {
    const ks = setMixed ? Array.from({ length: slots + 1 }, (_, i) => i) : [0, slots];
    ks.forEach(k => { const n = {}; if(slots - k > 0) n['64'] = slots - k; if(k > 0){ n['38'] = k; n['26'] = k; } add(n); });
  }
  if(models.length === 1) (state.master.setRules || []).forEach(r => {   // Regeln MIT gewähltem Korpus ergänzen dessen Varianten
    if(ruleKorpusse(r).includes(models[0])) add({ [ruleDoorSize(r)]: ruleCount(r) });
  });
  return list;
}
function doorStock(){
  const m = new Map();
  state.open.forEach(i => {
    if(!i || norm(i.group) !== 'besta' || !/tür|tuer/.test(norm(i.productType)) || !i.instances?.length) return;
    const key = `${norm(i.article)}|${norm(i.color || 'Weiß')}`;
    let e = m.get(key); if(!e){ e = { art: i.article, color: i.color || 'Weiß', qty: {}, items: [] }; m.set(key, e); }
    const sz = digits(i.size); e.qty[sz] = (e.qty[sz] || 0) + i.instances.length; e.items.push(i);
  });
  return [...m.values()];
}
// Türen eines Modells/einer Farbe, älteste zuerst
function resolveDoors(e, needs, exclude){
  if(!e) return null;
  const insts = [];
  for(const [sz, n] of Object.entries(needs)){
    const pool = [];
    e.items.forEach(it => { if(digits(it.size) === sz) (it.instances || []).forEach(inst => { if(!exclude || !exclude.has(inst.id)) pool.push({ item: it, inst }); }); });
    pool.sort((a, b) => String(a.inst.entryDate || '9999').localeCompare(String(b.inst.entryDate || '9999')));
    if(pool.length < n) return null;
    insts.push(...pool.slice(0, n));
  }
  return { insts };
}
function doorOption(e, needs, ovp){
  const r = resolveDoors(e, needs); if(!r) return null;
  let ek = 0, days = 0, ovpSum = 0, ovpOk = true; const defects = new Set();
  r.insts.forEach(p => { ek += num(p.inst.purchasePrice); days = Math.max(days, calcDays(p.inst.entryDate)); if(p.inst.defect) defects.add(String(p.inst.defect).trim()); });
  Object.entries(needs).forEach(([sz, n]) => { const o = num(ovp[`${e.art}_${sz}`]); if(o > 0) ovpSum += o * n; else ovpOk = false; });
  return { ek, days, ovp: ovpOk ? ovpSum : 0, defects: [...defects] };
}
// ---------- Deckplatten ----------
const isPlate = i => i && norm(i.group) === 'besta' && norm(i.productType).includes('deckplatte');
function plateStock(){
  const m = new Map();
  state.open.forEach(i => {
    if(!isPlate(i) || !i.instances?.length) return;
    const key = `${digits(i.size)}|${norm(i.color || 'Weiß')}`;
    let e = m.get(key); if(!e){ e = { width: digits(i.size), color: i.color || 'Weiß', qty: 0, items: [] }; m.set(key, e); }
    e.qty += i.instances.length; e.items.push(i);
  });
  return [...m.values()];
}
function pickPlate(width, color, exclude){
  const pool = [];
  state.open.forEach(i => { if(isPlate(i) && digits(i.size) === String(width) && norm(i.color || 'Weiß') === norm(color)) (i.instances || []).forEach(inst => { if(!exclude || !exclude.has(inst.id)) pool.push({ item: i, inst }); }); });
  pool.sort((a, b) => String(a.inst.entryDate || '9999').localeCompare(String(b.inst.entryDate || '9999')));
  return pool[0] || null;
}
const getPlateQty = (w, c) => state.open.reduce((s, i) => s + (isPlate(i) && digits(i.size) === String(w) && norm(i.color || 'Weiß') === norm(c) ? (i.instances || []).length : 0), 0);
window.changeBestaPlateQty = function(w, d){
  const c = window.bestaGlobalKorpusColor || 'Weiß';
  if(d > 0){
    const ek = ekGet(`platte_${w}`, 0), pl = { group:'Besta', productType:'Deckplatte', article:'Deckplatte', size:String(w), color:c, defect:'', purchasePrice:ek, profitshare:false, entryDate:today() };
    const k = stackKey(pl); let ex = state.open.find(x => x && stackKey(x) === k);
    if(!ex){ ex = { id: uid(), ...pl, instances: [] }; state.open.unshift(ex); }
    ex.instances.push({ id: uid(), purchasePrice: ek, profitshare: false, entryDate: today(), defect: '' });
    toast(`+1 Deckplatte ${w} (${c}) · EK: ${euro(ek)}`);
  } else {
    const p = pickPlate(w, c); if(!p) return;
    p.item.instances = p.item.instances.filter(x => x.id !== p.inst.id); tomb(p.inst.id); toast(`-1 Deckplatte ${w} (${c})`);
  }
  touch(); save(); window.renderBestaManager(); window.renderOpen();
};
window.setBestaPlateDefaultEk = (w, val) => ekSet(`platte_${w}`, val);
function plateSectionHtml(col){
  const sizes = [...new Set(['180', '240', ...plateStock().map(p => p.width)])].sort((a, b) => a - b);
  const cells = sizes.map(w => { const cnt = getPlateQty(w, col); if(window.bestaHideZero && cnt === 0) return '';
    return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;background:var(--bg);padding:4px 8px;border-radius:6px;border:1px solid var(--border);" class="${cnt === 0 ? 'is-zero' : ''}"><div style="display:flex;justify-content:space-between;width:100%;align-items:center;gap:6px;"><span style="font-size:11px;font-weight:700;color:var(--muted);">${esc(w)} cm</span><div class="ek-above-wrap" style="margin-bottom:0;"><span>EK</span><input type="number" step="0.5" class="ek-mini-input" style="width:38px;" value="${esc(ekGet(`platte_${w}`, 0))}" onchange="window.setBestaPlateDefaultEk(${J(w)}, this.value)"><span>€</span></div></div><div class="qty-ctrl"><button type="button" onclick="window.changeBestaPlateQty(${J(w)},-1)">-</button><span>${cnt}</span><button type="button" onclick="window.changeBestaPlateQty(${J(w)},1)">+</button></div></div>`; }).join('');
  return `<div style="margin-bottom:12px;background:var(--surface2);padding:10px;border-radius:8px;border:1px solid var(--border);"><div style="font-weight:800;color:var(--text);margin-bottom:8px;font-size:13px;text-transform:uppercase;">DECKPLATTE (${esc(col)})</div><div style="display:flex;gap:10px;flex-wrap:wrap;">${cells || '<div class="muted" style="font-size:12px;">Keine Deckplatten in dieser Farbe vorhanden.</div>'}</div></div>`;
}

function korpusInfo(model, color){
  const bom = BESTA_BOM[model]; let days = 0; const defects = new Set();
  for(const [pt, d] of Object.entries(bom)){
    const pool = [];
    state.open.forEach(i => { if(i && norm(i.group) === 'besta' && norm(i.productType).includes('bauteil') && norm(i.article) === norm(pt) && String(i.size || '').trim() === String(d.s).trim() && norm(i.color) === norm(color)) (i.instances || []).forEach(x => pool.push(x)); });
    pool.slice(0, d.q).forEach(x => { days = Math.max(days, calcDays(x.entryDate)); if(x.defect) defects.add(String(x.defect).trim()); });
  }
  return { ek: korpusCost(model, color, 0), days, defects: [...defects] };
}
const korpusColors = () => { const m = new Map(); state.open.forEach(i => { if(i && norm(i.group) === 'besta' && norm(i.productType).includes('bauteil') && i.color && i.instances?.length) m.set(norm(i.color), i.color); }); return [...m.values()].sort(sortKeys); };

let optCache = { inv: null, flags: '', val: null };
function buildSetOptions(){
  const flags = `${setMixed}|${setOnlyMatch}|${JSON.stringify(state.master.setRules || [])}`, cur = inv();
  if(optCache.inv === cur && optCache.flags === flags) return optCache.val;
  const stock = doorStock(), plates = plateStock(), ovp = state.master.doorOVP || {}, out = [];
  const sortOpts = o => o.sort((a, b) => (b.match - a.match) || (b.days - a.days) || sortKeys(a.art, b.art));
  // Optionen für eine Korpus-Basis (einzeln oder Kombination)
  const optionsFor = (keyBase, kc, h, slots, models, baseEk, baseDays, baseDefects) => {
    const options = [];
    variantsFor(h, slots, models).forEach(v => stock.forEach(e => {
      const match = norm(e.color) === norm(kc); if(setOnlyMatch && !match) return;
      const d = doorOption(e, v.needs, ovp); if(!d) return;
      options.push({ key: `${keyBase}|${norm(e.art)}|${norm(e.color)}|${v.sig}`, kcolor: kc, art: e.art, dcolor: e.color, needs: v.needs, rule: ruleLabel(v.needs, models), match,
        ek: baseEk + d.ek, days: Math.max(baseDays, d.days), ovp: d.ovp, defects: [...baseDefects, ...d.defects] });
    }));
    return sortOpts(options);
  };
  korpusColors().forEach(kc => {
    const avail = Object.keys(BESTA_KORPUS_MODELS).map(model => ({ model, geom: korpusGeom(model), poss: getBestaPoss(model, kc) })).filter(x => x.poss > 0);
    // 1) Einzelner Korpus
    const noRules = !(state.master.setRules || []).length;   // ohne Regeln: alles zeigen
    avail.forEach(({ model, geom, poss }) => {
      const label = korpusRule([model], geom.h, geom.slots); if(!label && !noRules) return;
      const ki = korpusInfo(model, kc);
      const options = optionsFor(`${model}|${norm(kc)}`, kc, geom.h, geom.slots, [model], ki.ek, ki.days, ki.defects);
      if(options.length) out.push({ kind: 'korpus', model, color: kc, korpusse: [model], poss, geom, kinfo: ki, label, options, maxDays: Math.max(...options.map(o => o.days)) });
    });
    // 2) Kombination: 2 Korpusse + Deckplatte (Breite = Summe)
    for(let i = 0; i < avail.length; i++) for(let j = i; j < avail.length; j++){
      const A = avail[i], B = avail[j], same = A.model === B.model;
      if(A.geom.h !== B.geom.h || A.geom.t !== B.geom.t || (same && A.poss < 2)) continue;
      const [big, small] = A.geom.w >= B.geom.w ? [A, B] : [B, A], W = big.geom.w + small.geom.w;
      // Erlaubte Kombis: Longboard 180 = 120 + 60 (Höhe 64) · 240 = zwei Korpusse mit zusammen 240 cm (z. B. 120 + 120, 180 + 60)
      const ok180 = W === 180 && big.geom.w === 120 && small.geom.w === 60 && big.geom.h === 64;
      if(!(ok180 || W === 240)) continue;
      const comboLabel = korpusRule([big.model, small.model], big.geom.h, big.geom.slots + small.geom.slots); if(!comboLabel && !noRules) continue;
      plates.filter(p => p.width === String(W)).forEach(pl => {
        const pPick = pickPlate(W, pl.color), ka = korpusInfo(big.model, kc), kb = korpusInfo(small.model, kc);
        const ek = korpusCost(big.model, kc, 0) + korpusCost(small.model, kc, same ? 1 : 0) + num(pPick?.inst?.purchasePrice);
        const days = Math.max(ka.days, kb.days, calcDays(pPick?.inst?.entryDate)), slots = big.geom.slots + small.geom.slots;
        const options = optionsFor(`combo|${big.model}|${small.model}|${norm(kc)}|${W}|${norm(pl.color)}`, kc, big.geom.h, slots, [big.model, small.model], ek, days, [...ka.defects, ...kb.defects]);
        if(!options.length) return;
        const poss = Math.min(same ? Math.floor(A.poss / 2) : Math.min(A.poss, B.poss), pl.qty);
        out.push({ kind: 'combo', label: comboLabel, model: `${big.model} + ${small.model}`, color: kc, korpusse: [big.model, small.model], plate: { width: String(W), color: pl.color }, poss,
          geom: { w: W, h: big.geom.h, t: big.geom.t, slots }, parts: [{ model: big.model, geom: big.geom }, { model: small.model, geom: small.geom }], kinfo: { ek, days }, options, maxDays: Math.max(...options.map(o => o.days)) });
      });
    }
  });
  out.sort((a, b) => b.maxDays - a.maxDays || sortKeys(a.model, b.model));
  optCache = { inv: cur, flags, val: out };
  return out;
}

// ---------- Anzeigentext ----------
const adCfg = () => Object.assign({ zustand: 'Gebraucht, siehe Fotos.', ort: 'Hamburg', extra: 'Privatverkauf – keine Garantie und keine Rücknahme.' }, state.master.adTemplate || {});
const cleanName = m => m.replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
const doorLines = o => Object.keys(o.needs).sort((a, b) => b - a).map(sz => `• ${o.needs[sz]}x Tür ${o.art} in ${o.dcolor}, 60 x ${sz} cm`);
const pickTitle = cands => cands.find(t => t.length <= TITLE_MAX) || cands[cands.length - 1].slice(0, TITLE_MAX);
function adContent(grp, o){
  const cfg = adCfg(), g = grp.geom, kc = grp.color, doorsT = `${o.art} ${o.dcolor}`, dims = `${g.w}x${g.h}x${g.t}`;
  let title, lines;
  if(grp.kind === 'combo'){
    const nDoors = Object.values(o.needs).reduce((s, n) => s + n, 0);
    title = pickTitle([`IKEA Besta ${dims} ${kc} + ${nDoors} Türen ${doorsT} mit Deckplatte`, `IKEA Besta ${dims} ${kc} + Türen ${doorsT} + Deckplatte`, `IKEA Besta ${g.w}x${g.h} ${kc} + ${doorsT} + Deckplatte`, `Besta ${g.w}x${g.h} ${doorsT} + Deckplatte`]);
    lines = [`IKEA Besta Kombination ${g.w} cm – 2 Korpusse mit durchgehender Deckplatte`, '', `Maße gesamt (B x H x T): ${g.w} x ${g.h} x ${g.t} cm, zzgl. Deckplatte`, '', 'Im Set enthalten:',
      ...grp.parts.map(p => `• 1x Besta Korpus ${cleanName(p.model)} in ${kc} (${p.geom.w} x ${p.geom.h} x ${p.geom.t} cm)`),
      `• 1x Deckplatte ${grp.plate.width} cm in ${grp.plate.color}`, ...doorLines(o), '', `Zustand: ${cfg.zustand}`];
  } else {
    const name = cleanName(grp.model);
    title = pickTitle([`IKEA Besta ${name} ${dims} ${kc} mit Türen ${doorsT}`, `IKEA Besta ${name} ${dims} ${kc} + ${doorsT}`, `IKEA Besta ${name} ${kc} + ${doorsT}`, `Besta ${name} ${kc} + ${doorsT}`, `Besta ${name} ${doorsT}`]);
    lines = [`IKEA Besta ${name} – Set mit Türen`, '', `Maße Korpus (B x H x T): ${g.w} x ${g.h} x ${g.t} cm`, '', 'Im Set enthalten:', `• 1x Besta Korpus ${name} in ${kc}`, ...doorLines(o), '', `Zustand: ${cfg.zustand}`];
  }
  if(o.defects.length) lines.push(`Hinweis: ${[...new Set(o.defects)].join('; ')}`);
  lines.push('', `Abholung in ${cfg.ort}.`); if(cfg.extra) lines.push(cfg.extra);
  return { title, text: lines.join('\n') };
}
function collectiveAd(grp){
  const cfg = adCfg(), prices = state.master.setPrices || {}, g = grp.geom;
  const opts = grp.options.map((o, i) => { const p = num(prices[o.key]); return `${i + 1}) ${needsLabel(o.needs)} ${o.art} (${o.dcolor})${p > 0 ? ' – ' + euro(p).replace(',00', '') : ''}`; });
  const isCombo = grp.kind === 'combo', name = isCombo ? `${g.w} cm Kombination mit Deckplatte` : cleanName(grp.model);
  const head = isCombo ? [`IKEA Besta Kombination ${g.w} cm in ${grp.color}`, `${grp.parts.map(p => cleanName(p.model) + ' ' + p.geom.w + ' cm').join(' + ')} + Deckplatte ${grp.plate.width} cm (${grp.plate.color})`] : [`IKEA Besta ${name} in ${grp.color}`];
  return { title: pickTitle([`IKEA Besta ${isCombo ? g.w + 'x' + g.h + 'x' + g.t + ' mit Deckplatte' : name + ' ' + g.w + 'x' + g.h + 'x' + g.t} ${grp.color} – Türen zur Auswahl`, `IKEA Besta ${g.w}x${g.h}x${g.t} ${grp.color} – Türen zur Auswahl`]),
    text: [...head, `Maße (B x H x T): ${g.w} x ${g.h} x ${g.t} cm`, '', 'Türen zur Auswahl (Preis jeweils komplett):', ...opts, '', 'Schreib mir einfach, welche Variante du möchtest.', '', `Zustand: ${cfg.zustand}`, `Abholung in ${cfg.ort}.`, cfg.extra].filter(x => x !== undefined && x !== null).join('\n') };
}

// ---------- Anzeigen-Register ----------
const liveAds = () => Object.entries(state.master.liveAds || {}).filter(([, v]) => v);
const doorEntry = (art, color) => doorStock().find(x => norm(x.art) === norm(art) && norm(x.color) === norm(color));
function liveAdFeasible(a){
  const ks = a.korpusse || (a.model ? [a.model] : []), cnt = {};
  ks.forEach(m => cnt[m] = (cnt[m] || 0) + 1);
  if(Object.entries(cnt).some(([m, n]) => getBestaPoss(m, a.kcolor) < n)) return false;
  if(a.plate && getPlateQty(a.plate.width, a.plate.color) < 1) return false;
  if(a.mode === 'mixed') return false;   // Altlast aus Zwischenversion
  return !!resolveDoors(doorEntry(a.art, a.dcolor), a.needs);
}
const staleLiveAds = () => liveAds().filter(([, a]) => !liveAdFeasible(a));
window.toggleAdLive = function(gi, oi){
  const grp = window.__setGroups?.[gi], o = grp?.options[oi]; if(!o) return;
  if(!state.master.liveAds) state.master.liveAds = {};
  if(state.master.liveAds[o.key]) state.master.liveAds[o.key] = null;   // null = gelöscht (bleibt beim Sync erhalten)
  else state.master.liveAds[o.key] = { korpusse: grp.korpusse, kcolor: grp.color, plate: grp.plate || null, art: o.art, dcolor: o.dcolor, needs: o.needs, title: adContent(grp, o).title, since: today() };
  save(); window.renderPossibleSets(); window.renderOpenSetBadgesBanner();
};
window.removeLiveAd = function(key){ if(state.master.liveAds) state.master.liveAds[key] = null; save(); window.renderPossibleSets(); window.renderOpenSetBadgesBanner(); toast('Anzeige aus dem Register entfernt ✓'); };

// ---------- Aktionen ----------
window.copyText = async function(str){
  try{ await navigator.clipboard.writeText(str); }
  catch(e){ const ta = document.createElement('textarea'); ta.value = str; ta.style.cssText = 'position:fixed;opacity:0;'; document.body.appendChild(ta); ta.select(); try{ document.execCommand('copy'); }catch(_){} document.body.removeChild(ta); }
  toast('In Zwischenablage kopiert ✓');
};
window.copyAd = function(gi, oi, what){
  const grp = window.__setGroups?.[gi]; if(!grp) return;
  const ad = oi < 0 ? collectiveAd(grp) : adContent(grp, grp.options[oi]);
  window.copyText(what === 'title' ? ad.title : ad.text);
};
window.setOptionPrice = function(gi, oi, val){
  const o = window.__setGroups?.[gi]?.options[oi]; if(!o) return;
  if(!state.master.setPrices) state.master.setPrices = {};
  const p = num(val); state.master.setPrices[o.key] = p > 0 ? p : null; save();
};
window.toggleSetMixed = function(){ setMixed = !setMixed; window.renderPossibleSets(); window.renderOpenSetBadgesBanner(); };
window.toggleSetOnlyMatch = function(){ setOnlyMatch = !setOnlyMatch; window.renderPossibleSets(); window.renderOpenSetBadgesBanner(); };
window.editAdTemplate = function(){
  const c = adCfg();
  const z = prompt('Zustand (Text in der Anzeige):', c.zustand); if(z === null) return;
  const o = prompt('Ort für die Abholung (nur Stadt/Stadtteil, keine Adresse):', c.ort); if(o === null) return;
  const x = prompt('Schlusstext (z. B. Privatverkauf-Hinweis):', c.extra); if(x === null) return;
  state.master.adTemplate = { zustand: z.trim(), ort: o.trim(), extra: x.trim() };
  save(); window.renderPossibleSets(); toast('Anzeigen-Vorlage gespeichert ✓');
};
window.applyOption = function(gi, oi){
  const grp = window.__setGroups?.[gi], o = grp?.options[oi]; if(!o) return;
  const inCart = new Set(state.sellCart.map(c => c.inst && c.inst.id));
  const doors = resolveDoors(doorEntry(o.art, o.dcolor), o.needs, inCart);
  if(!doors) return toast('Nicht mehr genügend Türen vorhanden.');
  const plate = grp.plate ? pickPlate(grp.plate.width, grp.plate.color, inCart) : null;
  if(grp.plate && !plate) return toast('Keine passende Deckplatte mehr vorhanden.');
  window.closeSetBadgesModal(); window.switchPage('sell');
  const before = state.sellCart.length;
  for(const m of grp.korpusse){
    const n = state.sellCart.length; window.addSellKorpusComplete(m, grp.color);
    if(state.sellCart.length === n){ state.sellCart.length = before; window.renderSellCart(); window.renderSellQuick(); return; }   // Korpus fehlt → nichts halb hinzufügen
  }
  if(plate) state.sellCart.push({ item: plate.item, inst: plate.inst });
  doors.insts.forEach(p => state.sellCart.push({ item: p.item, inst: p.inst }));
  setVal('sellBaseName', adContent(grp, o).title);
  window.renderSellCart(); window.renderSellQuick(); toast('Set in den Verkaufskorb gelegt ✓');
};

// ---------- Anzeige ----------
window.renderOpenSetBadgesBanner = function(){
  const banner = g('openSetBadgesBanner'); if(!banner) return;
  const groups = buildSetOptions(), stale = staleLiveAds().length;
  if(!groups.length && !stale){ banner.innerHTML = ''; return; }
  const kn = groups.filter(x => x.kind === 'korpus').length, cn = groups.length - kn, opts = groups.reduce((s, x) => s + x.options.length, 0);
  banner.innerHTML = `<div style="background:rgba(16,185,129,0.1); border:1px solid var(--c-var-border); border-radius:10px; padding:8px 12px; cursor:pointer;" onclick="window.openSetBadgesModal()"><div style="font-size:11px; font-weight:800; color:var(--success); text-transform:uppercase;">🏆 Jetzt verkaufbar</div><div style="font-size:13px; margin-top:3px;"><b>${kn}</b> Korpus-Typen${cn ? ` · <b>${cn}</b> Kombis mit Deckplatte` : ''} · <b>${opts}</b> Optionen${stale ? ` · <b style="color:var(--warn);">⚠ ${stale} Anzeige${stale > 1 ? 'n' : ''} prüfen</b>` : ''}</div></div>`;
};
window.renderPossibleSets = function(){
  const cont = g('setBadgesContent'); if(!cont) return;
  const groups = buildSetOptions(); window.__setGroups = groups;
  const prices = state.master.setPrices || {}, live = state.master.liveAds || {};
  const chip = (on, fn, label) => `<span class="chip ${on ? 'active' : ''}" style="cursor:pointer;" onclick="${fn}">${label}</span>`;
  let html = `<div class="chips" style="gap:6px; margin-bottom:10px;">${chip(setOnlyMatch, 'window.toggleSetOnlyMatch()', '🎨 Nur gleiche Farbe')}${chip(setMixed, 'window.toggleSetMixed()', '🔀 Mischvarianten (64 + 38/26)')}${chip(false, 'window.editAdTemplate()', '✎ Anzeigen-Vorlage')}${chip(false, 'window.exportKe(\'all\')', '📤 Alle → Enhanced')}${chip(!!state.master.keTemplate, 'window.loadKeTemplate()', state.master.keTemplate ? '📎 Vorlage ✓' : '📎 Vorlage laden')}</div>`;
  const stale = staleLiveAds();
  if(stale.length) html += `<div style="background:rgba(210,153,34,0.12); border:1px solid var(--warn); border-radius:8px; padding:8px 10px; margin-bottom:10px;"><div style="font-size:11px; font-weight:800; color:var(--warn); text-transform:uppercase; margin-bottom:4px;">⚠ Eingestellte Anzeigen, die nicht mehr stimmen</div>${stale.map(([k, a]) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:12px; margin-top:4px;"><span style="min-width:0;">${esc(a.title)}<br><span style="color:var(--muted);">seit ${esc(fmtDate(a.since))}</span></span><button type="button" class="btn btn-danger" style="padding:2px 8px; font-size:11px; width:auto;" onclick="window.removeLiveAd(${J(k)})">Gelöscht ✓</button></div>`).join('')}</div>`;
  if(!groups.length){ cont.innerHTML = html + '<div class="empty">Aktuell ist kein Korpus mit genügend Türen eines Modells im Bestand vollständig.</div>'; return; }
  html += `<div style="font-size:12px; color:var(--muted); margin-bottom:8px;">${groups.length} Gruppen · ${groups.reduce((s, x) => s + x.options.length, 0)} Optionen – sortiert nach Standzeit</div>`;
  const optRow = (grp, gi, o, oi) => {
    const isLive = !!live[o.key], p = prices[o.key];
    return `<div style="background:var(--surface2); border-radius:8px; padding:8px 10px; margin-top:6px;${isLive ? ' border:1px solid var(--success);' : ''}">
      <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;"><div style="min-width:0; flex:1;"><b style="font-size:13px;">${esc(needsLabel(o.needs))} · ${esc(o.art)} · ${esc(o.dcolor)}</b>${o.rule ? ` <span class="chip" style="font-size:9px; padding:1px 6px; cursor:default;">📐 ${esc(o.rule)}</span>` : ''}${o.match ? ' <span class="chip stack" style="font-size:9px; padding:1px 6px;">gleiche Farbe</span>' : ''}<div style="font-size:11px; color:var(--muted); margin-top:2px;">Set-EK ${euro(o.ek)} · ⏱ ${o.days} Tage${o.ovp ? ' · Neupreis Türen ' + euro(o.ovp) : ''}</div></div>
      <input type="text" inputmode="decimal" class="ek-mini-input" style="width:66px; opacity:1;" placeholder="VK €" value="${p ? esc(String(p).replace('.', ',')) : ''}" onchange="window.setOptionPrice(${gi},${oi},this.value)"></div>
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;"><button type="button" class="btn btn-primary" style="width:auto; min-height:28px; padding:3px 10px; font-size:11px;" onclick="window.applyOption(${gi},${oi})">🛍 In Verkauf</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.copyAd(${gi},${oi},'title')">📋 Titel</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.copyAd(${gi},${oi},'text')">📋 Anzeigentext</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.exportKe('one',${gi},${oi})">📤 Enhanced</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;${isLive ? ' border-color:var(--success); color:var(--success);' : ''}" onclick="window.toggleAdLive(${gi},${oi})">${isLive ? '✓ eingestellt' : '📣 eingestellt?'}</button></div></div>`;
  };
  groups.forEach((grp, gi) => {
    const g2 = grp.geom, shown = grp.options.slice(0, 6), rest = grp.options.slice(6);
    const head = grp.kind === 'combo'
      ? `<b style="font-size:14px;">🧱 ${grp.label ? esc(grp.label) + ' · ' : ''}Kombi ${g2.w} cm · ${esc(grp.color)}</b><div style="font-size:11px; color:var(--muted);">${grp.parts.map(p => esc(p.model) + ' (' + p.geom.w + ')').join(' + ')} + Deckplatte ${esc(grp.plate.width)} (${esc(grp.plate.color)}) · ${g2.w} x ${g2.h} x ${g2.t} cm · ${grp.poss} baubar · EK ${euro(grp.kinfo.ek)}</div>`
      : `<b style="font-size:14px;">🗄️ ${grp.label ? esc(grp.label) + ' · ' : ''}${esc(grp.model)} · ${esc(grp.color)}</b><div style="font-size:11px; color:var(--muted);">${g2.w} x ${g2.h} x ${g2.t} cm (B x H x T) · ${grp.poss} baubar · Korpus-EK ${euro(grp.kinfo.ek)} · ⏱ ${grp.kinfo.days} Tage</div>`;
    html += `<div class="card" style="margin-bottom:10px; border-left:4px solid ${grp.kind === 'combo' ? 'var(--c-art-border)' : 'var(--success)'};"><div class="card-body" style="padding:10px 12px;"><div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start; flex-wrap:wrap;"><div>${head}</div><div style="display:flex; gap:6px; flex-wrap:wrap;"><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.copyAd(${gi},-1,'title')">📋 Sammel-Titel</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.copyAd(${gi},-1,'text')">📋 Sammel-Anzeige</button><button type="button" class="btn btn-ghost" style="padding:3px 8px; font-size:11px;" onclick="window.exportKe('group',${gi})">📤 Alle Optionen</button></div></div>${shown.map((o, oi) => optRow(grp, gi, o, oi)).join('')}${rest.length ? `<details style="margin-top:6px;"><summary style="cursor:pointer; font-size:12px; color:var(--primary);">… ${rest.length} weitere Optionen</summary>${rest.map((o, k) => optRow(grp, gi, o, k + 6)).join('')}</details>` : ''}</div></div>`;
  });
  cont.innerHTML = html;
};

// ==================== EXPORT FÜR „KLEINANZEIGEN ENHANCED“ (Inventar-Import, Format ke6-inventory v1) ====================
// Die Kategorie-ID, der Ort, der Versand und die Attribute stammen aus einer Vorlage: einer Besta-Anzeige aus dem
// eigenen Inventar-Export der Erweiterung. So müssen keine IDs geraten werden.
const KE_NUL = String.fromCharCode(0), KE_MAX = String.fromCharCode(0xffff);
function keExtractTemplate(inv){
  const arts = Array.isArray(inv?.articles) ? inv.articles : [];
  if(!arts.length) throw new Error('Keine Artikel in der Datei gefunden.');
  const pick = arts.find(a => /besta/i.test(a.title || '')) || arts[0];
  const pd = (pick.platformData || []).find(p => p.platform === 'kleinanzeigen') || {};
  const raw = {};
  Object.entries(pd.raw || {}).forEach(([k, v]) => { if(!/^adImages\[/.test(k) && !['title', 'description', 'priceAmount'].includes(k)) raw[k] = v; });
  return { fromTitle: pick.title || '', isBesta: /besta/i.test(pick.title || ''), category: pick.category || null, location: pick.location || null, shipping: pick.shipping || null, attributes: pick.attributes || null, raw };
}
window.loadKeTemplate = function(){
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = () => {
    const f = inp.files && inp.files[0]; if(!f) return;
    const r = new FileReader();
    r.onerror = () => alert('Datei konnte nicht gelesen werden.');
    r.onload = e => {
      try{
        const t = keExtractTemplate(JSON.parse(e.target.result));
        state.master.keTemplate = t; save();
        window.renderPossibleSets();
        toast(t.isBesta ? `Vorlage geladen: ${t.fromTitle.slice(0, 40)} ✓` : 'Vorlage geladen – aber keine Besta-Anzeige gefunden (erste Anzeige genommen)');
      }catch(err){ alert('Vorlage nicht lesbar: ' + err.message); }
    };
    r.readAsText(f);
  };
  inp.click();
};
function keArticle(grp, o){
  const tpl = state.master.keTemplate || {}, ad = adContent(grp, o), price = Math.round(num((state.master.setPrices || {})[o.key]) * 100) / 100;
  const now = new Date().toISOString(), id = uid(), fold = ad.title.toLowerCase();
  const raw = Object.assign({}, tpl.raw || {}, { adType: 'OFFER', title: ad.title, description: ad.text, priceType: 'FIXED', priceAmount: String(price) });
  const origin = hashKey('h', o.key + '|' + id);
  return {
    id, state: 'draft', listingType: 'offer', title: ad.title, reference: '', description: ad.text,
    price: { amount: price, currency: 'EUR', type: 'fixed' },
    category: tpl.category || { platformIds: {}, clasifyId: null, label: 'Wohnzimmer', subcategory: null },
    location: tpl.location || { country: null, zip: null, city: null, street: null, latitude: null, longitude: null, locationId: null },
    shipping: tpl.shipping || { pickup: true, delivery: false, individualPrice: null },
    attributes: tpl.attributes || { brand: null, model: null, condition: null, color: null, year: null, quantity: null },
    platformData: [{ platform: 'kleinanzeigen', raw, syncedAt: now, isPrimary: true, derivation: 'native' }],
    publications: [], folderId: null,
    source: { origin: 'kleinanzeigen-hero', originId: origin, originUrl: null, importedAt: now },
    createdAt: now, updatedAt: now, plannedCount: '00000', titleFold: fold, publicationKeys: [],
    originKey: 'kleinanzeigen-hero:' + origin,
    priceSortKey: String(Math.round(price * 100)).padStart(12, '0') + KE_NUL + fold,
    referenceSortKey: KE_MAX + KE_NUL + fold, salesAssistantSortKey: '0' + KE_NUL + fold, salesAssistantStateSortKey: KE_MAX + KE_NUL + fold,
    listedSinceSortKey: KE_MAX + KE_NUL + fold   // Entwurf ohne aktive Veröffentlichung
  };
}
// scope: 'one' (gi, oi) · 'group' (gi) · 'all'
window.exportKe = function(scope, gi, oi){
  const groups = window.__setGroups || buildSetOptions(); let picks = [];
  if(scope === 'one'){ const o = groups[gi]?.options[oi]; if(o) picks.push([groups[gi], o]); }
  else (scope === 'group' ? [groups[gi]] : groups).forEach(grp => grp && grp.options.forEach(o => picks.push([grp, o])));
  if(!picks.length) return toast('Nichts zu exportieren.');
  if(scope === 'all'){ // schon eingestellte Varianten nicht nochmal exportieren (Duplikate!)
    const live = state.master.liveAds || {}, before = picks.length; picks = picks.filter(([, o]) => !live[o.key]);
    if(!picks.length) return toast('Alle Optionen sind bereits als eingestellt markiert.');
    if(before !== picks.length) toast(`${before - picks.length} bereits eingestellte übersprungen`);
  }
  const prices = state.master.setPrices || {}, noPrice = picks.filter(([, o]) => !(num(prices[o.key]) > 0)).length;
  if(noPrice){
    if(!confirm(`${noPrice} von ${picks.length} Optionen haben noch keinen VK-Preis.\nOK = diese überspringen und den Rest exportieren\nAbbrechen = zuerst Preise eintragen`)) return;
    picks = picks.filter(([, o]) => num(prices[o.key]) > 0); if(!picks.length) return;
  }
  if(!state.master.keTemplate && !confirm('Es ist noch keine Vorlage geladen. Kategorie, Ort und Versand musst du dann in der Erweiterung selbst nachtragen.\n\nTipp: Vorher „📎 Vorlage laden“ (Inventar-Export mit einer Besta-Anzeige).\n\nTrotzdem exportieren?')) return;
  const data = { format: 'ke6-inventory', version: 1, articles: picks.map(([grp, o]) => keArticle(grp, o)), folders: [], notes: [], images: [], documents: [] };
  triggerDownload(data, `besta-sets-enhanced-${today()}.json`);
  toast(`${data.articles.length} Anzeige${data.articles.length > 1 ? 'n' : ''} exportiert – in Enhanced unter Inventar importieren ✓`);
};

// ==================== BEREINIGUNG ====================
window.cleanCorruptedImagesAndGhostGroups = function(){
  let imgs = 0, groups = 0; const m = state.master;
  Object.keys(m.categorizedImages || {}).forEach(cat => {
    const arr = m.categorizedImages[cat]; if(!Array.isArray(arr)) return;
    const clean = [...new Set(arr.filter(isValidImage))]; imgs += arr.length - clean.length; m.categorizedImages[cat] = clean;
  });
  ['groupLogos','typeLogos','articleLogos','colorImages'].forEach(f => { if(m[f]) Object.keys(m[f]).forEach(k => { if(!isValidImage(m[f][k])){ delete m[f][k]; imgs++; } }); });
  Object.keys(m.catalog || {}).forEach(grp => {
    const node = m.catalog[grp];
    if(!(node && Object.keys(node).length) && !state.open.some(i => i && i.group === grp) && grp !== 'Besta'){ delete m.catalog[grp]; groups++; }
  });
  save(); window.renderMaster(); window.renderAllQuick();
  toast(`Bereinigung fertig: ${imgs} defekte Bilder, ${groups} Geistergruppen gelöscht ✓`);
};

// ==================== INIT / RENDER ====================
window.render = function(){
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn, .icon-btn[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === state.page));
  const a = g('page-' + state.page); if(a) a.classList.add('active');
  const pages = {
    new: () => window.renderAllQuick(), besta: () => window.renderBestaManager(),
    sell: () => { window.renderSellQuick(); window.renderSellCart(); }, open: () => { window.renderOpenFilters(); window.renderOpen(); },
    sold: () => window.renderSold(), route: () => { const si = g('routeStartInput'); if(si && document.activeElement !== si && state.master.homeAddress) si.value = state.master.homeAddress; window.renderRouteFavorites(); window.calcRoutePage(); },
    master: () => window.renderMaster(), termin: () => window.renderTermine(), stats: () => window.renderStats()
  };
  pages[state.page]?.();
};

function bindForms(){
  g('itemForm')?.addEventListener('submit', submitItemForm);
  g('terminForm')?.addEventListener('submit', submitTerminForm);
  g('masterForm')?.addEventListener('submit', submitMasterForm);
  g('statsYear')?.addEventListener('change', e => { state.year = e.target.value; window.renderStats(); });
}
// Stammdaten-Löschen (Event-Delegation)
document.addEventListener('click', e => {
  const el = e.target && (e.target.nodeType === 3 ? e.target.parentElement : e.target);
  const rm = el && typeof el.closest === 'function' ? el.closest('[data-rm]') : null; if(!rm) return;
  const k = rm.dataset.rm, gp = rm.dataset.grp, tp = rm.dataset.typ, ix = rm.dataset.idx, c = state.master.catalog;
  if(k === 'group'){
    if(!confirm(`Gruppe "${gp}" wirklich löschen?`)) return;
    delete c[gp]; if(!state.deletedGroups.includes(gp)) state.deletedGroups.push(gp);
  } else if(k === 'prodtype'){ if(c[gp]) delete c[gp][tp]; }
  else if(c[gp]?.[tp]?.[k]) c[gp][tp][k].splice(+ix, 1);
  save(); window.updateMasterForm(); window.renderAllQuick(); window.renderMaster(); window.renderBestaManager();
});

function initApp(){
  ensureCatalogIntegrity();
  try{ const t = localStorage.getItem('theme'); if(t) document.documentElement.setAttribute('data-theme', t); }catch(e){}
  bindForms(); populateUhrzeit();
  window.updateMasterForm(); window.renderAllQuick();
  setVal('gasUrl', localStorage.getItem('gasUrl') || ''); setVal('gasToken', localStorage.getItem('gasToken') || '');
  window.render();
  if(gasUrl()){ lastPullAt = Date.now(); window.loadFromCloud(true); }
}

if('serviceWorker' in navigator){
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => {}); });
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
