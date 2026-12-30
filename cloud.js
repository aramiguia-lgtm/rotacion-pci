/* Nube (Firebase) con equipo y roles.
   Modo «compartido»: los grupos viven en grupos/{id} y el administrador decide quién entra
   (miembros/{correo}: rol admin, supervisor o utility, y qué grupos tiene).
   Modo «personal» (antes de activar el administrador): cada cuenta guarda sus grupos en
   usuarios/{uid}/grupos, como antes. Sin internet la app sigue funcionando en el aparato. */
const CFG = {
  apiKey: "AIzaSyCOtf9CkkYSZgCQFqvHl5z8EhTeb_13sjE",
  authDomain: "rotacion-pci.firebaseapp.com",
  projectId: "rotacion-pci",
  storageBucket: "rotacion-pci.firebasestorage.app",
  messagingSenderId: "795506166176",
  appId: "1:795506166176:web:9abe7d4c74e324b473fcc5"
};
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';
const LS = 'rotgrupos:';
const MK = LS + 'cloudmeta';

const lsGet = k => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null } catch (e) { return null } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) { } };
const getMeta = () => { const m = lsGet(MK) || {}; m.base = m.base || {}; m.dirty = m.dirty || {}; return m };
const setMeta = m => lsSet(MK, m);
let dev = lsGet(LS + 'dev'); if (!dev) { dev = Math.random().toString(36).slice(2, 10); lsSet(LS + 'dev', dev) }

const localGroups = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf(LS + 'g:') === 0) out.push(k.slice((LS + 'g:').length)) } } catch (e) { } return out };
const docId = g => 'g_' + encodeURIComponent(String(g)).replace(/\./g, '%2E');
const normG = g => String(g == null ? '' : g).trim().replace(/^grupo\s*/i, '');
const normEmail = e => String(e || '').trim().toLowerCase();

/* Estado que lee la pantalla:
   mode: 'personal' | 'compartido' | 'sinacceso' | null (todavía revisando)
   role: 'admin' | 'supervisor' | 'utility' | null
   groups: grupos asignados (en compartido, no admin)
   canClaim: nadie ha activado el administrador todavía (sale el botón para hacerlo) */
const C = { on: true, ready: false, user: null, pending: 0, last: 0, err: '', mode: null, role: null, name: '', groups: [], canClaim: false, members: [], allGroups: [] };
window.cloud = C;
const ui = () => { try { window.cloudUI && window.cloudUI() } catch (e) { } };

let A, F, auth, db, timers = {};
let subs = [];            // escuchas activas de grupos
let subMe = null, subTeam = null, subAll = null, subTur = null, subPlant = null, subAv = null, subEq = null, subPx = null, subBit = null, subMant = null, subConv = null;
const stopGroups = () => { subs.forEach(u => { try { u() } catch (e) { } }); subs = [] };
const stopAll = () => { stopGroups(); if (subTur) { try { subTur() } catch (e) { } subTur = null; C.turnos = {} } [subAv, subEq].forEach(u => { try { u && u() } catch (e) { } }); subAv = subEq = null; C.avisos = []; if (subPlant) { try { subPlant() } catch (e) { } subPlant = null; C.plantReady = false } if (subPx) { try { subPx() } catch (e) { } subPx = null; C.pxReady = false } if (subBit) { try { subBit() } catch (e) { } subBit = null; C.bitReady = false } if (subMant) { try { subMant() } catch (e) { } subMant = null; C.mantReady = false } if (subConv) { try { subConv() } catch (e) { } subConv = null } if (chkSub) { try { chkSub() } catch (e) { } chkSub = null; chkKey = '' }[subMe, subTeam, subAll].forEach(u => { try { u && u() } catch (e) { } }); subMe = subTeam = subAll = null };

const shared = () => C.mode === 'compartido';
/* Pantalla de planta: cuando un supervisor abre su grupo con la contraseña, los cambios quedan a su nombre
   (correo y nombre del supervisor de ese grupo) aunque la pantalla siga con la cuenta de Google de siempre.
   index.html pone C.asG = grupo abierto con contraseña (o null). El supervisor sale de config/equipo.sups. */
C.asG = null;
C.as = () => {
  if (!C.asG || !shared()) return null;
  const g = normG(C.asG), me = normEmail(C.user && C.user.email);
  const L = (C.sups || []).filter(p => (p.grupos || []).map(normG).indexOf(g) >= 0);
  const p = L.find(x => x.rol === 'supervisor') || L[0];
  return p && p.email !== me ? p : null;
};
C.whoEmail = () => { const p = C.as(); return p ? p.email : normEmail(C.user && C.user.email) };
C.whoName = () => { const p = C.as(); return p ? (p.nombre || p.email) : (C.name || '') };
/* «Este aparato manda» (por grupo): un aparato (p. ej. el teléfono del supervisor) es el único que sube el grupo;
   los demás solo reciben y no pueden pisarlo. En la nube va en grupos/{id}.amo = {dev, nombre, at}; el aparato que
   manda lo recuerda también aquí (meta.amo[g]) por si otro aparato con una versión vieja borra el campo. */
