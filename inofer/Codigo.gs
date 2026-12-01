/**
 * INOFER — CARGADOR DEL SERVIDOR (Google Apps Script) · versión segura (01/12/2026)
 * ----------------------------------------------------------------------------------
 * Este archivo se pega en Apps Script (reemplazando TODO lo que había) y no hace falta volver a tocarlo.
 * La lógica del servidor (usuarios, permisos, partes, órdenes, Gantt...) se descarga sola desde
 * la app publicada en GitHub, así que cada mejora se aplica automáticamente.
 *
 * Qué cambia con esta versión:
 *  - Antes de usar una versión nueva del servidor la PRUEBA (que arranque y tenga doGet/doPost).
 *    Si viene con un error, sigue con la última que funcionaba y anota el problema en la hoja BD_Errores.
 *  - La "última que funcionaba" (hoja BD_Servidor) solo se reemplaza por una versión ya probada.
 *  - Guarda el servidor en la memoria rápida de Google en pedazos (antes no entraba y se bajaba de
 *    GitHub en CADA pedido): la app responde más rápido y depende menos de GitHub.
 *  - Ya incluye el informe por mail y la copia diaria (antes había que pegarlos aparte).
 *
 * Para autorizar o probar: elegí "doGet" en el menú de funciones y tocá Ejecutar.
 * Después de pegarlo: Implementar → Administrar implementaciones → ✏️ → Versión: "Nueva versión" → Implementar.
 */
const INOFER_SERVIDOR_URLS = [
  'https://raw.githubusercontent.com/Inofer-admin/INOFER/main/inofer/servidor.js',
  'https://inofer-admin.github.io/INOFER/inofer/servidor.js'
];
const INOFER_CACHE_SEGUNDOS = 120;   // cada cuánto se fija si hay una versión nueva en GitHub
const INOFER_PEDAZO = 90000;         // la memoria rápida de Google acepta hasta 100 KB por dato

/** Arranca el código del servidor y comprueba que sirve. Si no sirve, tira un error (no se usa). */
function inoferArmar_(code) {
  if (!code || code.indexOf('INOFER_SERVIDOR_OK') === -1) throw new Error('no es el servidor de INOFER');
  const srv = new Function(code)();
  if (!srv || typeof srv.doGet !== 'function' || typeof srv.doPost !== 'function') throw new Error('al servidor le faltan doGet/doPost');
  return srv;
}

function inoferHuella_(txt) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, txt, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

// ---------- memoria rápida (CacheService), partida en pedazos ----------
function inoferCacheLeer_() {
  try {
    const cache = CacheService.getScriptCache();
    const n = Number(cache.get('inofer_srv_n') || 0);
    if (!n) return '';
    const claves = []; for (let i = 0; i < n; i++) claves.push('inofer_srv_' + i);
    const m = cache.getAll(claves);
    let txt = '';
    for (let i = 0; i < n; i++) { if (m[claves[i]] == null) return ''; txt += m[claves[i]]; }
    return txt;
  } catch (e) { return ''; }
}
function inoferCacheGuardar_(code) {
  try {
    const cache = CacheService.getScriptCache();
    const m = {}; let n = 0;
    for (let p = 0; p < code.length; p += INOFER_PEDAZO) m['inofer_srv_' + (n++)] = code.substring(p, p + INOFER_PEDAZO);
    cache.putAll(m, INOFER_CACHE_SEGUNDOS + 30);
    cache.put('inofer_srv_n', String(n), INOFER_CACHE_SEGUNDOS);
  } catch (e) { }
}

// ---------- última versión que funcionaba (hoja BD_Servidor) ----------
function inoferHojaCopia_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName('BD_Servidor') || ss.insertSheet('BD_Servidor');
}
/** Guarda una versión YA PROBADA. Escribe encima (sin borrar antes) y después limpia lo que sobra. */
function inoferGuardarCopia_(code) {
  try {
    const props = PropertiesService.getScriptProperties();
    const huella = inoferHuella_(code);
    if (props.getProperty('INOFER_SRV_HUELLA') === huella) return;
    const sh = inoferHojaCopia_();
    const partes = [];
    for (let i = 0; i < code.length; i += 45000) partes.push(code.substring(i, i + 45000));
    sh.getRange(1, 1, 1, partes.length).setNumberFormat('@').setValues([partes]);
    const ult = sh.getLastColumn();
    if (ult > partes.length) sh.getRange(1, partes.length + 1, 1, ult - partes.length).clearContent();
    props.setProperty('INOFER_SRV_HUELLA', huella);
    props.setProperty('INOFER_SRV_OK_AT', new Date().toISOString());
  } catch (e) { }
}
function inoferLeerCopia_() {
  try {
    const sh = inoferHojaCopia_();
    if (sh.getLastColumn() < 1) return '';
    return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].join('');
  } catch (e) { return ''; }
}

