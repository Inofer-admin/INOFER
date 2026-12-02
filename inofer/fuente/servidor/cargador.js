// INOFER_SERVIDOR_OK — CARGADOR SEGURO (se publica como servidor.js; el Código.gs de Apps Script lo baja solo)
// ------------------------------------------------------------------------------------------------------------
// Este archivo es CHICO y casi nunca cambia. NO poner lógica acá: la lógica real está en servidor.gs,
// que se publica como servidor_nucleo.js. Este cargador:
//  1) baja el núcleo, lo PRUEBA (que arranque y tenga doGet/doPost) y recién ahí lo usa y lo guarda como "última buena";
//  2) si el núcleo nuevo viene roto, sigue con la última buena (hoja BD_Servidor_Nucleo) y lo anota en BD_Errores;
//  3) lo guarda en la memoria rápida de Google en pedazos (el núcleo pesa ~200 KB y la memoria acepta 100 KB por dato).
// Funciona con el Código.gs viejo (no hay que pegar nada en Apps Script). Si este archivo se rompiera, se cae todo:
// por eso publicar.sh lo prueba y la suite lo usa en todas las pruebas.
var NUCLEO_URLS = [
  'https://raw.githubusercontent.com/Inofer-admin/INOFER/main/inofer/servidor_nucleo.js',
  'https://inofer-admin.github.io/INOFER/inofer/servidor_nucleo.js'
];
var NUC_SEG = 120, NUC_PEDAZO = 90000, NUC_HOJA = 'BD_Servidor_Nucleo';