C.dev = dev;
C.amo = {};
const myAmo = g => !!getMeta().amo && !!getMeta().amo[String(g)];
const setMyAmo = (g, on) => { const m = getMeta(); m.amo = m.amo || {}; if (on) m.amo[String(g)] = 1; else delete m.amo[String(g)]; setMeta(m) };
C.isBoss = g => myAmo(g);
C.follower = g => { g = String(g); const a = C.amo[g]; return !myAmo(g) && !!(a && a.dev && a.dev !== dev) };
C.bossInfo = g => C.amo[String(g)] || null;
const gref = g => shared() ? F.doc(db, 'grupos', docId(g)) : F.doc(db, 'usuarios', C.user.uid, 'grupos', docId(g));
const hasGroup = g => C.role === 'admin' || C.groups.indexOf(normG(g)) >= 0;
C.canWrite = g => {
  if (!C.user) return false;
  if (C.mode === 'personal') return true;
  if (!shared()) return false;
  return C.role === 'admin' || (C.role === 'supervisor' && hasGroup(g));
};
C.readOnly = () => shared() && C.role === 'utility';
/* Mecánico / pantalla de planta: no tiene grupos; ve el área común y solo detiene o activa máquinas. */
C.isMec = () => shared() && C.role === 'mecanico';
C.canStop = () => shared() && ['admin', 'supervisor', 'mecanico'].indexOf(C.role) >= 0;
C.isAdmin = () => shared() && C.role === 'admin';
C.syncs = g => !!C.user && (C.mode === 'personal' || (shared() && hasGroup(g)));

C.changed = g => {
  g = String(g);
  if (C.follower(g)) return;
  const m = getMeta(); m.dirty[g] = 1; setMeta(m);
  if (!C.canWrite(g)) return;
  clearTimeout(timers[g]); timers[g] = setTimeout(() => push(g), 1500);
};
C.removed = g => {
  g = String(g);
  const m = getMeta(); delete m.base[g]; delete m.dirty[g]; setMeta(m);
  if (!C.user) return;
  if (C.mode === 'personal' || C.isAdmin()) F.deleteDoc(gref(g)).catch(() => { });
};
C.canDeleteCloud = () => C.mode === 'personal' || C.isAdmin();

C.signIn = async () => {
  if (!auth) return; C.err = ''; const p = new A.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
  try { await A.signInWithPopup(auth, p) }
  catch (e) {
    const c = e && e.code || '';
    if (/popup-blocked|operation-not-supported|web-storage-unsupported/.test(c)) { try { await A.signInWithRedirect(auth, p); return } catch (e2) { C.err = msg(e2); ui(); return } }
    if (/popup-closed|cancelled-popup/.test(c)) return;
    C.err = msg(e); ui();
  }
};
C.signOut = async () => {
  if (!auth) return;
  /* Al salir con el equipo activado, los grupos que vinieron de la nube se borran de este aparato,
     para que nadie más que use este teléfono o computadora los vea. Antes se sube lo pendiente. */
  if (C.mode === 'compartido') {
    for (const g of Object.keys(getMeta().dirty)) { if (C.canWrite(g)) { try { await C.pushNow(g) } catch (e) { } } }
    const left = getMeta().dirty;
    Object.keys(getMeta().base).forEach(g => { if (!left[g]) gone(g) });
  }
  stopAll(); const m = getMeta(); m.base = {}; m.uid = null; m.mode = null; setMeta(m); await A.signOut(auth).catch(() => { }); };

function msg(e) {
  const c = e && e.code || '';
  if (/network|unavailable/.test(c)) return 'No hay conexión con la nube. Revisa el internet o si la red del trabajo la bloquea.';
  if (/unauthorized-domain/.test(c)) return 'Falta autorizar este sitio en Firebase (Dominios autorizados).';
  if (/operation-not-allowed/.test(c)) return 'Falta activar «Google» en Firebase (Authentication).';
  if (/permission-denied/.test(c)) return 'La nube no dio permiso. Si acabas de activar el administrador, revisa que pegaste las reglas nuevas en Firebase.';
  return 'Algo falló con la nube (' + (c || 'error') + '). Inténtalo otra vez.';
}

async function push(g, take) {
  if (!C.canWrite(g)) return;
  if (C.follower(g) && !take) { const m = getMeta(); delete m.dirty[g]; setMeta(m); return }
  let o = lsGet(LS + 'g:' + g); if (!o) return;
  const boss = myAmo(g);
  /* Antes de subir se lee la nube: si otro aparato guardó algo que aquí no se vio, se une (personal extra,
     reemplazos) en vez de pisarlo. Sin conexión se sube como antes. */
  try {
    const d = await F.getDocFromServer(gref(g));
    if (d.exists()) {
      const x = d.data();
      if (!boss && x.rev && x.rev !== getMeta().base[g] && window.cloudMerge) {
        let r = null; try { r = JSON.parse(x.data) } catch (e) { }
        const mg = r && window.cloudMerge(g, o, r);
        if (mg) { o = mg; lsSet(LS + 'g:' + g, o); try { window.cloudMerged && window.cloudMerged(g, o) } catch (e) { } o = lsGet(LS + 'g:' + g) || o }
      }
    }
  } catch (e) { }
  /* El aparato que manda gana siempre: su copia sale como la más nueva, para que ningún otro la pise. */
  if (boss) { const t = Date.now(); if (!(o.edit > t)) { o.edit = t; lsSet(LS + 'g:' + g, o) } }
  const rev = Date.now() + '-' + dev;
  const m = getMeta(); m.base[g] = rev; setMeta(m);
  C.pending++; ui();
  try {
    const data = JSON.stringify(o);
    if (data.length > 950000) throw { code: 'muy-grande (' + Math.round(data.length / 1024) + ' KB, el máximo de la nube es 1 MB)' };
    const amo = boss ? { dev, nombre: C.whoName() || C.whoEmail(), at: Date.now() } : (C.amo[g] && C.amo[g].dev ? C.amo[g] : null);
    await F.setDoc(gref(g), { g: String(g), data, edit: o.edit || 0, rev, dev, amo, por: C.whoEmail(), nombre: C.whoName(), cuenta: C.user.email || '', at: F.serverTimestamp() });
    C.amo[g] = amo;
    const m2 = getMeta(); if (m2.base[g] === rev) delete m2.dirty[g]; setMeta(m2);
    C.last = Date.now(); C.err = '';
  } catch (e) { C.err = 'No se pudo guardar en la nube (' + (e && e.code || 'error') + '). Se reintentará al cambiar algo.'; }
  C.pending--; ui();
}