/** Anota (una sola vez por versión) que llegó una versión del servidor que no arranca. */
function inoferAnotarFalla_(err, code) {
  try {
    const props = PropertiesService.getScriptProperties();
    const huella = code ? inoferHuella_(code) : 'sin-codigo';
    const msg = 'La versión nueva del servidor no arranca: ' + String((err && err.message) || err).slice(0, 400);
    props.setProperty('INOFER_CARGA_ERROR', JSON.stringify({ at: new Date().toISOString(), mensaje: msg, huella: huella }));
    if (props.getProperty('INOFER_FALLA_HUELLA') === huella) return;
    props.setProperty('INOFER_FALLA_HUELLA', huella);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName('BD_Errores') || ss.insertSheet('BD_Errores');
    if (sh.getLastRow() < 1) sh.getRange(1, 1, 1, 10).setValues([['fecha', 'origen', 'version', 'usuario', 'equipo', 'donde', 'mensaje', 'detalle', 'veces', 'firma']]);
    sh.getRange(sh.getLastRow() + 1, 1, 1, 10).setNumberFormat('@').setValues([[new Date().toISOString(), 'servidor', '', '', '', 'Cargador (Código.gs)', msg + ' — se sigue usando la última que funcionaba.', String((err && err.stack) || '').slice(0, 2000), '1', 'servidor|cargador']]);
  } catch (e) { }
}

function inoferServidor_() {
  if (globalThis.__inoferSrv) return globalThis.__inoferSrv;
  const errores = [];
  // 1) memoria rápida: solo guarda versiones ya probadas
  let code = inoferCacheLeer_();
  if (code) {
    try { globalThis.__inoferSrv = inoferArmar_(code); return globalThis.__inoferSrv; }
    catch (e) { errores.push('memoria -> ' + e.message); }
  }
  // 2) GitHub: la versión nueva se prueba ANTES de guardarla
  for (let i = 0; i < INOFER_SERVIDOR_URLS.length; i++) {
    let txt = '';
    try {
      const r = UrlFetchApp.fetch(INOFER_SERVIDOR_URLS[i] + '?t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
      txt = r.getResponseCode() === 200 ? r.getContentText() : '';
      if (!txt) { errores.push(INOFER_SERVIDOR_URLS[i] + ' -> HTTP ' + r.getResponseCode()); continue; }
    } catch (e) { errores.push(INOFER_SERVIDOR_URLS[i] + ' -> ' + e.message); continue; }
    try {
      const srv = inoferArmar_(txt);
      inoferCacheGuardar_(txt);
      inoferGuardarCopia_(txt);
      try { PropertiesService.getScriptProperties().deleteProperty('INOFER_CARGA_ERROR'); } catch (e) { }
      globalThis.__inoferSrv = srv;
      return srv;
    } catch (e) {
      errores.push(INOFER_SERVIDOR_URLS[i] + ' -> no arranca: ' + e.message);
      inoferAnotarFalla_(e, txt);
    }
  }
  // 3) la última versión que funcionaba
  code = inoferLeerCopia_();
  if (code) {
    try {
      const srv = inoferArmar_(code);
      inoferCacheGuardar_(code); // así no se reintenta la versión rota en cada pedido (vuelve a mirar en 2 min)
      globalThis.__inoferSrv = srv;
      return srv;
    } catch (e) { errores.push('copia BD_Servidor -> ' + e.message); }
  }
  throw new Error('No se pudo cargar el servidor de INOFER. Detalle: ' + errores.join(' | '));
}

function doGet(e) { return inoferServidor_().doGet(e); }
function doPost(e) { return inoferServidor_().doPost(e); }

/**
 * EMERGENCIA: si te olvidás la clave del administrador, elegí esta función en el menú
 * de arriba y tocá "Ejecutar". La clave temporal nueva aparece en el registro de ejecución.
 */
function restablecerClaveAdmin() { return inoferServidor_().restablecerClaveAdmin(); }

// ===== Informe semanal por mail y copia de seguridad diaria =====
function inoferInformeSemanal() { return inoferServidor_().enviarInformeSemanal(false); }
function inoferRespaldoDiario() { return inoferServidor_().copiaDeSeguridad(); }
function activarAutomaticos() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (['inoferInformeSemanal', 'inoferRespaldoDiario'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('inoferInformeSemanal').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('inoferRespaldoDiario').timeBased().everyDays(1).atHour(3).create();
  MailApp.getRemainingDailyQuota(); DriveApp.getRootFolder();
  const r = inoferServidor_().copiaDeSeguridad() + ' | ' + inoferServidor_().enviarInformeSemanal(true);
  Logger.log(r);
  return r;
}
function probarInformePorMail() { Logger.log(inoferServidor_().enviarInformeSemanal(true)); }