function nucArmar(code) {
  if (!code || code.indexOf('INOFER_NUCLEO_OK') === -1) throw new Error('no es el núcleo del servidor de INOFER');
  var srv = new Function(code)();
  if (!srv || typeof srv.doGet !== 'function' || typeof srv.doPost !== 'function') throw new Error('al servidor le faltan doGet/doPost');
  return srv;
}
function nucHuella(txt) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, txt, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
function nucCacheLeer() {
  try {
    var c = CacheService.getScriptCache(), n = Number(c.get('inofer_nuc_n') || 0);
    if (!n) return '';
    var k = []; for (var i = 0; i < n; i++) k.push('inofer_nuc_' + i);
    var m = c.getAll(k), t = '';
    for (var j = 0; j < n; j++) { if (m[k[j]] == null) return ''; t += m[k[j]]; }
    return t;
  } catch (e) { return ''; }
}
function nucCacheGuardar(code) {
  try {
    var c = CacheService.getScriptCache(), m = {}, n = 0;
    for (var p = 0; p < code.length; p += NUC_PEDAZO) m['inofer_nuc_' + (n++)] = code.substring(p, p + NUC_PEDAZO);
    c.putAll(m, NUC_SEG + 30);
    c.put('inofer_nuc_n', String(n), NUC_SEG);
  } catch (e) { }
}
function nucHoja() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(NUC_HOJA) || ss.insertSheet(NUC_HOJA);
}
function nucGuardarCopia(code) { // solo versiones YA probadas; escribe encima y después limpia lo que sobra
  try {
    var pr = PropertiesService.getScriptProperties(), h = nucHuella(code);
    if (pr.getProperty('INOFER_SRV_HUELLA') === h) return;
    var sh = nucHoja(), partes = [], i = 0;
    while (i < code.length) { // ningún pedazo empieza con = + - @ ' (la planilla los toma como fórmula o se come el apóstrofo)
      var fin = Math.min(i + 45000, code.length);
      while (fin < code.length && fin > i + 1 && "=+-@'".indexOf(code.charAt(fin)) !== -1) fin--;
      partes.push(code.substring(i, fin)); i = fin;
    }
    var ancho = Math.max(sh.getLastColumn(), partes.length), fila = partes.slice();
    while (fila.length < ancho) fila.push('');
    sh.getRange(1, 1, 1, ancho).setNumberFormat('@').setValues([fila]); // una sola escritura, sin borrar antes
    if (sh.getRange(1, 1, 1, ancho).getValues()[0].join('') !== code) return; // no quedó igual: no se marca como guardada
    pr.setProperty('INOFER_SRV_HUELLA', h);
    pr.setProperty('INOFER_SRV_OK_AT', new Date().toISOString());
  } catch (e) { }
}
function nucLeerCopia() {
  try { var sh = nucHoja(); return sh.getLastColumn() < 1 ? '' : sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].join(''); } catch (e) { return ''; }
}
function nucAnotarFalla(err, code) { // una sola vez por versión rota
  try {
    var pr = PropertiesService.getScriptProperties(), h = code ? nucHuella(code) : 'sin-codigo';
    var msg = 'La versión nueva del servidor no arranca: ' + String((err && err.message) || err).slice(0, 400);
    pr.setProperty('INOFER_CARGA_ERROR', JSON.stringify({ at: new Date().toISOString(), mensaje: msg, huella: h }));
    if (pr.getProperty('INOFER_FALLA_HUELLA') === h) return;
    pr.setProperty('INOFER_FALLA_HUELLA', h);
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('BD_Errores') || ss.insertSheet('BD_Errores');
    if (sh.getLastRow() < 1) sh.getRange(1, 1, 1, 10).setValues([['fecha', 'origen', 'version', 'usuario', 'equipo', 'donde', 'mensaje', 'detalle', 'veces', 'firma']]);
    sh.getRange(sh.getLastRow() + 1, 1, 1, 10).setNumberFormat('@').setValues([[new Date().toISOString(), 'servidor', '', '', '', 'Cargador', msg + ' — se sigue usando la última que funcionaba.', String((err && err.stack) || '').slice(0, 2000), '1', 'servidor|cargador']]);
  } catch (e) { }
}
function nucleo() {
  if (globalThis.__inoferNucleo) return globalThis.__inoferNucleo;
  var errores = [], code = nucCacheLeer();
  if (code) { try { return (globalThis.__inoferNucleo = nucArmar(code)); } catch (e) { errores.push('memoria -> ' + e.message); } }
  for (var i = 0; i < NUCLEO_URLS.length; i++) {
    var txt = '';
    try {
      var r = UrlFetchApp.fetch(NUCLEO_URLS[i] + '?t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
      txt = r.getResponseCode() === 200 ? r.getContentText() : '';
      if (!txt) { errores.push(NUCLEO_URLS[i] + ' -> HTTP ' + r.getResponseCode()); continue; }
    } catch (e) { errores.push(NUCLEO_URLS[i] + ' -> ' + e.message); continue; }
    try {
      var srv = nucArmar(txt);
      nucCacheGuardar(txt); nucGuardarCopia(txt);
      try { PropertiesService.getScriptProperties().deleteProperty('INOFER_CARGA_ERROR'); } catch (e) { }
      return (globalThis.__inoferNucleo = srv);
    } catch (e) { errores.push(NUCLEO_URLS[i] + ' -> no arranca: ' + e.message); nucAnotarFalla(e, txt); }
  }
  code = nucLeerCopia();
  if (code) {
    try { var s = nucArmar(code); nucCacheGuardar(code); return (globalThis.__inoferNucleo = s); }
    catch (e) { errores.push('copia ' + NUC_HOJA + ' -> ' + e.message); }
  }
  throw new Error('No se pudo cargar el servidor de INOFER. Detalle: ' + errores.join(' | '));
}
globalThis.INOFER_CARGADOR = 'seguro-servidor-1';
var INOFER_EXPORTA = {
  doGet: function (e) { return nucleo().doGet(e); },
  doPost: function (e) { return nucleo().doPost(e); },
  restablecerClaveAdmin: function () { return nucleo().restablecerClaveAdmin(); },
  enviarInformeSemanal: function (a, b) { return nucleo().enviarInformeSemanal(a, b); },
  copiaDeSeguridad: function () { return nucleo().copiaDeSeguridad(); }
};

// cualquier otra función que exporte el núcleo (las usan las pruebas y futuros disparadores) también pasa
return typeof Proxy === 'function' ? new Proxy(INOFER_EXPORTA, {
  get: function (t, k) {
    if (k in t) return t[k];
    if (typeof k !== 'string' || k === 'then') return undefined;
    var n = nucleo(), v = n[k];
    return typeof v === 'function' ? v.bind(n) : v;
  }
}) : INOFER_EXPORTA;