/* Llegó un grupo de la nube: se aplica, salvo que lo de aquí sea un cambio más nuevo sin subir. */
function incoming(d) {
  const m = getMeta(); const g = String(d.g);
  const a = d.amo && d.amo.dev ? d.amo : null;
  if (myAmo(g)) {
    /* Otro aparato tomó el mando: este pasa a solo recibir. */
    if (a && a.dev !== dev) { setMyAmo(g, false); delete m.amo[g]; C.amo[g] = a; ui() }
    /* Este aparato manda: lo que subió otro (p. ej. con la app vieja) no se aplica; se vuelve a subir lo de aquí. */
    else { C.amo[g] = { dev, nombre: (a && a.nombre) || '' }; if (d.rev === m.base[g] || d.dev === dev) return; if (C.canWrite(g)) { clearTimeout(timers[g]); timers[g] = setTimeout(() => push(g), 0) } return }
  } else C.amo[g] = a;
  if (d.rev === m.base[g]) { ui(); return }
  const local = lsGet(LS + 'g:' + g);
  const mine = local && m.dirty[g] && C.canWrite(g) && !C.follower(g);
  if (mine && (local.edit || 0) > (d.edit || 0)) { setTimeout(() => push(g), 0); return }
  let o; try { o = JSON.parse(d.data) } catch (e) { return }
  /* Lo de aquí sin subir es más viejo: gana la nube, pero se une el personal extra y los reemplazos de aquí. */
  let more = false;
  if (mine && window.cloudMerge) { try { const mg = window.cloudMerge(g, o, local); if (mg && JSON.stringify(mg) !== JSON.stringify(o)) { o = mg; more = true } } catch (e) { } }
  m.base[g] = d.rev; if (more) m.dirty[g] = 1; else delete m.dirty[g]; setMeta(m);
  window.cloudApply && window.cloudApply(g, o);
  if (more) { clearTimeout(timers[g]); timers[g] = setTimeout(() => push(g), 2500) }
}
function gone(g) {
  g = String(g); const m = getMeta();
  if (m.base[g] !== undefined) { delete m.base[g]; delete m.dirty[g]; setMeta(m); window.cloudRemove && window.cloudRemove(g) }
}
const onErr = e => { C.err = msg(e); ui() };

/* Escucha toda una colección (personal, o el administrador en compartido). */
function listenCol(ref) {
  let first = true;
  const u = F.onSnapshot(ref, snap => {
    const remote = new Set();
    snap.forEach(d => remote.add(String(d.data().g)));
    snap.docChanges().forEach(ch => { const d = ch.doc.data(); if (ch.type === 'removed') gone(d.g); else incoming(d) });
    if (first) {
      first = false;
      localGroups().forEach(g => { if ((!remote.has(g) || getMeta().dirty[g]) && C.canWrite(g)) push(g) });
    }
    C.allGroups = Array.from(remote).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    C.last = C.last || Date.now(); C.err = ''; ui();
  }, onErr);
  subs.push(u);
}
/* Escucha solo los grupos asignados (supervisor o utility). */
function listenMine() {
  stopGroups();
  C.groups.forEach(g => {
    let first = true;
    const u = F.onSnapshot(F.doc(db, 'grupos', docId(g)), d => {
      if (d.exists()) incoming(d.data());
      else if (first && lsGet(LS + 'g:' + g) && C.canWrite(g)) push(g);
      first = false; C.last = C.last || Date.now(); C.err = ''; ui();
    }, onErr);
    subs.push(u);
  });
}

function setMode(mode) {
  const m = getMeta();
  if (m.mode !== mode) {
    /* Si este aparato estaba en «personal» por error, lo que tiene se marca como pendiente:
       al entrar al equipo se sube si es más nuevo que lo de la nube (se compara la hora del último cambio). */
    if (m.mode === 'personal' && mode === 'compartido') localGroups().forEach(g => { m.dirty[g] = 1 });
    m.base = {}; m.mode = mode; setMeta(m)
  }
  C.mode = mode;
}

/* Quitaron a esta persona o le quitaron un grupo: se borra de este aparato lo que venía de la nube. */
function dropLocal(keep) {
  const m = getMeta();
  Object.keys(m.base).forEach(g => { if (!keep || keep.indexOf(g) < 0) gone(g) });
}

async function decide(u) {
  const email = normEmail(u.email);
  let cfg;
  try { cfg = await F.getDoc(F.doc(db, 'config', 'inicio')) }
  catch (e) {
    /* Sin internet o con la conexión cortada al abrir, esto también falla. Antes el aparato pasaba
       sin avisar al modo «personal» (otra carpeta de la nube) y ya no subía ni recibía nada del equipo.
       Ahora solo se pasa a personal si Firebase dice que no hay permiso (reglas viejas); si no, se reintenta. */
    if (!/permission-denied/.test(e && e.code || '')) {
      C.err = msg(e); ui();
      setTimeout(() => { if (C.user && C.user.uid === u.uid && !C.mode) decide(u).catch(onErr) }, 5000);
      return;
    }
    // Reglas viejas (sin equipo): se sigue como antes, cada uno con su cuenta.
    setMode('personal'); C.role = null; C.canClaim = false;
    listenCol(F.collection(db, 'usuarios', u.uid, 'grupos')); ui(); return;
  }
  if (!cfg.exists()) {
    setMode('personal'); C.role = null; C.canClaim = true;
    listenCol(F.collection(db, 'usuarios', u.uid, 'grupos')); ui(); return;
  }
  C.canClaim = false;
  subMe = F.onSnapshot(F.doc(db, 'miembros', email), d => {
    stopGroups(); if (subTeam) { subTeam(); subTeam = null }
    if (!d.exists()) {
      const was = C.mode === 'compartido' || getMeta().mode === 'compartido';
      C.role = null; C.me = null; C.groups = []; C.name = '';
      if (subPlant) { try { subPlant() } catch (e) { } subPlant = null; C.plantReady = false }
      if (subPx) { try { subPx() } catch (e) { } subPx = null; C.pxReady = false }
      if (subBit) { try { subBit() } catch (e) { } subBit = null; C.bitReady = false }
      if (subMant) { try { subMant() } catch (e) { } subMant = null; C.mantReady = false }
      if (subConv) { try { subConv() } catch (e) { } subConv = null }
      if (was) dropLocal(null);
      setMode('sinacceso'); ui(); return;
    }
    const x = d.data();
    setMode('compartido');
    C.me = x; C.role = effRole(x); C.name = x.nombre || '';
    listenPlant(); listenPx(); listenBit(); listenMant(); listenConv(); listenAvisos(); listenTurnos();
    C.groups = (x.grupos || []).map(normG).filter(Boolean);
    if (C.role === 'admin') {
      listenCol(F.collection(db, 'grupos'));
      subTeam = F.onSnapshot(F.collection(db, 'miembros'), s => {
        C.members = []; s.forEach(m => C.members.push(Object.assign({ email: m.id }, m.data())));
        const sups = C.members.filter(m => m.rol === 'admin' || m.rol === 'supervisor').map(m => ({ email: m.email, nombre: m.nombre || m.email, rol: m.rol, grupos: (m.grupos || []).map(normG) })).sort((a, b) => a.email.localeCompare(b.email));
        if (JSON.stringify(sups) !== JSON.stringify(C.sups)) F.setDoc(F.doc(db, 'config', 'equipo'), { sups }).catch(() => { });
        C.members.sort((a, b) => (a.rol === 'admin' ? -1 : 0) - (b.rol === 'admin' ? -1 : 0) || String(a.nombre || a.email).localeCompare(String(b.nombre || b.email), 'es'));
        ui();
      }, onErr);
    } else {
      dropLocal(C.groups);
      listenMine();
    }
    ui();
  }, onErr);
}

/* ---------- Acceso completo por días (utility que cubre al supervisor) ----------
   miembros/{correo}.tmpDe / tmpHasta (Timestamp) y tmpD / tmpH (fechas para mostrar).
   Entre esas horas un utility trabaja como supervisor; después vuelve solo a ver.
   Las reglas de Firebase hacen la misma cuenta con la hora del servidor. */
const ms = t => t && t.toMillis ? t.toMillis() : (typeof t === 'number' ? t : 0);
const tmpOn = (x, now) => !!x && x.rol === 'utility' && !!x.tmpDe && !!x.tmpHasta && (now = now || Date.now()) >= ms(x.tmpDe) && now < ms(x.tmpHasta);
const effRole = x => tmpOn(x) ? 'supervisor' : x.rol;
C.tmpOn = tmpOn;
C.tmpActive = () => shared() && !!C.me && tmpOn(C.me);
setInterval(() => {
  if (!shared() || !C.me) return;
  const r = effRole(C.me);
  if (r === C.role) return;
  C.role = r;
  if (C.isSup()) listenAvisos(); else if (subAv) { try { subAv() } catch (e) { } subAv = null; C.avisos = [] }
  ui();
}, 30000);
const dayAt = (d, h) => { const [y, m, dd] = String(d).split('-').map(Number); return new Date(y, m - 1, dd, h, 0, 0, 0) };
C.setTemp = async (email, de, hasta) => {
  email = normEmail(email);
  if (!C.isAdmin()) return 'Solo el administrador puede hacer esto.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de || '') || !/^\d{4}-\d{2}-\d{2}$/.test(hasta || '')) return 'Elige el primer y el último día.';
  if (hasta < de) return 'El último día no puede ser antes del primero.';
  const fin = dayAt(hasta, 7); fin.setDate(fin.getDate() + 1); // hasta las 7:00 del día siguiente (cubre el turno de noche)
  try { await F.updateDoc(F.doc(db, 'miembros', email), { tmpDe: F.Timestamp.fromDate(dayAt(de, 0)), tmpHasta: F.Timestamp.fromDate(fin), tmpD: de, tmpH: hasta, por: C.user.email || '', at: F.serverTimestamp() }); return 'ok' } catch (e) { return msg(e) }
};
C.clearTemp = async email => {
  email = normEmail(email);
  if (!C.isAdmin()) return 'Solo el administrador puede hacer esto.';
  try { await F.updateDoc(F.doc(db, 'miembros', email), { tmpDe: F.deleteField(), tmpHasta: F.deleteField(), tmpD: F.deleteField(), tmpH: F.deleteField() }); return 'ok' } catch (e) { return msg(e) }
};

/* ---------- Administrador ---------- */
const memberDoc = (email, rol, nombre, grupos) => {
  const gs = Array.from(new Set((grupos || []).map(normG).filter(Boolean)));
  const d = { rol, nombre: String(nombre || '').trim(), grupos: gs, docs: gs.map(docId), por: C.user.email || '', at: F.serverTimestamp() };
  // Conserva el acceso completo por días si ya lo tenía.
  const old = (C.members || []).find(m => m.email === normEmail(email));
  if (old && rol === 'utility' && old.tmpDe && old.tmpHasta) Object.assign(d, { tmpDe: old.tmpDe, tmpHasta: old.tmpHasta, tmpD: old.tmpD || '', tmpH: old.tmpH || '' });
  return d;
};

/* Activa el modo con equipo: tú quedas de administrador y tus grupos pasan a la nube compartida. */
C.claimAdmin = async nombre => {
  if (!C.user) return 'Primero entra con Google.';
  const email = normEmail(C.user.email);
  try {
    const b = F.writeBatch(db);
    b.set(F.doc(db, 'miembros', email), memberDoc(email, 'admin', nombre, []));
    b.set(F.doc(db, 'config', 'inicio'), { admin: email, at: F.serverTimestamp() });
    await b.commit();
  } catch (e) { return msg(e) }
  // Copia los grupos que tenías en tu cuenta personal a la nube compartida.
  try {
    const old = await F.getDocs(F.collection(db, 'usuarios', C.user.uid, 'grupos'));
    const jobs = []; old.forEach(d => { const x = d.data(); if (x && x.g != null) jobs.push(F.setDoc(F.doc(db, 'grupos', docId(x.g)), x)) });
    await Promise.all(jobs);
  } catch (e) { }
  stopAll(); setMode('compartido'); await decide(auth.currentUser);
  return 'ok';
};
C.saveMember = async (email, rol, nombre, grupos) => {
  email = normEmail(email);
  if (!C.isAdmin()) return 'Solo el administrador puede hacer esto.';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return 'Escribe un correo válido.';
  if (['admin', 'supervisor', 'utility', 'mecanico'].indexOf(rol) < 0) return 'Elige un rol.';
  if (email === normEmail(C.user.email) && rol !== 'admin') return 'No puedes quitarte a ti mismo de administrador.';
  try { await F.setDoc(F.doc(db, 'miembros', email), memberDoc(email, rol, nombre, grupos)); return 'ok' } catch (e) { return msg(e) }
};
C.delMember = async email => {
  email = normEmail(email);
  if (!C.isAdmin()) return 'Solo el administrador puede hacer esto.';
  if (email === normEmail(C.user.email)) return 'No puedes quitarte a ti mismo.';
  try { await F.deleteDoc(F.doc(db, 'miembros', email)); return 'ok' } catch (e) { return msg(e) }
};
/* Cambiaron el número de un grupo: se actualiza a quién está asignado. */
C.renamed = async (og, g) => {
  if (!C.isAdmin()) return;
  og = normG(og); g = normG(g);
  C.members.forEach(m => {
    const gs = (m.grupos || []).map(normG);
    if (gs.indexOf(og) >= 0) F.setDoc(F.doc(db, 'miembros', m.email), memberDoc(m.email, m.rol, m.nombre, gs.map(x => x === og ? g : x))).catch(() => { });
  });
};

/* ---------- Planta compartida: máquinas y puestos iguales para los 4 grupos ---------- */
C.plant = lsGet(LS + 'planta'); C.plantReady = false; C.plantErr = ''; C.plantRev = '';
C.canEditPlant = () => shared() && (C.role === 'admin' || C.role === 'supervisor');
function listenPlant() {
  if (subPlant) return;
  subPlant = F.onSnapshot(F.doc(db, 'planta', 'main'), d => {
    C.plantErr = '';
    if (!d.exists()) { C.plant = null; C.plantReady = true; window.plantSeed && window.plantSeed(); ui(); return }
    const x = d.data(); C.plant = x; C.plantReady = true; lsSet(LS + 'planta', x);
    window.plantApply && window.plantApply(x); ui();
  }, e => { C.plantErr = /permission/.test(e && e.code || '') ? 'Falta activar la planta compartida en Firebase (reglas).' : msg(e); C.plantReady = false; ui() });
}
C.pushPlant = async data => {
  if (!C.canStop() || !C.plantReady) return 'no';
  const rev = Date.now() + '-' + dev; C.plantRev = rev;
  const x = Object.assign({}, data, { rev, por: C.whoEmail(), nombre: C.whoName(), ms: Date.now(), at: F.serverTimestamp() });
  try { await F.setDoc(F.doc(db, 'planta', 'main'), x); C.plant = Object.assign({}, x, { at: null }); lsSet(LS + 'planta', C.plant); ui(); return 'ok' }
  catch (e) { C.plantErr = msg(e); ui(); return C.plantErr }
};

/* ---------- Distribución del turno de cada grupo, para el área común ----------
   turnos/{grupo} guarda solo lo que se ve en pantalla (puesto y nombre por bloque) del día en curso.
   Lo escribe el supervisor del grupo; lo leen todos los del equipo. */
C.turnos = {};
function listenTurnos() {
  if (subTur) return;
  subTur = F.onSnapshot(F.collection(db, 'turnos'), s => {
    const T = {}; s.forEach(d => { T[d.id] = d.data() }); C.turnos = T; ui();
  }, () => { C.turnos = {}; ui() });
}
/* Firestore no acepta listas dentro de listas ni valores «undefined» (da invalid-argument).
   Cada fila [puesto, nombre, detenida] se guarda como {0:…,1:…,2:…}: se lee igual con x[0], x[1], x[2]. */
function fsSafe(v, inArr) {
  if (v === undefined) return null;
  if (Array.isArray(v)) {
    const a = v.map(x => fsSafe(x, true));
    if (!inArr) return a;
    const o = {}; a.forEach((x, i) => { o[i] = x }); return o;
  }
  if (v && typeof v === 'object') {
    const o = {}; Object.keys(v).forEach(k => { if (v[k] !== undefined) o[k] = fsSafe(v[k], false) }); return o;
  }
  if (typeof v === 'number' && !isFinite(v)) return null;
  return v;
}
C.pushTurno = async (g, data) => {
  if (!shared() || !C.canWrite(g)) return 'no';
  try { await F.setDoc(F.doc(db, 'turnos', docId(g)), fsSafe(Object.assign({}, data, { g: String(g), por: C.whoEmail(), nombre: C.whoName(), ms: Date.now() }))); return 'ok' }
  catch (e) { return msg(e) }
};

/* ---------- Calibración Plastrac: una tabla para los 4 grupos ---------- */
C.px = lsGet(LS + 'plastrac'); C.pxReady = false; C.pxErr = '';
function listenPx() {
  if (subPx) return;
  subPx = F.onSnapshot(F.doc(db, 'planta', 'plastrac'), d => {
    C.pxErr = ''; C.pxReady = true;
    if (!d.exists()) { window.pxSeed && window.pxSeed(); ui(); return }
    C.px = d.data(); lsSet(LS + 'plastrac', C.px); window.pxApply && window.pxApply(C.px); ui();
  }, e => { C.pxErr = msg(e); C.pxReady = false; ui() });
}
C.pushPx = async (rows, lotes) => {
  if (!C.canEditPlant() || !C.pxReady) return 'no';
  const x = { rows, lotes: lotes || (C.px && C.px.lotes) || [], por: C.whoEmail(), nombre: C.whoName(), ms: Date.now() };
  try { await F.setDoc(F.doc(db, 'planta', 'plastrac'), x); C.px = x; lsSet(LS + 'plastrac', x); ui(); return 'ok' }
  catch (e) { C.pxErr = msg(e); ui(); return C.pxErr }
};


/* ---------- Bitácora de máquinas detenidas y paradas: una para los 4 grupos ----------
   planta/bitacora guarda ev: { id: registro }. Cada registro se escribe por su cuenta (merge),
   así dos supervisores pueden anotar al mismo tiempo sin borrarse. */
C.bit = lsGet(LS + 'bitacora') || {}; C.bitReady = false; C.bitErr = '';
function listenBit() {
  if (subBit) return;
  subBit = F.onSnapshot(F.doc(db, 'planta', 'bitacora'), d => {
    C.bitErr = ''; C.bitReady = true;
    C.bit = d.exists() ? (d.data().ev || {}) : {}; lsSet(LS + 'bitacora', C.bit);
    window.bitApply && window.bitApply(); ui();
  }, e => { C.bitErr = /permission/.test(e && e.code || '') ? 'Falta activar la bitácora compartida en Firebase (reglas).' : msg(e); C.bitReady = false; ui() });
}
C.pushBit = async list => {
  if (!C.canStop() || !list || !list.length) return 'no';
  const ev = {}; list.forEach(r => { ev[r.id] = r; C.bit[r.id] = r }); lsSet(LS + 'bitacora', C.bit);
  try { await F.setDoc(F.doc(db, 'planta', 'bitacora'), { ev }, { merge: true }); return 'ok' }
  catch (e) { C.bitErr = msg(e); ui(); return C.bitErr }
};

/* ---------- Mantenimiento: mecánicos/técnicos y solicitudes de asistencia (correctivos), una para los 4 grupos ----------
   planta/mantenimiento guarda gente: { id: persona } y cor: { id: correctivo }. Cada registro se escribe por su cuenta (merge). */
C.mant = lsGet(LS + 'mant') || {}; C.mantReady = false; C.mantErr = '';
function listenMant() {
  if (subMant) return;
  subMant = F.onSnapshot(F.doc(db, 'planta', 'mantenimiento'), d => {
    C.mantErr = ''; C.mantReady = true;
    const x = d.exists() ? d.data() : {}; C.mant = { gente: x.gente || {}, cor: x.cor || {}, enc: x.enc || {}, sol: x.sol || {} }; lsSet(LS + 'mant', C.mant);
    window.mantApply && window.mantApply(); ui();
  }, e => { C.mantErr = /permission/.test(e && e.code || '') ? 'Falta activar mantenimiento compartido en Firebase (reglas).' : msg(e); C.mantReady = false; ui() });
}
/* kind: 'gente' o 'cor'. list: registros a guardar. drop: ids a borrar del todo (limpieza de los viejos). */
C.pushMant = async (kind, list, drop) => {
  if (['gente', 'cor', 'enc', 'sol'].indexOf(kind) < 0 || !(kind === 'gente' ? C.canEditPlant() : C.canStop())) return 'no';
  const m = C.mant = C.mant || {}; m[kind] = m[kind] || {};
  const part = {}; (list || []).forEach(r => { part[r.id] = r; m[kind][r.id] = r });
  (drop || []).forEach(id => { part[id] = F.deleteField(); delete m[kind][id] });
  lsSet(LS + 'mant', m);
  if (!Object.keys(part).length) return 'ok';
  try { await F.setDoc(F.doc(db, 'planta', 'mantenimiento'), { [kind]: part }, { merge: true }); return 'ok' }
  catch (e) { C.mantErr = msg(e); ui(); return C.mantErr }
};

/* ---------- Convocatorias para cubrir vacaciones entre grupos ----------
   planta/convocatorias guarda c: { grupo: { g, sup, at, items: [{ d, pid, name, role }] } } (los días que un grupo
   necesita cubrir) y of: { id: oferta } (alguien de otro grupo que puede ir ese día por esa persona). Merge por registro. */
C.conv = lsGet(LS + 'conv') || {}; C.convErr = '';
function listenConv() {
  if (subConv) return;
  subConv = F.onSnapshot(F.doc(db, 'planta', 'convocatorias'), d => {
    C.convErr = ''; const x = d.exists() ? d.data() : {}; C.conv = { c: x.c || {}, of: x.of || {}, ppl: x.ppl || {} }; lsSet(LS + 'conv', C.conv);
    window.convApply && window.convApply(); ui();
  }, e => { C.convErr = /permission/.test(e && e.code || '') ? 'Falta activar las convocatorias en Firebase (reglas).' : msg(e); ui() });
}
/* kind: 'c' (convocatoria de un grupo, clave = grupo), 'of' (ofertas, clave = id) o 'ppl' (integrantes de un grupo, clave = grupo). drop: claves a borrar. */
C.pushConv = async (kind, recs, drop) => {
  /* Las aplicaciones de los operarios (of con op:1) las puede mandar cualquiera del equipo, p. ej. la pantalla de la planta. */
  const opApply = kind === 'of' && !(drop || []).length && Object.values(recs || {}).every(r => r && r.op === 1);
  if (['c', 'of', 'ppl'].indexOf(kind) < 0 || !(C.canEditPlant() || (opApply && shared()))) return 'no';
  const m = C.conv = C.conv || {}; m[kind] = m[kind] || {};
  const part = {}; Object.keys(recs || {}).forEach(k => { part[k] = recs[k]; m[kind][k] = recs[k] });
  (drop || []).forEach(k => { part[k] = F.deleteField(); delete m[kind][k] });
  lsSet(LS + 'conv', m); ui();
  if (!Object.keys(part).length) return 'ok';
  try { await F.setDoc(F.doc(db, 'planta', 'convocatorias'), { [kind]: part }, { merge: true }); return 'ok' }
  catch (e) { C.convErr = msg(e); ui(); return C.convErr }
};

/* ---------- Avisos a supervisores: quedan hasta que todos los marquen como vistos ---------- */
C.avisos = []; C.sups = [];
C.isSup = () => shared() && (C.role === 'admin' || C.role === 'supervisor');
const ekey = e => normEmail(e).replace(/[.]/g, ',');
function listenAvisos() {
  if (subAv || !C.isSup()) return;
  subEq = F.onSnapshot(F.doc(db, 'config', 'equipo'), d => { C.sups = d.exists() ? (d.data().sups || []) : []; ui() }, () => { });
  subAv = F.onSnapshot(F.collection(db, 'avisos'), s => {
    const A = []; s.forEach(d => A.push(Object.assign({ id: d.id }, d.data())));
    C.avisos = A.sort((a, b) => (b.ms || 0) - (a.ms || 0)); window.avisosIn && window.avisosIn(); ui();
  }, e => { C.avErr = /permission/.test(e && e.code || '') ? 'Falta activar los avisos en Firebase (reglas).' : ''; ui() });
}
C.myKey = () => C.user ? ekey(C.whoEmail()) : '';
C.avPending = a => (a.para || []).filter(p => !(a.vistos || {})[ekey(p.email)]);
C.sendAviso = async txt => {
  if (!C.isSup()) return 'Solo supervisores y administrador.';
  const me = normEmail(C.user.email), who = C.whoEmail(), wn = C.whoName() || who;
  let para = (C.sups || []).map(p => ({ email: p.email, nombre: p.nombre })); if (!para.some(p => p.email === who)) para.push({ email: who, nombre: wn });
  const id = Date.now() + '-' + dev;
  try { await F.setDoc(F.doc(db, 'avisos', id), { txt, por: me, de: who, nombre: wn, ms: Date.now(), para, vistos: { [ekey(who)]: { n: wn, t: Date.now() } } }); return 'ok' } catch (e) { return msg(e) }
};
C.seeAviso = async id => {
  const a = (C.avisos || []).find(x => x.id === id); if (!a) return;
  const k = C.myKey(); a.vistos = a.vistos || {}; a.vistos[k] = { n: C.whoName() || C.whoEmail(), t: Date.now() };
  try {
    if (!C.avPending(a).length) await F.deleteDoc(F.doc(db, 'avisos', id));
    else await F.setDoc(F.doc(db, 'avisos', id), { vistos: { [k]: a.vistos[k] } }, { merge: true });
  } catch (e) { C.err = msg(e) }
  ui();
};
C.delAviso = async id => { try { await F.deleteDoc(F.doc(db, 'avisos', id)) } catch (e) { C.err = msg(e) } ui() };

/* ---------- Plan de trabajo: los checks viven aparte para que los de solo ver puedan marcarlos ---------- */
let chkSub = null, chkKey = '';
C.checks = {}; C.checksOn = false;
C.watchChecks = (g, dia) => {
  g = String(g);
  const ok = shared() && hasGroup(g);
  const key = ok ? g + '|' + dia : '';
  if (key === chkKey) return ok;
  if (chkSub) { try { chkSub() } catch (e) { } chkSub = null }
  chkKey = key; C.checks = {}; C.checksOn = ok;
  if (!ok) return false;
  chkSub = F.onSnapshot(F.doc(db, 'checks', docId(g), 'dias', dia), d => { C.checks = d.exists() ? (d.data().c || {}) : {}; ui() }, onErr);
  return true;
};
C.setCheck = async (g, dia, k, val) => {
  if (!(shared() && hasGroup(g))) return 'Sin acceso a este grupo.';
  if (val) C.checks[k] = val; else delete C.checks[k];
  try { await F.setDoc(F.doc(db, 'checks', docId(g), 'dias', dia), { c: { [k]: val ? val : F.deleteField() } }, { merge: true }); return 'ok' }
  catch (e) { return msg(e) }
};

/* ---------- Botones manuales ---------- */
C.pull = async g => {
  g = String(g);
  if (!C.syncs(g)) return C.user ? 'Este grupo no está en tu cuenta.' : 'Primero entra con Google.';
  try {
    const d = await F.getDocFromServer(gref(g));
    if (!d.exists()) return 'En la nube todavía no hay datos de este grupo. Súbelos desde el aparato que tiene los datos buenos.';
    const x = d.data(); let o; try { o = JSON.parse(x.data) } catch (e) { return 'Los datos de la nube están dañados.' }
    if (!myAmo(g)) C.amo[g] = x.amo && x.amo.dev ? x.amo : null;
    const m = getMeta(); m.base[g] = x.rev; delete m.dirty[g]; setMeta(m);
    window.cloudApply && window.cloudApply(g, o, true);
    C.last = Date.now(); C.err = ''; ui();
    return 'ok';
  } catch (e) { return msg(e) }
};
C.pushNow = async g => {
  g = String(g);
  if (!C.canWrite(g)) return C.readOnly() ? 'Tu acceso es solo para ver.' : 'No tienes permiso para cambiar este grupo en la nube.';
  if (C.follower(g)) return 'Este aparato solo recibe: el grupo lo manda ' + ((C.amo[g] && C.amo[g].nombre) || 'otro aparato') + '. Si quieres que mande este, tócalo en ⚙️ → Grupo → «📱 Aparato que manda».';
  clearTimeout(timers[g]); C.err = '';
  await push(g);
  return C.err ? C.err : 'ok';
};
/* Tomar o soltar el mando del grupo. Tomarlo sube lo de este aparato tal cual (sin unir lo de la nube). */
C.setBoss = async (g, on) => {
  g = String(g);
  if (!C.canWrite(g)) return C.readOnly() ? 'Tu acceso es solo para ver.' : 'No tienes permiso para cambiar este grupo en la nube.';
  clearTimeout(timers[g]); C.err = '';
  if (on) { setMyAmo(g, true); await push(g, true) }
  else { setMyAmo(g, false); C.amo[g] = null; await push(g, true) }
  ui(); return C.err ? C.err : 'ok';
};
/* En el teléfono, después de estar un rato en segundo plano, la conexión en vivo con la nube
   a veces queda colgada sin dar error: ni sube ni recibe. Se apaga y se vuelve a prender. */
C.revive = async () => { if (!db) return; try { await F.disableNetwork(db) } catch (e) { } try { await F.enableNetwork(db) } catch (e) { } };
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return }
  if (hiddenAt && Date.now() - hiddenAt > 30000) C.revive();
  hiddenAt = 0;
});
window.addEventListener('online', () => C.revive());
C.sync = async (g, fresh) => {
  g = String(g);
  if (!C.syncs(g)) return C.user ? 'Este grupo no está en tu cuenta.' : 'Primero entra con Google.';
  if (fresh) await C.revive();
  try {
    const d = await F.getDocFromServer(gref(g));
    const local = lsGet(LS + 'g:' + g);
    const r = d.exists() ? d.data() : null;
    const dirty = !!getMeta().dirty[g];
    if (r) C.amo[g] = r.amo && r.amo.dev ? r.amo : (myAmo(g) ? C.amo[g] : null);
    if (C.canWrite(g) && ((myAmo(g) && (!r || dirty || r.dev !== dev)) || (!C.follower(g) && (!r || (local && dirty && (local.edit || 0) > (r.edit || 0)))))) { const x = await C.pushNow(g); return x === 'ok' ? 'up' : x }
    if (!r) return 'En la nube todavía no hay datos de este grupo.';
    return (await C.pull(g)) === 'ok' ? 'down' : 'No se pudo traer de la nube.';
  } catch (e) { return msg(e) }
};

async function init() {
  try {
    const [App, Au, Fs] = await Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js')]);
    A = Au; F = Fs;
    const app = App.initializeApp(CFG);
    auth = A.getAuth(app);
    // Las redes del trabajo con proxy cortan la conexión en vivo: se usa «long polling».
    try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache(), experimentalForceLongPolling: true }) } catch (e) { db = F.getFirestore(app) }
    A.getRedirectResult(auth).catch(e => { C.err = msg(e); ui() });
    A.onAuthStateChanged(auth, u => {
      stopAll();
      C.user = u ? { uid: u.uid, email: u.email || '' } : null; C.ready = true;
      C.mode = null; C.role = null; C.groups = []; C.members = []; C.canClaim = false;
      if (u) { const m = getMeta(); if (m.uid !== u.uid) { m.uid = u.uid; m.base = {}; m.mode = null; setMeta(m) } decide(u).catch(onErr) }
      ui();
    });
  } catch (e) { C.ready = true; C.err = 'No se pudo conectar con la nube (¿sin internet?). La app funciona igual en este dispositivo.'; ui() }
}
init();
