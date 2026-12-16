// Red de seguridad de INOFER: pruebas automáticas que corren antes de cada publicación.
// Levanta una nube simulada (el Código.gs real + servidor.js con servicios de Google falsos) y abre la app en Chromium.
// Uso: node fuente/pruebas/suite.js   (sale con código 1 si algo falla)
const fs = require('fs'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const { chromium } = require('playwright');
const RAIZ = path.resolve(__dirname, '..', '..');           // carpeta inofer/
const FUENTE = path.join(RAIZ, 'fuente');
const PUERTO_NUBE = 18900 + Math.floor(Math.random() * 500), PUERTO_WEB = PUERTO_NUBE + 600;
const NUBE = `http://127.0.0.1:${PUERTO_NUBE}/exec`;
const resultados = [];
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'inofer-pruebas-'));
fs.writeFileSync(path.join(tmp, 'servidor_nucleo.js'), '// INOFER_NUCLEO_OK\n' + fs.readFileSync(path.join(FUENTE, 'servidor', 'servidor.gs'), 'utf8') + '\nreturn { doGet: doGet, doPost: doPost, restablecerClaveAdmin: restablecerClaveAdmin, enviarInformeSemanal: enviarInformeSemanal, copiaDeSeguridad: copiaDeSeguridad, revisarAvisosPush_: revisarAvisosPush_, turnoInformeCerca_: turnoInformeCerca_, fotoPlanRevisar_: fotoPlanRevisar_ };\n');
fs.writeFileSync(path.join(tmp, 'servidor.js'), fs.readFileSync(path.join(FUENTE, 'servidor', 'cargador.js'), 'utf8')); // como publicar.sh: servidor.js = cargador seguro
const html = fs.readFileSync(path.join(FUENTE, 'res', 'web', 'index.html'), 'utf8');
const VERSIONES_PRUEBA = ['2026.01.01.01', '2026.01.02.01'];

function web() {
  return http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/' || u === '/index.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); return; }
    // (16/12/2026) canal de versiones: como publicar.sh, versiones/<v>.html = la página con <base href="../"> y otra versión
    if (u === '/versiones/lista.json') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(VERSIONES_PRUEBA.map(v => ({ v })))); return; }
    const mv = /^\/versiones\/(\d{4}\.\d{2}\.\d{2}\.\d{2})\.html$/.exec(u);
    if (mv && VERSIONES_PRUEBA.includes(mv[1])) { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html.replace(/name="inofer-version" content="[^"]*"/, 'name="inofer-version" content="' + mv[1] + '"').replace('<head>', '<head><base href="../">')); return; }
    const f = path.join(FUENTE, 'res', 'web', u.replace(/\.\./g, ''));
    if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.end(fs.readFileSync(f)); return; }
    res.statusCode = 404; res.end('');
  }).listen(PUERTO_WEB);
}
async function prueba(nombre, fn) {
  const t0 = Date.now();
  try { await fn(); resultados.push({ nombre, ok: true, ms: Date.now() - t0 }); console.log('  ✓ ' + nombre); }
  catch (e) { resultados.push({ nombre, ok: false, error: e.message }); console.log('  ✗ ' + nombre + ' → ' + e.message); }
}
const ok = (c, m) => { if (!c) throw new Error(m); };
let SIN_NUBE = false;
async function equipo(b, vp) {
  const ctx = await b.newContext({ serviceWorkers: 'block', viewport: vp || { width: 1366, height: 900 } });
  // (16/12/2026) la revisión de fondo "OP nueva → Gantt" (parte 53) queda en pausa: movería el Gantt en medio de otras pruebas
  await ctx.addInitScript(() => { window.__inoferOpGanttPausa = true; });
  const p = await ctx.newPage();
  p._errs = []; p.on('pageerror', e => p._errs.push(e.message)); p.on('dialog', d => d.accept(p._respuesta || ''));
  await p.route(/fonts\.g|xlsx\.full/, r => r.fulfill({ body: '', contentType: 'text/css' }));
  await p.route(/cdn\.|jsdelivr|unpkg|cdnjs/, r => r.abort());
  await p.route(/script\.google\.com/, async r => {
    if (SIN_NUBE) { try { await r.abort('internetdisconnected'); } catch (e) { } return; }
    try { const u = new URL(r.request().url()); const resp = await r.fetch({ url: NUBE + u.search }); await r.fulfill({ response: resp, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' } }); } catch (e) { try { await r.abort(); } catch (er) { } }
  });
  await p.goto(`http://127.0.0.1:${PUERTO_WEB}/index.html`); await p.waitForTimeout(1500);
  return p;
}
async function ingresar(p, u, c) {
  await p.evaluate(([u, c]) => { document.getElementById('inoferInstallSkip')?.click(); document.getElementById('inoferSetupName').value = 'Admin'; document.getElementById('inoferLoginUser').value = u; document.getElementById('inoferLoginPass').value = c; const s2 = document.getElementById('inoferSetupPass2'); if (s2) s2.value = c; document.getElementById('inoferLoginBtn').click(); }, [u, c]);
  await p.waitForTimeout(3500);
  ok(await p.evaluate(() => !!(window.inoferSession || (typeof inoferSession !== 'undefined' && inoferSession))), 'no pudo iniciar sesión ' + u);
}
const nube = p => p.evaluate(async () => (await (await fetch(cloudApiUrl + '?action=json&t=' + Date.now() + inoferTokenParam())).json()));

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'nube_simulada.js'), path.join(RAIZ, 'Codigo.gs'), String(PUERTO_NUBE)], { env: Object.assign({}, process.env, { SRV_FILE: path.join(tmp, 'servidor.js'), NUCLEO_FILE: path.join(tmp, 'servidor_nucleo.js') }), stdio: 'ignore' });
  const w = web();
  await new Promise(r => setTimeout(r, 1200));
  const b = await chromium.launch();
  let A, B;
  try {
    console.log('Pruebas de INOFER');
    await prueba('Abre la app y crea el administrador', async () => { A = await equipo(b); await ingresar(A, 'admin', 'abcd12'); });
    // (13/11/2026) la app ya no trae la base de piezas adentro (repositorio público): se carga una base INVENTADA para las pruebas
    await prueba('Carga una base de piezas de prueba en la nube', async () => {
      const n = await A.evaluate(async () => {
        const combos = [['200N', '200V'], ['200V', '200N'], ['180', 'Z30'], ['Z30', 'H50'], ['H50', 'Z30'], ['180']];
        const mats = ['ALSI', 'ALSI', 'ZAMAC', 'ZAMAC', 'ZAMAC', 'ALSI'];
        const lista = [];
        for (let i = 0; i < 60; i++) {
          const ms = combos[i % combos.length], num = String(90100 + i * 7);
          lista.push({ id: 'cat-t' + i, part: num + (i % 4 === 0 ? '-PB' : ''), desc: 'PIEZA DE PRUEBA ' + i, mold: num, cavities: 1 + (i % 2), unitsPerHour: 60 + (i * 13) % 140,
            machines: ms.slice(), machine: (SHORT_TO_FULL_MACHINE[ms[0]] || ms[0]), material: mats[i % mats.length], weightWithSprueKg: Number((0.08 + (i % 9) * 0.05).toFixed(3)), weightOkGrs: 40 + (i % 9) * 30, recuperoKg: 0.02 });
        }
        lista.push({ id: 'cat-tr1', part: '90999-R', desc: 'PIEZA R DE PRUEBA', mold: '90999', cavities: 1, unitsPerHour: 80, machines: ['200N', '200V'], machine: SHORT_TO_FULL_MACHINE['200N'], material: 'ALSI', weightWithSprueKg: 0.25, weightOkGrs: 150 });
        partsCatalog = lista; savePartsCatalog(); try { renderPartsCatalogView(); } catch (e) { }
        await new Promise(r => setTimeout(r, 2500));
        return partsCatalog.length;
      });
      ok(n === 61, 'no quedó la base de prueba: ' + n);
    });
    await prueba('Estilos y gráficos incluidos (sin internet)', async () => {
      const r = await A.evaluate(() => ({ css: !!document.getElementById('inoferEstilos'), chart: typeof window.Chart === 'function', bg: getComputedStyle(document.body).backgroundColor }));
      ok(r.css && r.chart, 'faltan estilos o Chart.js dentro de la página'); ok(r.bg !== 'rgba(0, 0, 0, 0)', 'la página no tiene estilos aplicados');
    });
    await prueba('Todas las pestañas abren sin errores', async () => {
      for (const t of ['dashboard', 'records', 'orders', 'gantt', 'kpi', 'mant', 'stock', 'aud', 'calidad', 'ai']) { await A.evaluate(t => switchTab(t), t); await A.waitForTimeout(350); }
      ok(!A._errs.length, 'errores: ' + A._errs.slice(0, 3).join(' | '));
    });
    await prueba('Menú del encabezado: grupos visibles para el admin', async () => {
      const g = await A.evaluate(() => [...document.querySelectorAll('.nb-grupo')].map(b => b.dataset.g).join(','));
      ok(g === 'prod,plan,ana,ia,adm', 'grupos: ' + g);
    });
    await prueba('Carga rápida: crear orden y guardar un turno (llega a la nube)', async () => {
      await A.evaluate(async () => {
        inoferCargaRapida.abrir({ maq: '200V' }); await new Promise(r => setTimeout(r, 300));
        if (!document.getElementById('crNuevaForm')) document.getElementById('crNuevaBtn').click();
        await new Promise(r => setTimeout(r, 200));
        document.getElementById('crPieza').value = 'PRUEBA-1'; document.getElementById('crCantidad').value = '1000';
        document.getElementById('crNuevaForm').requestSubmit(); await new Promise(r => setTimeout(r, 300));
        document.getElementById('crOk').value = '150'; document.getElementById('crTurnoForm').requestSubmit();
      });
      await A.waitForTimeout(3000);
      const d = await nube(A);
      const o = (d.modules.orders || []).find(x => x.part === 'PRUEBA-1');
      ok(o && o.logs && o.logs.length === 1 && Number(o.logs[0].okPcs) === 150, 'el turno no está en la nube');
    });
    await prueba('Dos equipos cargan a la vez y no se pisan', async () => {
      await A.waitForTimeout(8500);
      B = await equipo(b); await ingresar(B, 'admin', 'abcd12'); await B.waitForTimeout(2500);
      await Promise.all([
        A.evaluate(() => { const o = productionOrders.find(x => x.part === 'PRUEBA-1'); o.logs.push({ id: 'lg-sA', date: '2026-01-05', turno: 'Tarde', startTime: '14:00', endTime: '22:00', okPcs: 10, operator: 'A' }); saveProductionOrders(); }),
        B.evaluate(() => { const o = productionOrders.find(x => x.part === 'PRUEBA-1'); o.logs.push({ id: 'lg-sB', date: '2026-01-05', turno: 'Noche', startTime: '22:00', endTime: '06:00', okPcs: 20, operator: 'B' }); saveProductionOrders(); })
      ]);
      await A.waitForTimeout(3000);
      const o = (await nube(A)).modules.orders.find(x => x.part === 'PRUEBA-1');
      const ids = o.logs.map(l => l.id);
      ok(ids.includes('lg-sA') && ids.includes('lg-sB'), 'se perdió un turno: ' + ids.join(','));
    });
    await prueba('Borrar una orden no la revive una copia vieja', async () => {
      await A.evaluate(() => { productionOrders.unshift({ id: 'ord-borrar', ordNumber: '99999', part: 'BORRAR', machine: 'H-50', qtyTarget: 1, status: 'En Proceso', logs: [] }); saveProductionOrders(); });
      await A.waitForTimeout(9000); await B.waitForTimeout(500);
      await A.evaluate(() => { productionOrders = productionOrders.filter(o => o.id !== 'ord-borrar'); saveProductionOrders(); });
      await A.waitForTimeout(2000);
      await B.evaluate(() => { const o = productionOrders.find(x => x.part === 'PRUEBA-1'); o.qtyTarget = 1200; saveProductionOrders(); });
      await B.waitForTimeout(2500);
      const d = await nube(A);
      ok(!d.modules.orders.some(o => o.id === 'ord-borrar'), 'la orden borrada volvió');
      ok(d.modules.orders.find(o => o.part === 'PRUEBA-1').qtyTarget === 1200, 'no se guardó el cambio del otro equipo');
    });
    await prueba('Sin internet: guarda en el equipo y sube al volver', async () => {
      SIN_NUBE = true;
      await A.evaluate(() => { const o = productionOrders.find(x => x.part === 'PRUEBA-1'); o.logs.push({ id: 'lg-off', date: '2026-01-06', turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 33, operator: 'Offline' }); saveProductionOrders(); });
      await A.waitForTimeout(1500);
      const pend = await A.evaluate(() => inoferModsPendientes());
      ok(pend.includes('orders'), 'no quedó pendiente');
      await A.reload(); await A.waitForTimeout(3000);
      ok(await A.evaluate(() => productionOrders.some(o => (o.logs || []).some(l => l.id === 'lg-off'))), 'se perdió al recargar sin internet');
      SIN_NUBE = false;
      await A.evaluate(() => window.dispatchEvent(new Event('online'))); await A.waitForTimeout(4000);
      const o = (await nube(A)).modules.orders.find(x => x.part === 'PRUEBA-1');
      ok(o.logs.some(l => l.id === 'lg-off'), 'no subió al volver internet');
      ok(o.logs.some(l => l.id === 'lg-sB'), 'al subir pisó el turno del otro equipo');
    });
    await prueba('Asistente del Gantt aplica un pedido simple', async () => {
      const r = await A.evaluate(async () => {
        // la app ya no trae semanas de ejemplo: se crea una con el botón, como haría el usuario
        if (!getActiveGanttWeek()) { switchTab('gantt'); await new Promise(r => setTimeout(r, 200)); document.getElementById('createNewGanttWeekBtn').click(); }
        const cat = partsCatalog.find(c => (c.machines || []).includes('200N') && !/-R$/.test(c.part));
        const t = await inoferGanttEjecutar(`poné 300 de la ${cat.part} en la 200N el miércoles`);
        const w = ganttWeeksData[activeGanttWeekCode];
        return { t: String(t), ok: ((w.machines['200N'] || {}).items || []).some(it => it.part === cat.part && Number(it.dailyQty[3]) >= 300) };
      });
      ok(r.ok, 'no se aplicó: ' + r.t.slice(0, 120));
    });
    await prueba('Permisos: operario sin carga manual ni Admin', async () => {
      await A.evaluate(() => inoferCloudPost({ action: 'saveUser', token: inoferAuthToken(), user: { usuario: 'operario', nombre: 'Operario', clave: 'oper11', rol: 'usuario', permisos: { partes: 'edit', ordenes: 'edit', catalogo: 'none', gantt: 'view', ia: 'none', indicadores: 'none' } } }));
      const O = await equipo(b); await ingresar(O, 'operario', 'oper11'); await O.waitForTimeout(1500);
      const r = await O.evaluate(async () => ({ g: [...document.querySelectorAll('.nb-grupo')].map(b => b.dataset.g).join(','), add: (await inoferCloudPost({ action: 'add', token: inoferAuthToken(), entry: { id: 'rec-x', date: '2026-01-05', machine: 'H-50', shift: 'Mañana', available: 8 } })).error, aud: (await inoferCloudPost({ action: 'audListar', token: inoferAuthToken() })).error }));
      ok(!r.g.includes('adm') && !r.g.includes('ia'), 've menús que no debe: ' + r.g);
      ok(r.add === 'permiso', 'pudo cargar un parte manual sin estar habilitado');
      ok(!!r.aud, 'pudo leer el registro de cambios');
      ok(!O._errs.length, 'errores: ' + O._errs.slice(0, 2).join(' | '));
    });
    await prueba('Informe semanal y registro de cambios', async () => {
      const r = await A.evaluate(async () => ({ inf: await inoferCloudPost({ action: 'informeSemanal', token: inoferAuthToken(), semana: '2026-01-05' }), aud: await inoferCloudPost({ action: 'audListar', token: inoferAuthToken() }) }));
      ok(r.inf.status === 'ok' && /Informe semanal/.test(r.inf.html), 'el informe no se armó');
      ok(r.aud.status === 'ok' && r.aud.filas.some(f => /PRUEBA-1/.test(f.detalle)), 'el registro no tiene los cambios');
    });
    await prueba('Editar la fecha de un parte no la corre un día', async () => {
      const r = await A.evaluate(async () => {
        const t = inoferAuthToken(), e = { id: 'rec-fecha', date: '2026-10-25', machine: 'H-50', shift: 'Mañana', available: 8 };
        await inoferCloudPost({ action: 'add', token: t, entry: e });
        const ed = await inoferCloudPost({ action: 'edit', token: t, entry: Object.assign({}, e, { date: '2026-10-27' }) });
        const rep = await inoferCloudPost({ action: 'replace', token: t, records: [Object.assign({}, e, { id: 'rec-fecha2', date: '2026-10-28' })], borrados: [] });
        const n = await (await fetch(cloudApiUrl + '?action=json&t=' + Date.now() + inoferTokenParam())).json();
        const L = n.records || n.registros || [];
        const f = id => (L.find(x => x.id === id) || {}).date;
        await inoferCloudPost({ action: 'replace', token: t, records: [], borrados: ['rec-fecha', 'rec-fecha2'] });
        return { a: f('rec-fecha'), b: f('rec-fecha2'), ed: ed.status || ed.error };
      });
      ok(r.a === '2026-10-27' && r.b === '2026-10-28', 'la fecha cambió: ' + JSON.stringify(r));
    });
    await prueba('Informe por mail: día, hora y remitente configurables', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        inoferInformeSemanal('2026-01-05'); await w(300);
        document.querySelector('#infMailCfg').click(); await w(200);
        const dia = document.querySelector('#infDia'), hora = document.querySelector('#infHora');
        const antes = { dia: dia && dia.value, hora: hora && hora.value };
        document.querySelector('#infEmails').value = 'a@b.com';
        dia.value = '5'; hora.value = '15'; document.querySelector('#infAlias').value = 'inofer.informes@gmail.com';
        document.querySelector('#infMailSave').click(); await w(1500);
        const c = inoferModLocal('informes') || {};
        return { antes, dia: c.dia, hora: c.hora, alias: c.alias, emails: c.emails };
      });
      const env = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const b = document.querySelector('#infEnviar'); if (!b) return { boton: false };
        b.click(); await w(2500);
        const t = document.getElementById('toastNotification');
        return { boton: true, toast: t ? t.textContent : '', ult: (await inoferCloudPost({ action: 'respaldoInfo', token: inoferAuthToken() })).informe };
      });
      ok(env.boton && /Informe enviado a a@b\.com/.test(env.toast) && env.ult && /a mano/.test(env.ult.como), 'no envió el informe en el momento: ' + JSON.stringify(env));
      ok(r.antes.dia === '1' && r.antes.hora === '7', 'el horario por defecto no es lunes 7: ' + JSON.stringify(r.antes));
      ok(r.dia === 5 && r.hora === 15 && r.alias === 'inofer.informes@gmail.com' && r.emails.join() === 'a@b.com', 'no guardó el horario: ' + JSON.stringify(r));
      await A.evaluate(() => { const m = document.getElementById('inoferPlantaModal'); if (m) m.remove(); });
    });
    await prueba('Informe por mail: sale a la hora elegida (disparador exacto + ventana de 2 h)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const run = code => pedir('/__run?f=' + encodeURIComponent('(function(){ ' + code + ' })'));
      const props = async () => JSON.parse(await pedir('/__state')).props;
      const ba = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Buenos_Aires', weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).forEach(p => { ba[p.type] = p.value; });
      const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[ba.weekday], hora = Number(ba.hour);
      const guardar = async (h) => A.evaluate(async (c) => { const m = inoferModLocal('informes'); Object.assign(m, { emails: ['a@b.com'], activo: true, dia: c.dia, hora: c.hora, alias: '' }); inoferModGuardar('informes'); await new Promise(r => setTimeout(r, 2500)); }, h);
      const limpiar = "const p = PropertiesService.getScriptProperties(); Object.keys(p.getProperties()).filter(k => /^INFORME_ENVIADO_/.test(k)).forEach(k => p.deleteProperty(k));";
      const enviar = "PropertiesService.getScriptProperties().setProperty('__R', String(inoferServidor_().enviarInformeSemanal(false)));";
      // 1) horario = ahora → manda; guardar programó el próximo (la semana que viene a esa hora)
      await guardar({ dia: dow, hora });
      let pr = await props();
      const prox = pr.INFORME_PROXIMO ? new Date(pr.INFORME_PROXIMO) : null;
      const proxBA = prox ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Buenos_Aires', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(prox) : '';
      await run(limpiar + enviar); pr = await props(); const r1 = pr.__R;
      await run(enviar); pr = await props(); const r2 = pr.__R;
      // 2) horario a otra hora (12 h corrido) → no manda aunque sea el mismo día
      await run(limpiar); await guardar({ dia: dow, hora: (hora + 12) % 24 });
      await run(enviar); pr = await props(); const r3 = pr.__R;
      // 3) el disparador se adelanta 10 min: igual reconoce el horario de hoy
      await run("const s = inoferServidor_(); const c = { dia: " + dow + ", hora: " + hora + " }; const f = s.turnoInformeCerca_(c, new Date()); const g = s.turnoInformeCerca_(c, new Date(f.getTime() - 10 * 60000)); PropertiesService.getScriptProperties().setProperty('__R', String(f.getTime() === g.getTime()));");
      pr = await props(); const r4 = pr.__R;
      // 4) el envío programado quedó con otro horario (viejo) → el control de cada hora lo corrige solo
      await run("PropertiesService.getScriptProperties().setProperty('INFORME_PROGCFG', '1-14');" + enviar); pr = await props(); const r5 = pr.INFORME_PROGCFG;
      const info = await A.evaluate(async () => inoferCloudPost({ action: 'respaldoInfo', token: inoferAuthToken() }));
      await run(limpiar);
      ok(r4 === 'true', 'con el disparador adelantado no reconoce el horario: ' + r4);
      ok(r5 === dow + '-' + ((hora + 12) % 24), 'no corrigió el horario viejo: ' + r5);
      ok(info.tipos && info.tipos.prod && info.tipos.prod.hora === (hora + 12) % 24, 'respaldoInfo sin el horario de la nube: ' + JSON.stringify(info.tipos));
      ok(prox && prox > new Date() && proxBA === String(hora).padStart(2, '0') + ':00' && pr.INFORME_AT_UID, 'no programó el envío exacto: ' + JSON.stringify({ prox: pr.INFORME_PROXIMO, proxBA }));
      ok(/Informe enviado/.test(r1) && /ya se envió/.test(r2), 'a la hora elegida no mandó (o mandó dos veces): ' + JSON.stringify({ r1, r2 }));
      ok(/no es el día y la hora/i.test(r3), 'mandó fuera de horario: ' + r3);
      ok(info.proximo && info.zona && info.chequeo && info.chequeo.local, 'respaldoInfo sin el horario: ' + JSON.stringify(info).slice(0, 300));
    });
    await prueba('Tres informes por mail: producción, mantenimiento y órdenes, cada uno con sus mails', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const t = inoferAuthToken();
        const inf = async tipo => inoferCloudPost({ action: 'informeSemanal', token: t, semana: '2026-01-05', tipo });
        const p = await inf('prod'), m = await inf('mant'), o = await inf('ord');
        // pantalla: tarjetas de los tres y cambio de informe
        inoferInformeSemanal('2026-01-05'); await w(600);
        document.querySelector('#infMailCfg').click(); await w(300);
        const hay = ['#infEmails', '#infEmails_mant', '#infEmails_ord', '#infIgual_mant'].every(s => !!document.querySelector(s))
          && (!document.querySelector('#infIgual_ord').checked || (document.querySelector('#infDia_ord').disabled && document.querySelector('#infHora_ord').value === document.querySelector('#infHora').value));
        document.querySelector('#infEmails_mant').value = 'mant@prueba.com'; document.querySelector('#infIgual_mant').checked = false;
        document.querySelector('#infDia_mant').value = '2'; document.querySelector('#infHora_mant').value = '8';
        document.querySelector('#infEmails_ord').value = 'ord@prueba.com';
        document.querySelector('#infMailSave').click(); await w(2500);
        const c = inoferModLocal('informes') || {};
        document.querySelector('[data-inftipo="mant"]').click(); await w(1200);
        const fr = document.querySelector('#infFrame'); const txtFrame = fr && fr.srcdoc || '';
        const env = await inoferCloudPost({ action: 'informeEnviarAhora', token: t, semana: '2026-01-05', tipo: 'mant' });
        const mm = document.getElementById('inoferPlantaModal'); if (mm) mm.remove();
        return { p: [p.status, /Informe semanal de producción/.test(p.html), /Material consumido/.test(p.html), /Órdenes completadas/.test(p.html)], m: [m.status, /Mantenimiento/.test(m.html), /Trabajos de la semana/.test(m.html), /Piezas buenas/i.test(m.html)], o: [o.status, /Órdenes de producción/.test(o.html), /Abiertas/.test(o.html)],
          hay, cfg: c.tipos, frame: /Trabajos de la semana/.test(txtFrame), env: env.mensaje || env.error };
      });
      const props = JSON.parse(await pedir('/__state')).props;
      ok(r.p[0] === 'ok' && r.p[1] && r.p[2] && !r.p[3], 'producción: ' + JSON.stringify(r.p));
      ok(r.m[0] === 'ok' && r.m[1] && r.m[2] && !r.m[3], 'mantenimiento: ' + JSON.stringify(r.m));
      ok(r.o[0] === 'ok' && r.o[1] && r.o[2], 'órdenes: ' + JSON.stringify(r.o));
      ok(r.hay && r.cfg && r.cfg.mant && r.cfg.mant.emails.join() === 'mant@prueba.com' && r.cfg.mant.dia === 2 && r.cfg.mant.hora === 8 && r.cfg.ord.emails.join() === 'ord@prueba.com', 'config por informe: ' + JSON.stringify(r.cfg));
      ok(r.frame && /Informe de mantenimiento enviado a mant@prueba\.com/.test(r.env), 'ver y enviar el de mantenimiento: ' + JSON.stringify({ frame: r.frame, env: r.env }));
      ok(props.INFORME_PROXIMO_MANT && props.INFORME_PROXIMO_ORD, 'no programó mantenimiento/órdenes: ' + JSON.stringify(Object.keys(props).filter(k => /INFORME_/.test(k))));
      await A.evaluate(async () => { const c = inoferModLocal('informes'); delete c.tipos; inoferModGuardar('informes'); await new Promise(r => setTimeout(r, 1500)); });
    });
    await prueba('Órdenes desde el Gantt: propone, aprueba, ajusta y borra', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const hoy = iso(new Date());
        let wk = Object.values(ganttWeeksData).find(x => [0, 1, 2, 3, 4, 5, 6].some(d => inoferFechaDia(x, d) === hoy));
        if (!wk) { const l = new Date(); l.setDate(l.getDate() - ((l.getDay() + 6) % 7)); wk = { code: 'SEM-PR', name: 'Prueba', startDate: iso(l), machines: {} }; ganttWeeksData['SEM-PR'] = wk; }
        const d = [0, 1, 2, 3, 4, 5, 6].find(x => inoferFechaDia(wk, x) === hoy);
        wk.machines['Z30'] = wk.machines['Z30'] || { aux: {}, items: [] };
        const q = [0, 0, 0, 0, 0, 0, 0]; q[d] = 777;
        wk.machines['Z30'].items.push({ id: 'gi-pr', part: 'GANTT-PR', dailyQty: q, stdRate: 100, totalQty: 777 });
        saveGanttWeeks(); await w(600);
        const p1 = inoferPropuestasGantt().filter(p => p.x && p.x.part === 'GANTT-PR').map(p => p.tipo);
        inoferRevisarGantt(); await w(200);
        document.querySelector('#inoferPlantaModal .gp-ok').click(); await w(800);
        const o = productionOrders.find(o => o.part === 'GANTT-PR');
        const creada = !!o && o.qtyTarget === 777 && !!o.gantt;
        wk.machines['Z30'].items.find(i => i.id === 'gi-pr').dailyQty[d] = 900; saveGanttWeeks(); await w(600);
        const p2 = inoferPropuestasGantt().filter(p => p.o === o).map(p => p.tipo + ':' + p.qty);
        inoferRevisarGantt(); await w(200); document.querySelector('#inoferPlantaModal .gp-ok').click(); await w(500);
        wk.machines['Z30'].items = wk.machines['Z30'].items.filter(i => i.id !== 'gi-pr'); saveGanttWeeks(); await w(600);
        const p3 = inoferPropuestasGantt().filter(p => p.o && p.o.part === 'GANTT-PR').map(p => p.tipo);
        inoferRevisarGantt(); await w(200); document.querySelector('#inoferPlantaModal .gp-ok').click(); await w(500);
        return { p1, creada, p2, qty: o && o.qtyTarget, p3, borrada: !productionOrders.some(x => x.part === 'GANTT-PR') };
      });
      ok(r.p1.includes('nueva') && r.creada, 'no creó la orden: ' + JSON.stringify(r));
      ok(r.p2[0] === 'ajuste:900' && r.qty === 900, 'no ajustó la cantidad: ' + JSON.stringify(r));
      ok(r.p3[0] === 'borrar' && r.borrada, 'no la borró al sacarla del Gantt: ' + JSON.stringify(r));
    });
    await prueba('Turno en 3 toques con operarios y parada frecuente', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        inoferCargaRapida.abrir({ maq: '200V' }); await w(300);
        document.getElementById('crOperCfgBtn').click(); await w(150);
        const ta = document.querySelector('#crOperCfg .cro-txt[data-m="200V"]'); ta.value = 'Juan\nPedro'; ta.dispatchEvent(new Event('change', { bubbles: true })); await w(200);
        const o = productionOrders.find(x => x.part === 'PRUEBA-1');
        inoferCargaRapida.abrir({ maq: '200V', ordId: o.id }); await w(400);
        const sugerido = Number(document.getElementById('crOk').value);
        document.querySelector('.cr-delta[data-d="-10"]').click();
        const chip = document.querySelector('.cr-pchip'); chip.click(); await w(100);
        document.querySelector('#crParadasList .cr-prow:last-child .cr-padd[data-m="30"]').click();
        [...document.querySelectorAll('.cr-oper')].find(b => b.dataset.n === 'Pedro').click();
        const antes = o.logs.length;
        document.getElementById('crTurnoForm').requestSubmit(); await w(300);
        // otra prueba ya cargó este turno en la 200V: aparece el aviso de horarios pisados → "Guardar igual"
        const pis = document.querySelector('#crPisada [data-p="igual"]'); if (pis) { pis.click(); await w(400); }
        const l = o.logs[o.logs.length - 1];
        return { sugerido, n: o.logs.length - antes, ok: l.okPcs, op: l.operator, par: (l.paradas || []).map(p => p.codigo + ':' + p.min).join(','), chip: chip.dataset.cod };
      });
      ok(r.sugerido > 0, 'no vino la cantidad sugerida');
      ok(r.n === 1 && r.ok === r.sugerido - 10 && r.op === 'Pedro' && r.par === r.chip + ':30', 'el turno no quedó bien: ' + JSON.stringify(r));
    });
    await prueba('Pantalla Hoy y OEE', async () => {
      const r = await A.evaluate(async () => {
        switchTab('hoy'); await new Promise(r => setTimeout(r, 400));
        const t = document.getElementById('viewHoy').innerText;
        const reg = [{ fromOrder: true, ordId: 'x', part: 'NOEXISTE', machine: 'H-50', available: 8, okPcs: 900, scrapPcs: 100, parada_maquina: 2 }];
        const o = inoferOEE(reg);
        switchTab('dashboard'); await new Promise(r => setTimeout(r, 400));
        return { hoy: /Hoy ·/.test(t) && /Producido hoy/i.test(t) && /200V/.test(t), D: o.D, C: o.C, tablero: !!document.getElementById('oeeTablero') };
      });
      ok(r.hoy, 'la pantalla Hoy no se dibujó');
      ok(Math.abs(r.D - 0.75) < 1e-9 && Math.abs(r.C - 0.9) < 1e-9, 'el OEE calcula mal: ' + JSON.stringify(r));
      ok(r.tablero, 'falta el OEE en el tablero');
    });
    await prueba('Avisar rotura con foto: para la máquina, avisa y se resuelve', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 20, 20);
        const foto = c.toDataURL('image/jpeg', 0.6);
        const d = await inoferCloudPost({ action: 'avisarRotura', token: inoferAuthToken(), maquina: 'H50', motivo: '4-Rotura hidráulica', descripcion: 'pierde aceite', parada: true, foto });
        applyCloudModules(d.modules); await w(300);
        const parada = !inoferMaquinaEstado('H50').activa;
        const rot = (d.modules.mantenimiento.roturas || []).find(x => x.maquina === 'H50' && x.estado === 'abierta');
        const f = await inoferCloudPost({ action: 'fotoLeer', token: inoferAuthToken(), id: rot.fotoId });
        const sol = await inoferCloudPost({ action: 'solListar', token: inoferAuthToken() });
        switchTab('mant'); await w(500);
        const seccion = !!document.getElementById('mantRoturas') && /pierde aceite/.test(document.getElementById('mantRoturas').innerText);
        const d2 = await inoferCloudPost({ action: 'roturaResolver', token: inoferAuthToken(), id: rot.id, nota: 'cambio de manguera', habilitar: true });
        applyCloudModules(d2.modules); await w(25000);
        return { parada, foto: (f.foto || '').startsWith('data:image/jpeg'), sol: (sol.solicitudes || []).some(s => /Rotura en la H50/.test(s.titulo)), seccion, habilitada: inoferMaquinaEstado('H50').activa, trabajo: (d2.modules.mantenimiento.trabajos || []).some(t => t.roturaId === rot.id) };
      });
      ok(r.parada && r.foto && r.sol, 'el aviso no hizo todo: ' + JSON.stringify(r));
      ok(r.seccion, 'no aparece en Mantenimiento');
      ok(r.habilitada && r.trabajo, 'al resolver no habilitó la máquina o no registró el trabajo: ' + JSON.stringify(r));
    });
    await prueba('Modo tablet "Mi máquina"', async () => {
      const T = await equipo(b, { width: 800, height: 1100 }); await ingresar(T, 'admin', 'abcd12');
      await T.goto(`http://127.0.0.1:${PUERTO_WEB}/index.html?mimaquina=200V`); await T.waitForTimeout(4500);
      const r = await T.evaluate(() => ({ vis: !document.getElementById('viewMiMaq').classList.contains('hidden'), txt: document.getElementById('viewMiMaq').innerText }));
      ok(r.vis && /200V/.test(r.txt) && /CARGAR TURNO/.test(r.txt), 'no entró a la pantalla de la máquina');
      await T.evaluate(() => document.getElementById('mmCargar').click()); await T.waitForTimeout(500);
      const r2 = await T.evaluate(() => ({ cr: !document.getElementById('orderSubViewRapida').classList.contains('hidden'), maq: inoferCargaRapida.estado.maq, volver: !document.getElementById('mmVolver').classList.contains('hidden'), lugar: document.body.style.paddingBottom }));
      ok(r2.cr && r2.maq === '200V' && r2.volver, 'el botón Cargar turno no llevó a la carga: ' + JSON.stringify(r2));
      ok(r2.lugar === '88px', 'el botón Volver puede tapar Guardar turno: ' + JSON.stringify(r2));
      await T.evaluate(() => switchTab('mimaq')); await T.waitForTimeout(300);
      const alto = await T.evaluate(() => ({ h: document.getElementById('mmCambiar').getBoundingClientRect().height, pad: document.body.style.paddingBottom }));
      ok(alto.h >= 40 && alto.pad === '', 'Cambiar de máquina muy chico o sobra el espacio: ' + JSON.stringify(alto));
      ok(!T._errs.length, 'errores: ' + T._errs.slice(0, 2).join(' | '));
    });
    await prueba('Copia de seguridad descargable', async () => {
      const [dl] = await Promise.all([A.waitForEvent('download', { timeout: 15000 }), A.evaluate(async () => { inoferAlmacenamiento(); await new Promise(r => setTimeout(r, 1500)); document.getElementById('almBajar').click(); })]);
      const p = await dl.path(); const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      ok(j.app === 'INOFER' && j.modulos && Array.isArray(j.modulos.orders), 'la copia no tiene los datos');
      await A.evaluate(() => document.getElementById('inoferPlantaModal') && document.getElementById('inoferPlantaModal').remove());
    });
    await prueba('Gráfico de facturación de la semana en el Gantt', async () => {
      const r = await A.evaluate(async () => {
        if (!getActiveGanttWeek() && Object.keys(ganttWeeksData).length) activeGanttWeekCode = Object.keys(ganttWeeksData).find(k => Object.values(ganttWeeksData[k].machines || {}).some(m => (m.items || []).length)) || Object.keys(ganttWeeksData)[0];
        const w = getActiveGanttWeek(); const it = Object.values(w.machines).flatMap(m => m.items || []).find(i => (i.dailyQty || []).some(q => Number(q) > 0));
        const c = partsCatalog.find(x => x.part === it.part) || (partsCatalog.push({ id: 'cat-pr', part: it.part, machines: [] }), partsCatalog[partsCatalog.length - 1]); c.precio = 1000;
        switchTab('gantt'); await new Promise(r => setTimeout(r, 300)); inoferGraficoFacturacion(); await new Promise(r => setTimeout(r, 300));
        const i = document.getElementById('gfMeta'); i.value = '1.000.000'; i.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(r => setTimeout(r, 300));
        return { card: !!document.getElementById('ganttFactCard'), canvas: !!document.getElementById('gfCanvas'), meta: getActiveGanttWeek().metaFacturacion, txt: document.getElementById('ganttFactCard').innerText };
      });
      ok(r.card && r.canvas && r.meta === 1000000 && /% de la meta/.test(r.txt), 'el gráfico de facturación no quedó bien: ' + JSON.stringify(r).slice(0, 200));
    });
    await prueba('Planilla de análisis: se guarda en la nube y vuelve al abrir', async () => {
      const tsv = await A.evaluate(async () => {
        switchTab('gantt'); await new Promise(r => setTimeout(r, 200));
        const ps = partsCatalog.filter(c => !/-R$/.test(c.part)).slice(0, 3);
        const v = 'CODIGO\tDESCRIPCION\tSTOCK\tCONSUMO\n' + ps.map((c, i) => `${c.part}\tPIEZA ${i}\t${100 * (i + 1)}\t${50 * (i + 1)}`).join('\n');
        const ta = document.getElementById('autoGanttPasteArea'); ta.blur(); ta.value = v; inoferAnalisis.revisar(); return v;
      });
      await A.waitForTimeout(2500);
      const d = await nube(A);
      ok(d.modules.analisis && d.modules.analisis.tsv === tsv && d.modules.analisis.filas === 3, 'no se subió la planilla: ' + JSON.stringify(d.modules.analisis || null).slice(0, 120));
      await A.evaluate(() => localStorage.removeItem('tablero_inyectoras_analisis_v1'));
      await A.reload(); await A.waitForTimeout(4000);
      const r = await A.evaluate(() => ({ v: document.getElementById('autoGanttPasteArea').value, b: document.getElementById('uploadedExcelStatusBadge').textContent }));
      ok(r.v === tsv, 'al abrir no volvió la planilla de la nube');
      ok(/3 piezas/.test(r.b), 'el cartel no dice la planilla: ' + r.b);
    });
    await prueba('Indicadores: subir planillas (indicadores, SCRAP y control de producción) con permisos', async () => {
      await A.addScriptTag({ path: path.join(FUENTE, 'vendor', 'xlsx-0.18.5.full.min.js') });
      const r = await A.evaluate(async () => {
        switchTab('kpi'); await new Promise(r => setTimeout(r, 300));
        const archivo = (nombre, hojas) => { const wb = XLSX.utils.book_new(); hojas.forEach(([n, filas]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(filas, { cellDates: true }), n)); return new File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], nombre); };
        const yaInyOct = (inoferKpiData('inyeccion').datos.find(x => x.mes === '2025-10') || {}).valor;
        const ind = archivo('indicadores_prueba.xlsx', [['INOFER', [[], ['Periodo', 'Eficiencia de inyeccion', '%Scrap', 'Piezas Fabricadas', 'Rendimiento por Kilo', 'Facturacion Prom. Diaria'], [new Date(2025, 9, 1), 0.5, 0.03, 1000, 5000, 100000], [new Date(2030, 0, 1), 0.81, 0.02, 2000, 6000, 200000]]]]);
        const cab = (s) => ['CODIGO DE PLANO', '$$', s === 'i' ? 'CANT INYECTADA' : 'CANT REBABDAS ', s === 'i' ? 'COSTO INYECCION' : 'COSTO REBABADO', 'SCRAP', 'COSTO SCRAP', '%SCRAP', null, 'Nº Pieza', 'Causa', 'Total'];
        const scrap = archivo('SCRAP_Marzo_30.xlsx', [['REBABADO', [cab('r'), ['PZ-1', 10, 100, 1000, 5, 50, 0.05, null, 'PZ-1', 'Golpes', 5]]], ['INYECCION', [cab('i'), ['PZ-1', 10, 1000, 10000, 20, 200, 0.02, null, 'PZ-1', 'Bajo peso', 20], ['PZ-2', 20, 500, 10000, '-', null, null]]]]);
        const H = ['ORDEN DE PRODUCCION', 'CODIGO PB', 'FECHA ', 'TURNO', 'OPERARIO', 'TIEMPO DISPONIBLE', 'HORA INICIO', 'HORA FINAL', 'TIEMPO DE TRABAJO', 'TIEMPO STAND.', 'PIEZAS POR TURNO', 'PRODUCCION REAL POR TURNO', 'EFICIENCIA %', 'UTILIZACION'];
        const ctl = archivo('CONTROL_PRUEBA.xlsx', [['CONTROL DE PRODUCCION MARZO', [H, [1, 'PZ-1', new Date(2030, 2, 3), 'MAÑANA', 'PEREZ', 420, null, null, 420, 1, 420, 336, 0.8, 1], [1, 'PZ-1', new Date(2030, 2, 3), 'TARDE', 'GOMEZ', 510, null, null, 255, 1, 255, 255, 1, 0.5], [1, 'PZ-1', new Date(1900, 4, 14), 'TARDE', 'GOMEZ', 510, null, null, 255, 1, 255, 255, 1, 0.5]]], ['BASE DE DATOS', [['CODIGO', 'DESCRP.']]]]);
        await inoferKpiPlanillas.subir([ind, scrap, ctl]);
        const prev = document.getElementById('kpiSubirPrev').innerText;
        const txt = inoferKpiPlanillas.cargarPrevia({ reemplazar: false }); document.getElementById('kpiSubirPrev').remove();
        await new Promise(r => setTimeout(r, 2500));
        const M = inoferKpiPlanillas.estado();
        inoferKpiActual = 'scrapDet'; inoferRenderKpi(); await new Promise(r => setTimeout(r, 300));
        const vistaScrap = document.getElementById('kpiBody').innerText;
        inoferKpiActual = 'rebOp'; inoferRenderKpi(); await new Promise(r => setTimeout(r, 300));
        const vistaReb = document.getElementById('kpiBody').innerText;
        inoferKpiActual = 'rendKilo'; inoferRenderKpi(); await new Promise(r => setTimeout(r, 300));
        return { prev, txt, yaInyOct, inyOct: (inoferKpiData('inyeccion').datos.find(x => x.mes === '2025-10') || {}).valor, iny30: (inoferKpiData('inyeccion').datos.find(x => x.mes === '2030-01') || {}).valor, pz: (inoferKpiData('piezas').datos.find(x => x.mes === '2030-01') || {}).valor, rk: (inoferKpiData('rendKilo').datos.find(x => x.mes === '2030-01') || {}).valor,
          sd: M.scrapDet.meses['2030-03'], sc: M.scrapCosto.meses['2030-03'], reb: (M.rebabadoOp.meses['2030-03'] || {}).f, vistaScrap, vistaReb, rkTxt: document.getElementById('kpiBody').innerText.slice(0, 400) };
      });
      ok(/1900/.test(r.prev) && /fecha mal escrita/.test(r.prev), 'no avisó la fecha mal escrita: ' + r.prev.slice(0, 300));
      ok(r.inyOct === r.yaInyOct || (r.yaInyOct === undefined && r.inyOct === 50), 'pisó un mes que ya estaba sin pedirlo: ' + r.inyOct + ' vs ' + r.yaInyOct);
      ok(r.iny30 === 81 && r.pz === 2000 && r.rk === 6000, 'no cargó los indicadores: ' + JSON.stringify([r.iny30, r.pz, r.rk]));
      ok(r.sd && r.sd.iny.prod === 1500 && r.sd.iny.malas === 20 && r.sd.reb.malas === 5 && r.sd.causas.length === 2 && r.sc && r.sc.iny.costoScrap === 200, 'scrap mal leído: ' + JSON.stringify([r.sd, r.sc]));
      ok(r.reb && r.reb.length === 2 && r.reb[0][4] === 'PEREZ' && r.reb[0][2] === 3 && r.reb[0][3] === 'M', 'control mal leído: ' + JSON.stringify(r.reb));
      ok(/1,33%/.test(r.vistaScrap) && /Bajo peso/.test(r.vistaScrap), 'la vista de scrap no muestra bien: ' + r.vistaScrap.slice(0, 300));
      ok(/PEREZ/.test(r.vistaReb) && /591/.test(r.vistaReb), 'la vista de rebabado no muestra bien: ' + r.vistaReb.slice(0, 300));
      ok(/\$ 6\.000\/kg/.test(r.rkTxt), 'el rendimiento por kilo no se ve en $/kg: ' + r.rkTxt.slice(0, 200));
      const r2 = await A.evaluate(async () => {
        // pegar a mano "$ 5.826" = 5826 (no 5,8) y el informe imprimible con $ en las etiquetas del gráfico
        inoferKpiActual = 'rendKilo'; inoferRenderKpi(); await new Promise(r => setTimeout(r, 200));
        inoferKpiImportarTexto('rendKilo', '2030-02\t$ 5.826'); await new Promise(r => setTimeout(r, 200));
        const v = (inoferKpiData('rendKilo').datos.find(x => x.mes === '2030-02') || {}).valor;
        const cv = document.createElement('canvas'); const w = document.createElement('div'); w.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px;height:400px'; w.appendChild(cv); document.body.appendChild(w);
        const textos = []; const ctx = cv.getContext('2d'); const ft = ctx.fillText; ctx.fillText = function (t) { textos.push(String(t)); return ft.apply(this, arguments); };
        const ch = inoferKpiDibujar(cv, 'facturacion', { sinAnimacion: true }); try { ch.destroy(); } catch (e) { } w.remove();
        inoferKpiData('rendKilo').datos = inoferKpiData('rendKilo').datos.filter(x => x.mes !== '2030-02');
        return { v, conPct: textos.filter(t => /%/.test(t)), conPesos: textos.filter(t => /\$/.test(t)).length };
      });
      ok(r2.v === 5826, 'pegar "$ 5.826" no dio 5826: ' + r2.v);
      ok(!r2.conPct.length && r2.conPesos > 2, 'el gráfico de facturación sin animación muestra %: ' + JSON.stringify(r2));
      await A.waitForTimeout(1500);
      // usuario que solo ve indicadores: sin plata y con los nombres ocultos; no puede guardar el rebabado por operario
      await A.evaluate(() => inoferCloudPost({ action: 'saveUser', token: inoferAuthToken(), user: { usuario: 'indic', nombre: 'Indicadores', clave: 'ind555', rol: 'usuario', permisos: { partes: 'none', ordenes: 'none', catalogo: 'none', gantt: 'none', ia: 'none', indicadores: 'edit' } } }));
      const K = await equipo(b); await ingresar(K, 'indic', 'ind555'); await K.waitForTimeout(1500);
      const k = await K.evaluate(async () => {
        const d = await (await fetch(cloudApiUrl + '?action=json&t=' + Date.now() + inoferTokenParam())).json();
        const g = await inoferCloudPost({ action: 'saveModule', token: inoferAuthToken(), moduleKey: 'rebabadoOp', moduleData: { meses: {} } });
        const g2 = await inoferCloudPost({ action: 'saveModule', token: inoferAuthToken(), moduleKey: 'kpisPrecio', moduleData: {} });
        switchTab('kpi'); await new Promise(r => setTimeout(r, 400));
        return { mods: Object.keys(d.modules), anon: d.modules.rebabadoOp && d.modules.rebabadoOp.anonimo, nom: d.modules.rebabadoOp && JSON.stringify(d.modules.rebabadoOp).includes('PEREZ'), g: g.error, g2: g2.error, tabs: document.getElementById('kpiSubtabs').innerText };
      });
      ok(!k.mods.includes('kpisPrecio') && !k.mods.includes('scrapCosto'), 'le llegan los indicadores de plata: ' + k.mods.join(','));
      ok(k.anon === true && k.nom === false, 'le llegan los nombres de los operarios');
      ok(k.g === 'permiso' && k.g2 === 'permiso', 'pudo guardar sin permiso: ' + k.g + ' / ' + k.g2);
      ok(!/Rendimiento por kilo|Facturación/.test(k.tabs) && /Scrap en detalle/.test(k.tabs), 've pestañas que no debe: ' + k.tabs);
      ok(!K._errs.length, 'errores: ' + K._errs.slice(0, 2).join(' | '));
      await K.context().close();
      const d = await nube(A);
      ok(d.modules.rebabadoOp && JSON.stringify(d.modules.rebabadoOp).includes('PEREZ') && d.modules.kpisPrecio && d.modules.kpisPrecio.rendKilo, 'el usuario sin permiso borró datos de la nube');
    });
    await prueba('Rechazo en control: descuenta buenas, pasa a scrap del turno y la orden no se reabre sola', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const nom = (GANTT_MACHINES_CONFIG.find(x => x.id === '200N') || {}).name || '200N';
        productionOrders.push({ id: 'ord-rc', ordNumber: '8001', part: 'RC-PIEZA', machine: nom, qtyTarget: 800, unitsPerHour: 100, status: 'Completada', autoCompletada: true, weightWithSprueKg: 0.5, material: 'ZAMAC',
          logs: [{ id: 'lg-rc1', date: '2026-02-02', turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 500, scrapPcs: 10, operator: 'Juan' }, { id: 'lg-rc2', date: '2026-02-02', turno: 'Tarde', startTime: '14:00', endTime: '22:00', okPcs: 300, scrapPcs: 0, operator: 'Pedro' }] });
        saveProductionOrders(); await w(1500);
        // por la ventana: 200 del turno de Juan, causa nueva
        inoferRechazo({ ordId: 'ord-rc' }); await w(200);
        document.getElementById('rcCant').value = '200'; document.getElementById('rcTurno').value = 'lg-rc1'; document.getElementById('rcFecha').value = '2026-02-04';
        document.querySelector('[data-rc="otraCausa"]').click(); await w(100);
        document.getElementById('rcCant').value = '200'; document.getElementById('rcTurno').value = 'lg-rc1'; document.getElementById('rcFecha').value = '2026-02-04';
        document.getElementById('rcCausaNueva').value = 'poro en la cara A';
        document.getElementById('rcForm').requestSubmit(); await w(300);
        const decision = !!document.querySelector('[data-rc-dec="dejar"]') && !!document.querySelector('[data-rc-dec="nueva"]');
        const o = productionOrders.find(x => x.id === 'ord-rc');
        const estadoAntes = o.status;
        const m = computeOrderMetrics(o);
        const reg = inoferRegistrosDeOrdenes().find(x => x.logId === 'lg-rc1' || String(x.id).includes('lg-rc1'));
        // demasiadas piezas: error
        const err = inoferRechazosApi.cargarRechazo('ord-rc', { cant: 5000, causa: 'Golpes' });
        document.querySelector('[data-rc-dec="nueva"]').click(); await w(300);
        const nueva = productionOrders.find(x => x.reponeDe && x.reponeDe.ordId === 'ord-rc');
        document.getElementById('rcModal') && document.getElementById('rcModal').remove();
        // Mi máquina muestra FALTAN grande en la nueva orden
        await w(1500);
        return { decision, estadoAntes, estadoDespues: o.status, real: inoferOkReal(o), mOk: m.totalOk, mScrap: m.totalScrap, mCarg: m.totalOkCargadas, regOk: reg && reg.okPcs, regScrap: reg && reg.scrapPcs, err: err.error, nueva: nueva && { q: nueva.qtyTarget, st: nueva.status }, causas: inoferRechazosApi.causas() };
      });
      ok(r.decision && r.estadoAntes === 'Completada', 'no preguntó qué hacer o reabrió sola: ' + JSON.stringify(r));
      ok(r.real === 600 && r.mOk === 600 && r.mScrap === 210 && r.mCarg === 800, 'mal la cuenta de buenas reales: ' + JSON.stringify(r));
      ok(r.regOk === 300 && r.regScrap === 210, 'el turno de origen no pasó las piezas a scrap: ' + JSON.stringify([r.regOk, r.regScrap]));
      ok(/no se pueden rechazar/.test(r.err || ''), 'dejó rechazar más de lo que hay');
      ok(r.estadoDespues === 'Completada' && r.nueva && r.nueva.q === 200 && r.nueva.st === 'En Proceso', 'la orden nueva por lo que falta no quedó bien: ' + JSON.stringify(r));
      ok(r.causas.includes('Poro en la cara A'), 'no guardó la causa nueva');
      await A.waitForTimeout(2000);
      const inf = await A.evaluate(async () => (await inoferCloudPost({ action: 'informeSemanal', token: inoferAuthToken(), semana: '2026-02-02' })));
      ok(/Rechazos en control de calidad: 200/.test(inf.html || '') && /Poro en la cara A/.test(inf.html || ''), 'el informe no muestra el rechazo');
      const d = await nube(A);
      const on = d.modules.orders.find(o => o.id === 'ord-rc');
      ok(on && (on.rechazos || []).length === 1 && d.modules.calidad && d.modules.calidad.causas.includes('Poro en la cara A'), 'el rechazo o la causa no llegaron a la nube');
    });
    await prueba('Estado de la OP a mano: el admin la termina antes con motivo, saca el resto del Gantt y la puede reabrir', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const pad = n => String(n).padStart(2, '0'), iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        const hoy = new Date(); const dom = new Date(hoy); dom.setDate(hoy.getDate() - hoy.getDay());
        const nom = (GANTT_MACHINES_CONFIG.find(x => x.id === '180') || {}).name || '180';
        ganttWeeksData['SEM-EO-PRUEBA'] = { name: 'Prueba estado OP', startDate: iso(dom), machines: { '180': { items: [{ part: 'EO-PIEZA', desc: 'Prueba', dailyQty: [100, 100, 100, 100, 100, 100, 100], totalQty: 700, stdRate: 100 }], aux: {} } } };
        productionOrders.push({ id: 'ord-eo', ordNumber: '8101', part: 'EO-PIEZA', machine: nom, qtyTarget: 1000, unitsPerHour: 100, status: 'En Proceso', weightWithSprueKg: 0.2, material: 'ZAMAC', gantt: { key: 'eo-pieza|180', desde: iso(dom) },
          logs: [{ id: 'lg-eo1', date: iso(hoy), turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 640, scrapPcs: 5, operator: 'Juan' }] });
        saveProductionOrders(); await w(300);
        selectedOrderId = 'ord-eo'; switchTab('orders'); try { switchOrderSubTab('list'); } catch (e) { } renderProductionOrdersView(); await w(3500);
        const boton = !!document.querySelector('.inofer-ord-estado[data-id="ord-eo"]');
        inoferEstadoOrden('ord-eo'); await w(150);
        const ventana = !!document.getElementById('inoferEstadoOP');
        document.querySelector('#inoferEstadoOP [data-eo="Completada"]').click(); await w(80);
        document.querySelector('#inoferEstadoOP [data-mot="Cambio de prioridades"]').click(); await w(80);
        const desde = document.getElementById('eoDesde').value;   // ya hay turno hoy → sugiere mañana
        document.getElementById('eoOk').click(); await w(300);
        const o = productionOrders.find(x => x.id === 'ord-eo');
        const it = ganttWeeksData['SEM-EO-PRUEBA'].machines['180'].items.find(x => x.part === 'EO-PIEZA');
        const quedaHoy = it ? it.dailyQty[hoy.getDay()] : 0, quedaDespues = it ? it.dailyQty.slice(hoy.getDay() + 1).reduce((a, b) => a + b, 0) : 0;
        const prop = inoferPropuestasGantt().filter(p => p.k === 'eo-pieza|180');
        const cierre = JSON.parse(JSON.stringify(o.cierreManual || null));
        const st1 = o.status;
        const insignia = document.getElementById('orderStatusBadge').textContent;
        // reabrir
        inoferCambiarEstadoOrden('ord-eo', 'En Proceso', { motivo: 'Se retoma' }); await w(200);
        const r2 = { st: o.status, cierre: !!o.cierreManual, hist: (o.cierresHist || []).length, cambios: (o.estadoHist || []).length };
        delete ganttWeeksData['SEM-EO-PRUEBA']; productionOrders = productionOrders.filter(x => x.id !== 'ord-eo'); saveProductionOrders(); saveGanttWeeks();
        return { boton, ventana, desde, manana: iso(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + 1)), st1, cierre, quedaHoy, quedaDespues, prop: prop.map(p => p.tipo), insignia, r2 };
      });
      ok(r.boton && r.ventana, 'no aparece el botón 🔄 Estado o la ventana: ' + JSON.stringify(r));
      ok(r.desde === r.manana, 'con turno cargado hoy debería sugerir sacar desde mañana: ' + r.desde);
      ok(r.st1 === 'Completada' && r.cierre && r.cierre.hechas === 640 && r.cierre.falta === 360 && r.cierre.motivo === 'Cambio de prioridades', 'no quedó terminada antes con motivo: ' + JSON.stringify(r.cierre));
      ok(r.quedaHoy === 100 && (r.quedaDespues === 0 || new Date().getDay() === 6), 'no sacó bien lo que quedaba en el Gantt: ' + JSON.stringify([r.quedaHoy, r.quedaDespues]));
      ok(!r.prop.includes('nueva'), 'propone una orden nueva por lo que quedó programado: ' + r.prop.join(','));
      ok(/terminada antes/.test(r.insignia), 'el detalle no dice "terminada antes": ' + r.insignia);
      ok(r.r2.st === 'En Proceso' && !r.r2.cierre && r.r2.hist === 1 && r.r2.cambios === 2, 'no se pudo reabrir bien: ' + JSON.stringify(r.r2));
      ok(!A._errs.length, 'errores: ' + A._errs.slice(0, 2).join(' | '));
    });
    await prueba('Nueva orden: pide la pieza (ya no crea siempre la 07615) y numera con el mayor + 1', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        productionOrders.push({ id: 'ord-ej7615', ordNumber: '00009990', date: '2026-10-01', machine: 'Italpresse 180 Tn', mold: '7615', part: '07615/1', cavities: 1, unitsPerHour: 180, material: 'ZAMAC', weightWithSprueKg: 0.065, weightOkGrs: 0, qtyTarget: 1000, status: 'En Proceso', logs: [] });
        saveProductionOrders(); await w(200);
        const antes = productionOrders.length;
        switchTab('orders'); try { switchOrderSubTab('list'); } catch (e) { } await w(300);
        document.getElementById('inoferOrdNuevaBtn').click(); await w(200);
        const ventana = !!document.getElementById('inoferNuevaOP'), creoSola = productionOrders.length !== antes;
        const num = document.getElementById('noNum').value;
        const aviso = !!document.getElementById('noBorrarEj');
        document.getElementById('noBorrarEj').click(); await w(200);
        const quedaEj = productionOrders.some(o => o.id === 'ord-ej7615');
        const p = document.getElementById('noPieza'); p.value = '90107'; p.dispatchEvent(new Event('input', { bubbles: true })); await w(100);
        const maq = document.getElementById('noMaq').value;
        document.getElementById('noQty').value = '500';
        document.getElementById('noForm').requestSubmit(); await w(400);
        const o = productionOrders[0];
        // número repetido: no deja
        document.getElementById('newOrderBtn').click(); await w(200);
        const p2 = document.getElementById('noPieza'); p2.value = '90107'; p2.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('noQty').value = '10'; document.getElementById('noNum').value = o.ordNumber;
        const n0 = productionOrders.length; document.getElementById('noForm').requestSubmit(); await w(200);
        const repetida = productionOrders.length !== n0;
        document.getElementById('inoferNuevaOP') && document.getElementById('inoferNuevaOP').remove();
        const res = { ventana, creoSola, num, aviso, quedaEj, maq, o: { part: o.part, mold: o.mold, machine: o.machine, qty: o.qtyTarget, num: o.ordNumber, uph: o.unitsPerHour }, repetida, sel: selectedOrderId === o.id };
        productionOrders = productionOrders.filter(x => x.id !== o.id); saveProductionOrders();
        return res;
      });
      ok(r.ventana && !r.creoSola, 'el botón sigue creando una orden sola: ' + JSON.stringify(r));
      ok(r.num === '00009991', 'el número sugerido no es el mayor + 1: ' + r.num);
      ok(r.aviso && !r.quedaEj, 'no ofreció o no borró la orden de ejemplo 07615');
      ok(r.maq === '200V', 'no eligió la máquina de la pieza: ' + r.maq);
      ok(r.o.part === '90107' && r.o.mold === '90107' && /200 Tn \(V\)/.test(r.o.machine) && r.o.qty === 500 && r.o.uph === 73 && r.o.num === '00009991' && r.sel, 'la orden nueva no tomó los datos: ' + JSON.stringify(r.o));
      ok(!r.repetida, 'dejó crear una orden con un número repetido');
      ok(!A._errs.length, 'errores: ' + A._errs.slice(0, 2).join(' | '));
    });
    await prueba('Usuarios: se aceptan tildes, ñ y espacios ("José Núñez" → jose.nunez) y se entra igual', async () => {
      const r = await A.evaluate(async () => {
        const out = { norm: inoferNormUsuario('  José Núñez '), mal: inoferUsuarioMal('ju@n'), corto: inoferUsuarioMal('jo') };
        const g = await inoferCloudPost({ token: inoferAuthToken(), action: 'saveUser', user: { usuario: 'José Núñez', nombre: 'José Núñez', clave: 'nunez77', rol: 'usuario', activo: true, permisos: {} } });
        out.guardo = g && g.status;
        const l = await inoferCloudPost({ action: 'login', usuario: 'JOSÉ NÚÑEZ', clave: 'nunez77' });
        out.login = l && l.status; out.quien = l && l.auth && l.auth.usuario;
        await inoferCloudPost({ token: inoferAuthToken(), action: 'deleteUser', usuario: 'jose.nunez' });
        return out;
      });
      ok(r.norm === 'jose.nunez' && /"@"/.test(r.mal) && /tiene 2/.test(r.corto), 'normalización: ' + JSON.stringify(r));
      ok(r.guardo === 'ok' && r.login === 'ok' && r.quien === 'jose.nunez', 'crear y entrar con tildes: ' + JSON.stringify(r));
    });
    await prueba('Seguridad: claves de 6, clave fácil rechazada y bloqueo tras 5 intentos', async () => {
      const r = await A.evaluate(async () => {
        const P = b => inoferCloudPost(Object.assign({ token: inoferAuthToken() }, b));
        const corta = await P({ action: 'saveUser', user: { usuario: 'seg', nombre: 'Seg', clave: 'ab12', rol: 'usuario', permisos: {} } });
        const facil = await P({ action: 'saveUser', user: { usuario: 'seg', nombre: 'Seg', clave: '123456', rol: 'usuario', permisos: {} } });
        const bien = await P({ action: 'saveUser', user: { usuario: 'seg', nombre: 'Seg', clave: 'planta77', rol: 'usuario', permisos: {} } });
        const login = c => inoferCloudPost({ action: 'login', usuario: 'seg', clave: c });
        const ok1 = await login('planta77');
        for (let i = 0; i < 5; i++) await login('mala' + i);
        const bloq = await login('planta77');
        await P({ action: 'saveUser', user: { usuario: 'seg', nombre: 'Seg', clave: 'planta88', rol: 'usuario', permisos: {} } });
        const ok2 = await login('planta88');
        return { corta: corta.error, facil: facil.error, bien: bien.status, ok1: ok1.status, bloq: bloq.error, bloqFlag: bloq.bloqueado, ok2: ok2.status };
      });
      ok(/6 caracteres/.test(r.corta || '') && /fácil/.test(r.facil || '') && r.bien === 'ok', 'reglas de clave: ' + JSON.stringify(r));
      ok(r.ok1 === 'ok', 'no entró con la clave buena');
      ok(r.bloqFlag === true && /Demasiados intentos/.test(r.bloq || ''), 'no bloqueó tras 5 intentos: ' + JSON.stringify(r));
      ok(r.ok2 === 'ok', 'cambiar la clave no desbloqueó');
    });
    await prueba('Importar el Gantt de Excel y que el automático lo respete', async () => {
      const r = await A.evaluate(async () => {
        const H = ['Máquina', 'INYECCIÓN', 'Unid.\nTOTALES', 'Material', 'STD\n[Unid./h]', 'Hs', 'Unid.', 'Hs', 'Unid.', 'Hs', 'Unid.', 'Hs', 'Unid.', 'Hs', 'Unid.', 'Hs', 'Unid.', 'Hs', 'Unid.'];
        const fila = (a, b, c, d, e, dias) => { const f = [a, b, c, d, e]; for (let i = 0; i < 7; i++) { const x = dias ? dias[i] : null; f.push(x && x.h != null ? x.h : null, x && x.u != null ? x.u : null); } return f; };
        const filas = [['PLANTA INOFER, SEM 45'], ['Versión:', new Date(2026, 9, 30), null, null, 6, 'Domingo', null, null, new Date(2026, 10, 2), null, new Date(2026, 10, 3)], H,
          ['200V', 'UTILIZACIÓN', 0.2], ['zamac', 'HS TOTALES', 51], ['CMO', 'CAMBIO DE MOLDE', 3, null, 0.2, null, null, 5, 1, 5, 1],
          fila('PZA-XLS-1', 'PIEZA DE PRUEBA', 450, 'alsi', 56, [null, { h: 8, u: 450 }]),
          ['200N', 'UTILIZACIÓN', 0], fila('PZA-XLS-2', 'SIN DIAS', 900, 'alsi', 75)];
        const sem = inoferLeerGanttExcel.leerHoja(filas);
        const res = inoferAplicarGanttExcel(sem, { reemplazar: true, fijo: true });
        const w = ganttWeeksData['SEM-45'];
        const v = w.machines['200V'].items.find(i => i.part === 'PZA-XLS-1'), n = w.machines['200N'].items.find(i => i.part === 'PZA-XLS-2');
        let sigue = false;
        try { scheduleOneMonthIntoGanttWeeks(0, 44, '2026-10-26', 'Prueba'); sigue = (ganttWeeksData['SEM-45'].machines['200V'].items || []).some(i => i.part === 'PZA-XLS-1' && i.fijo && i.dailyQty[1] === 450); } catch (e) { sigue = 'error ' + e.message; }
        return { lunes: sem[0] && sem[0].lunes, v: v && v.dailyQty.join('/'), cmo: w.machines['200V'].aux.CMO.join('/'), n: n && n.dailyQty.reduce((a, b) => a + b, 0), fijo: !!(v && v.fijo), sigue, piezas: res.piezas };
      });
      ok(r.lunes === '2026-11-02' && r.v === '0/450/0/0/0/0/0' && r.cmo === '0/5/5/0/0/0/0', 'no leyó bien el Excel: ' + JSON.stringify(r));
      ok(r.n === 900 && r.fijo, 'no repartió la pieza sin días o no quedó fija: ' + JSON.stringify(r));
      ok(r.sigue === true, 'el Gantt automático movió o borró lo importado: ' + JSON.stringify(r));
    });
    await prueba('Gantt opción C: barra, tarjetas, menú y asistente flotante', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        switchTab('gantt'); await w(800);
        const bar = document.getElementById('gtBar'), vg = document.getElementById('viewGantt');
        const selEnBarra = !!bar && bar.contains(document.getElementById('ganttWeekSelect'));
        const tiles = (document.getElementById('gtTiles') || {}).innerText || '';
        const chatEnVentana = document.getElementById('gtDrawer').contains(document.getElementById('inoferGanttChat'));
        const fab = !document.getElementById('gtFab').classList.contains('gt-cerrado');
        document.getElementById('gtFab').click(); await w(100);
        const abierto = !document.getElementById('gtDrawer').classList.contains('gt-cerrado');
        document.getElementById('gtFab').click();
        document.getElementById('gtMas').click(); await w(100);
        const items = [...document.querySelectorAll('#gtMenu button')].map(b => b.textContent);
        const sec = document.querySelector('#gtMenu [data-gt-sec="autoGanttMonthPanel"]'); if (sec) sec.click(); await w(100);
        const analizador = !document.getElementById('autoGanttMonthPanel').classList.contains('gt-cerrado') && document.getElementById('gtExtras').contains(document.getElementById('autoGanttMonthPanel'));
        window.inoferGanttVista.abrirSeccion('autoGanttMonthPanel');
        // (07/12/2026) ▶ va a la semana siguiente POR FECHA (antes: la opción de al lado en la lista, que podía estar desordenada)
        const sel = document.getElementById('ganttWeekSelect'), orden = inoferSemanasPorFecha(), i0 = orden.indexOf(activeGanttWeekCode);
        document.getElementById('gtNext').click(); await w(200);
        const avanzo = activeGanttWeekCode === orden[Math.min(i0 + 1, orden.length - 1)] && sel.value === activeGanttWeekCode;
        switchTab('dashboard'); await w(200);
        const fabFuera = document.getElementById('gtFab').classList.contains('gt-cerrado');
        return { selEnBarra, tiles, chatEnVentana, fab, abierto, items: items.join('|'), analizador, avanzo, fabFuera, grilla: !!document.getElementById('ganttWeeklyContainer') && vg.contains(document.getElementById('ganttWeeklyContainer')) };
      });
      ok(r.selEnBarra && /programadas/.test(r.tiles) && /utilización/.test(r.tiles), 'no armó la barra o las tarjetas: ' + JSON.stringify(r));
      ok(r.chatEnVentana && r.fab && r.abierto && r.fabFuera, 'el asistente flotante no anda: ' + JSON.stringify(r));
      ok(/Nueva semana/.test(r.items) && /Analizador/.test(r.items) && r.analizador && r.avanzo && r.grilla, 'menú/secciones/flechas: ' + JSON.stringify(r));
    });
    await prueba('Rotura de molde: la orden sale del Gantt y vuelve sola al reprogramarla', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const hoy = new Date(); const dow = hoy.getDay();
        const nom = m => GANTT_MACHINES_CONFIG.find(c => c.id === m).name;
        ganttWeeksData['SEM-ROT'] = { code: 'SEM-ROT', name: 'Semana rotura', startDate: iso(hoy), machines: { '200V': { aux: {}, items: [{ id: 'gi-rot', part: 'PZA-ROT', desc: 'PIEZA ROTURA', totalQty: 700, mat: 'alsi', stdRate: 100, dailyQty: [100, 100, 100, 100, 100, 100, 100] }] }, '200N': { aux: {}, items: [] } } };
        productionOrders.push({ id: 'ord-rot', ordNumber: '9901', part: 'PZA-ROT', machine: nom('200V'), status: 'En Proceso', qtyTarget: 700, logs: [], gantt: { key: 'pza-rot|200V', desde: iso(hoy) } });
        saveProductionOrders(); saveGanttWeeks(); await w(2500);
        inoferAvisarRotura('200V'); await w(300);
        const m = document.querySelector('#inoferPlantaModal') || document.body;
        const mot = [...document.querySelectorAll('.ar-mot')].find(b => /^10-/.test(b.dataset.c)); mot.click(); await w(100);
        const ordBoxVisible = !document.getElementById('arOrdBox').classList.contains('hidden');
        document.getElementById('arOrd').value = 'ord-rot';
        document.getElementById('arEnviar').click(); await w(3000);
        const o = productionOrders.find(x => x.id === 'ord-rot');
        const it = (ganttWeeksData['SEM-ROT'].machines['200V'].items || []).find(i => i.part === 'PZA-ROT');
        const quedan = it ? it.dailyQty.slice() : [];
        const mt = inoferModLocal('mantenimiento') || {}; const rot = (mt.roturas || []).find(x => x.ordId === 'ord-rot') || {};
        const maqActiva = !((inoferModLocal('setup') || {}).maquinas || {})['200V'] || ((inoferModLocal('setup') || {}).maquinas['200V'].activa !== false);
        const enCarga = inoferCargaRapida.abierta(o);
        const det = { ordBoxVisible, status: o.status, quedan, tipo: rot.tipo, paro: rot.paro, maqActiva, enCarga };
        // la pieza vuelve a aparecer en el Gantt (en otra máquina)
        ganttWeeksData['SEM-ROT'].machines['200N'].items.push({ id: 'gi-rot2', part: 'PZA-ROT', desc: 'PIEZA ROTURA', totalQty: 300, mat: 'alsi', stdRate: 100, dailyQty: [0, 0, 0, 0, 0, 0, 0].map((x, i) => i >= dow ? 50 : 0) });
        saveGanttWeeks(); await w(300);
        return Object.assign(det, { despues: o.status, maq: inoferCargaRapida.maqDeOrden(o), hist: (o.roturasHist || []).length });
      });
      const hoyIdx = new Date().getDay();
      ok(r.ordBoxVisible && r.tipo === 'molde' && r.paro === false && r.maqActiva, 'la rotura de molde no quedó bien: ' + JSON.stringify(r));
      ok(r.status === 'Detenida por rotura' && r.enCarga === false, 'la orden no quedó detenida: ' + JSON.stringify(r));
      ok(r.quedan.length === 0 || r.quedan.every((q, i) => i < hoyIdx ? q === 100 : q === 0), 'no sacó bien la pieza del Gantt desde hoy: ' + JSON.stringify(r));
      ok(r.despues === 'En Proceso' && r.maq === '200N' && r.hist === 1, 'no volvió sola al reprogramarla: ' + JSON.stringify(r));
    });
    await prueba('Cronómetro de paradas y cierre de turno de todas las máquinas', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const hoy = new Date(), nom = m => GANTT_MACHINES_CONFIG.find(c => c.id === m).name;
        const T = inoferCargaRapida.turnos(), am = t => { const p = t.split(':'); return +p[0] * 60 + +p[1]; }, ah = hoy.getHours() * 60 + hoy.getMinutes();
        const t = T[0], fecha = iso(new Date(Date.now() - 3 * 86400000));
        const it = (id, part, q) => ({ id, part, desc: part, totalQty: q * 7, mat: 'alsi', stdRate: 100, dailyQty: [q, q, q, q, q, q, q] });
        ganttWeeksData['SEM-CT'] = { code: 'SEM-CT', name: 'Semana cierre', startDate: fecha, machines: { '200V': { aux: {}, items: [it('c1', 'PZA-CT1', 900)] }, '200N': { aux: {}, items: [it('c2', 'PZA-CT2', 600)] }, '180': { aux: {}, items: [] }, 'H50': { aux: {}, items: [] }, 'Z30': { aux: {}, items: [] } } };
        productionOrders.push({ id: 'ct-1', ordNumber: '9801', part: 'PZA-CT1', machine: nom('200V'), status: 'En Proceso', qtyTarget: 50000, logs: [] });
        productionOrders.push({ id: 'ct-2', ordNumber: '9802', part: 'PZA-CT2', machine: nom('200N'), status: 'En Proceso', qtyTarget: 50000, logs: [] });
        saveProductionOrders(); saveGanttWeeks(); await w(2500);
        // cronómetro en la tablet de la 200N
        const crono = document.createElement('div'); crono.innerHTML = inoferCronoBloque('200N'); document.body.appendChild(crono);
        crono.querySelector('.cro-ini').click(); await w(200);
        document.querySelector('#croElegir .cro-cod').click(); await w(200);
        const act = inoferCronoActiva('200N'); const empezo = !!act;
        const fin = document.createElement('div'); fin.innerHTML = inoferCronoBloque('200N'); document.body.appendChild(fin);
        fin.querySelector('.cro-fin').click(); await w(200); crono.remove(); fin.remove();
        const terminado = !inoferCronoActiva('200N');
        const b0 = new Date(fecha + 'T' + t.ini + ':00').getTime(); act.desde = new Date(b0 + 60 * 60000).toISOString(); act.hasta = new Date(b0 + 90 * 60000).toISOString();
        // la OP puesta en cada máquina (modo tablet) manda sobre lo que sugiere el Gantt
        [['200V', 'ct-1'], ['200N', 'ct-2']].forEach(([m, id]) => { const o = inoferPonerOp(m, id); if (o && o.montada) o.montada.desde = fecha + 'T00:00:00.000Z'; });
        inoferCierreTurno({ fecha, turno: t.id }); await w(400);
        const filas = [...document.querySelectorAll('#ctModal .ct-row')].map(x => x.dataset.m);
        const ok200V = document.querySelector('#ctModal .ct-row[data-m="200V"] .ct-ok').value;
        const cronoChip = !!document.querySelector('#ctModal .ct-row[data-m="200N"] .ct-pc.crono');
        const z = document.querySelector('#ctModal .ct-row[data-m="Z30"]').className;
        // las demás máquinas (de otras pruebas) se completan para poder guardar todo junto
        document.querySelectorAll('#ctModal .ct-row').forEach(row => {
          if (['200V', '200N'].includes(row.dataset.m)) { const op = row.querySelector('.ct-oper'); if (op && !op.value) { op.value = 'Prueba'; op.dispatchEvent(new Event('input', { bubbles: true })); } return; }
          const ord = row.querySelector('.ct-ord'); if (ord && !ord.value && ord.options[0] && ord.options[0].value) { ord.value = ord.options[0].value; ord.dispatchEvent(new Event('change', { bubbles: true })); }
        });
        for (const m of ['180', 'H50', 'Z30']) { const no = document.querySelector(`#ctModal .ct-row[data-m="${m}"] .ct-no`); if (no) no.click(); }
        for (const m of ['180', 'H50', 'Z30']) { const sel = document.querySelector(`#ctModal .ct-row[data-m="${m}"] .ct-motivo-no`); if (sel) { sel.value = sel.options[1].value; sel.dispatchEvent(new Event('change', { bubbles: true })); } }
        document.querySelector('#ctModal .ct-guardar').click(); await w(800);
        const o1 = productionOrders.find(o => o.id === 'ct-1'), o2 = productionOrders.find(o => o.id === 'ct-2');
        const l2 = (o2.logs || [])[0] || {};
        const listo = document.querySelectorAll('#ctModal .ct-row.listo').length; const toastTxt = document.getElementById('toastNotification').textContent;
        const usada = ((inoferModLocal('mantenimiento') || {}).cronoParadas || []).some(x => x.maq === '200N' && x.usada);
        document.getElementById('ctModal').remove();
        ['ct-1', 'ct-2'].forEach(id => { const o = productionOrders.find(x => x.id === id); if (o) delete o.montada; });
        return { empezo, terminado, filas: filas.join(','), ok200V, cronoChip, z, l1: (o1.logs || []).length, ok1: ((o1.logs || [])[0] || {}).okPcs, par2: (l2.paradas || []).map(p => p.min).join(','), origen: l2.origen, listo, usada, toastTxt };
      });
      ok(r.empezo && r.terminado, 'el cronómetro no anduvo: ' + JSON.stringify(r));
      ok(r.filas.startsWith('200V,200N') && Number(r.ok200V) > 0 && r.cronoChip, 'el cierre no se precargó bien: ' + JSON.stringify(r));
      ok(r.l1 === 1 && r.ok1 === Number(r.ok200V) && Number(r.par2) === 30 && r.origen === 'cierre' && r.listo >= 2 && r.usada, 'no guardó el cierre: ' + JSON.stringify(r));
    });
    await prueba('Presentación para pendrive: imágenes JPG en un ZIP', async () => {
      const r = await A.evaluate(async () => await inoferPresPendrive({ soloProbar: true }));
      ok(r && r.primeros.join(',') === '80,75,3,4', 'no armó el ZIP: ' + JSON.stringify(r));
      const jpgs = r.archivos.filter(a => /\.jpg$/.test(a));
      ok(jpgs.length >= 3 && r.tamanos.slice(0, jpgs.length).every(t => t > 15000) && !r.fallas.length && r.archivos.some(a => /LEEME/.test(a)), 'imágenes vacías o faltantes: ' + JSON.stringify(r));
    });
    await prueba('Presentación: todos los gráficos se pueden elegir y se dibujan', async () => {
      const r = await A.evaluate(() => {
        const P = inoferPresInterna, tipos = Object.keys(P.tipos), out = {};
        tipos.forEach(t => { const c = document.createElement('div'); c.style.cssText = 'width:1600px;height:900px;display:flex;flex-direction:column'; document.body.appendChild(c); try { P.render({ tipo: t, opciones: { periodo: '30d', maquina: 'ALL', kpi: 'recuento', texto: 'Hola' } }, c); out[t] = c.innerText.trim().length > 0 || !!c.querySelector('canvas'); } catch (e) { out[t] = 'ERROR ' + e.message; } c.remove(); });
        inoferPresentacionConfig(); const opts = [...document.querySelectorAll('#presNuevoTipo option')].map(o => o.value); const m = document.getElementById('presCfg'); if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
        return { out, opts };
      });
      const malos = Object.keys(r.out).filter(k => r.out[k] !== true);
      ok(!malos.length, 'diapositivas que fallan: ' + malos.map(k => k + '=' + r.out[k]).join(', '));
      ok(['kpi:recuento', 'kpi:rebabado', 'kpi:scrap', 'kpi:inyeccion', 'estado', 'produccion', 'codigos', 'kpis4', 'stock'].every(x => r.opts.includes(x)), 'faltan opciones para agregar: ' + r.opts.join(','));
    });
    await prueba('Lista para tiendas: manifest, capturas, privacidad y botón Instalar', async () => {
      const path = require('path'), fs = require('fs');
      const m = JSON.parse(fs.readFileSync(path.join(FUENTE, 'res', 'web', 'manifest.webmanifest'), 'utf8'));
      ok(m.name && m.short_name === 'INOFER' && m.id && m.start_url && m.display === 'standalone' && m.icons.some(i => i.sizes === '512x512' && i.purpose === 'maskable'), 'manifest incompleto');
      ok(m.shortcuts.length >= 3 && m.screenshots.filter(x => x.form_factor === 'wide').length >= 3, 'faltan accesos o capturas');
      m.screenshots.forEach(x => ok(fs.existsSync(path.join(FUENTE, x.src)), 'falta la captura ' + x.src));
      ok(fs.existsSync(path.join(FUENTE, 'tienda', 'privacidad.html')), 'falta la política de privacidad');
      const r = await A.evaluate(() => ({ btn: !!document.getElementById('inoferInstalarApp'), fn: typeof inoferInstalarApp }));
      ok(r.btn && r.fn === 'function', 'no aparece el botón Instalar: ' + JSON.stringify(r));
    });
    await prueba('Velocidad con un año de datos y archivo automático de órdenes viejas', async () => {
      const r = await A.evaluate(async () => {
        const guard = productionOrders.slice();
        const espera = () => new Promise(res => requestAnimationFrame(() => setTimeout(res, 0)));
        for (let i = 0; i < 400; i++) { const logs = []; for (let j = 0; j < 25; j++) logs.push({ id: 'vl' + i + '_' + j, date: '2026-0' + (1 + j % 9) + '-1' + (j % 9), turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 300, scrapPcs: 5, operator: 'Op' }); productionOrders.push({ id: 'vo' + i, ordNumber: String(70000 + i), part: 'VPZA-' + (i % 120), machine: 'H-50', qtyTarget: 5000, status: i < 350 ? 'Completada' : 'En Proceso', logs }); }
        const t = {};
        for (const tab of ['records', 'orders', 'dashboard', 'stock']) { const a = performance.now(); switchTab(tab); try { if (tab === 'records') renderRecordsTable(getFilteredRecords()); } catch (e) { } await espera(); t[tab] = Math.round(performance.now() - a); }
        switchTab('records'); renderRecordsTable(getFilteredRecords()); await espera();
        const filas = document.querySelectorAll('#recordsTableBody tr').length, mas = !!document.getElementById('recVerMas');
        document.getElementById('recVerMas')?.click(); await espera();
        const filas2 = document.querySelectorAll('#recordsTableBody tr').length;
        productionOrders.length = 0; guard.forEach(o => productionOrders.push(o));
        // orden vieja completada → el archivo automático la saca de la lista pero sigue contando
        productionOrders.push({ id: 'ord-vieja', ordNumber: '88888', part: 'VIEJA-1', machine: 'H-50', qtyTarget: 10, status: 'Completada', logs: [{ id: 'lg-vieja', date: '2025-01-10', turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 10 }] });
        saveProductionOrders(); await new Promise(res => setTimeout(res, 4000));
        const cfg = await inoferCloudPost({ action: 'archivoAutoConfig', token: inoferAuthToken(), activo: true, meses: 3 });
        const a1 = await inoferCloudPost({ action: 'archivoAutoRevisar', token: inoferAuthToken() });
        const a2 = await inoferCloudPost({ action: 'archivoAutoRevisar', token: inoferAuthToken() });
        const n = await (await fetch(cloudApiUrl + '?action=json&t=' + Date.now() + inoferTokenParam())).json();
        const enLista = ((n.modules || {}).orders || []).some(o => o.id === 'ord-vieja');
        const reg = await inoferCloudPost({ action: 'archivoRegistros', token: inoferAuthToken() });
        await inoferCloudPost({ action: 'archivoRestaurar', token: inoferAuthToken(), id: 'ord-vieja' });
        try { lastLocalChangeAt = 0; pendingCloudOps = 0; fetchCloudRecords(true); } catch (e) { } await new Promise(res => setTimeout(res, 2500));
        productionOrders = productionOrders.filter(o => o.id !== 'ord-vieja'); saveProductionOrders(); await new Promise(res => setTimeout(res, 2500));
        inoferAlmacenamiento(); await new Promise(res => setTimeout(res, 2500));
        const auto = !!document.getElementById('almAuto') && document.getElementById('almAuto').checked;
        document.querySelectorAll('.fixed.inset-0').forEach(x => { if (x.querySelector('#almCuerpo')) x.remove(); });
        return { auto, e1: a1.error, t, filas, mas, filas2, cfg: cfg.status, a1: a1.archivadas, a2: a2.archivadas, enLista, sigue: (reg.records || []).some(x => x.ordId === 'ord-vieja') };
      });
      Object.entries(r.t).forEach(([k, v]) => ok(v < 3000, `la pestaña ${k} tardó ${v} ms`));
      ok(r.filas <= 152 && r.mas && r.filas2 > r.filas, 'historial por tandas: ' + JSON.stringify([r.filas, r.mas, r.filas2]));
      ok(r.cfg === 'ok' && r.a1 >= 1 && r.a2 === 0, 'archivo automático: ' + JSON.stringify(r));
      ok(r.auto, 'falta la casilla de archivo automático en Almacenamiento');
      ok(!r.enLista && r.sigue, 'la orden archivada debe salir de la lista y seguir contando: ' + JSON.stringify(r));
    });
    await prueba('Avisos al celular: suscribir, firmar (VAPID), mandar, filtrar y pedir pendientes', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const estado = async () => JSON.parse(await pedir('/__state')).push || [];
      const sub = (ep, prefs) => A.evaluate(([ep, prefs]) => inoferCloudPost({ action: 'pushSuscribir', token: inoferAuthToken(), sub: { endpoint: ep, keys: { p256dh: 'x', auth: 'y' } }, prefs, equipo: 'Prueba' }), [ep, prefs]);
      const prefs = { tipos: { stock: true, rotura: true, parada: true, msg: true }, maqs: { '200V': true, 'H50': false }, silencio: false };
      const info = await A.evaluate(() => inoferCloudPost({ action: 'pushInfo', token: inoferAuthToken() }));
      ok(info.status === 'ok' && /^[A-Za-z0-9_-]{87}$/.test(info.clave || ''), 'clave pública: ' + JSON.stringify(info).slice(0, 200));
      const s1 = await sub('https://push.prueba/equipo1', prefs);
      const s2 = await sub('https://push.prueba/vencida', prefs);
      ok(s1.pid && s2.pid && s1.pid !== s2.pid, 'suscripción: ' + JSON.stringify([s1, s2]));
      const antes = (await estado()).length;
      const pr = await A.evaluate(pid => inoferCloudPost({ action: 'pushProbar', token: inoferAuthToken(), pid }), s1.pid);
      ok(pr.enviados === 1, 'probar: ' + JSON.stringify(pr));
      const env = (await estado()).slice(antes);
      ok(env.length === 1 && env[0].url === 'https://push.prueba/equipo1', 'envío de prueba: ' + JSON.stringify(env).slice(0, 200));
      // la firma VAPID (ES256) tiene que verificar con la clave pública
      const crypto = require('crypto');
      const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(env[0].headers.Authorization || '');
      ok(m && m[4] === info.clave, 'encabezado VAPID: ' + (env[0].headers.Authorization || '').slice(0, 60));
      const pub = Buffer.from(m[4], 'base64url');
      const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
      ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')), 'la firma VAPID no verifica');
      ok(JSON.parse(Buffer.from(m[2], 'base64url')).aud === 'https://push.prueba', 'aud del JWT');
      const pend = await A.evaluate(async pid => { const g = async () => (await (await fetch(cloudApiUrl + '?action=pushPendientes&pid=' + pid)).json()).mensajes; return [await g(), await g()]; }, s1.pid);
      ok(pend[0].length === 1 && pend[0][0].titulo === 'Prueba de INOFER' && pend[1].length === 0, 'pendientes: ' + JSON.stringify(pend));
      // evento de stock: llega; la suscripción vencida (410) se borra
      const n0 = (await estado()).length;
      const ev = await A.evaluate(() => inoferCloudPost({ action: 'pushEvento', token: inoferAuthToken(), tipo: 'stock', clave: 'ALSI|rojo|x', titulo: 'Stock bajo · ALSI', cuerpo: 'Quedan 100 kg', ir: 'stock' }));
      const ev2 = await A.evaluate(() => inoferCloudPost({ action: 'pushEvento', token: inoferAuthToken(), tipo: 'stock', clave: 'ALSI|rojo|x', titulo: 'Stock bajo · ALSI', cuerpo: 'Quedan 100 kg' }));
      ok(ev.enviados === 1 && ev2.ya === true, 'evento stock (una sola vez): ' + JSON.stringify([ev, ev2]));
      ok((await estado()).length === n0 + 2, 'debía intentar los 2 equipos');
      const eqs = await A.evaluate(() => inoferCloudPost({ action: 'pushInfo', token: inoferAuthToken() }));
      ok(eqs.equipos.length === 1, 'la suscripción vencida debía borrarse: ' + eqs.equipos.length);
      // filtro de máquina del equipo y tabla del administrador
      const fm = await A.evaluate(() => inoferCloudPost({ action: 'pushEvento', token: inoferAuthToken(), tipo: 'prev', clave: 'h50|1', maq: 'H50', titulo: 'Preventivo', cuerpo: 'x' }));
      ok(fm.enviados === 0, 'H50 apagada en el equipo: ' + JSON.stringify(fm));
      await A.evaluate(() => inoferCloudPost({ action: 'saveModule', token: inoferAuthToken(), moduleKey: 'avisosPush', moduleData: { usuarios: { admin: { stock: false } }, minParada: 30, minTurno: 30 } }));
      const fa = await A.evaluate(() => inoferCloudPost({ action: 'pushEvento', token: inoferAuthToken(), tipo: 'stock', clave: 'ZAMAC|rojo|x', titulo: 'Stock', cuerpo: 'x' }));
      ok(fa.enviados === 0, 'el admin sacó el stock en la tabla: ' + JSON.stringify(fa));
      const tp = await A.evaluate(() => inoferCloudPost({ action: 'pushEvento', token: inoferAuthToken(), tipo: 'turno', clave: '200V|hoy|Noche', fin: Date.now() - 5 * 60000, titulo: 'Turno', cuerpo: 'x' }));
      ok(tp.pronto === true, 'turno recién terminado espera los minutos elegidos: ' + JSON.stringify(tp));
      // máquina parada hace más de 30 min (cronómetro)
      await A.evaluate(() => inoferCloudPost({ action: 'saveModule', token: inoferAuthToken(), moduleKey: 'mantenimiento', moduleData: Object.assign({}, (window.inoferModLocal && inoferModLocal('mantenimiento')) || {}, { cronoParadas: [{ id: 'cp-push', maq: '200V', codigo: 30, desde: new Date(Date.now() - 40 * 60000).toISOString(), hasta: '', por: 'Prueba' }] }) }));
      const n1 = (await estado()).length;
      await pedir('/__run?f=' + encodeURIComponent('(function(){ inoferServidor_().revisarAvisosPush_(true); })'));
      const par = await A.evaluate(async pid => (await (await fetch(cloudApiUrl + '?action=pushPendientes&pid=' + pid)).json()).mensajes, s1.pid);
      ok((await estado()).length === n1 + 1 && par.some(x => /200V parada hace 4\d min/.test(x.titulo)), 'parada larga: ' + JSON.stringify(par));
      // pantallas
      const ui = await A.evaluate(async () => {
        inoferAvisosCelular(); await new Promise(r => setTimeout(r, 2500));
        const m = document.getElementById('inoferPushModal'); const t1 = m ? m.textContent : ''; if (m) m.remove();
        inoferAvisosAdmin(); await new Promise(r => setTimeout(r, 2500));
        const a = document.getElementById('inoferPushModal'); const filas = a ? a.querySelectorAll('tbody tr').length : 0; const t2 = a ? a.textContent : ''; if (a) a.remove();
        return { t1: /QUÉ ME AVISA/.test(t1) && /DE QUÉ MÁQUINAS/.test(t1) && /Activar en este equipo|bloqueados|no permite/.test(t1), txt: t1.slice(0, 200), filas, t2: /PARADA LARGA/.test(t2) };
      });
      ok(ui.t1, 'ventana del celular: ' + ui.txt);
      ok(ui.filas >= 1 && ui.t2, 'tabla del administrador: ' + JSON.stringify(ui));
      await A.evaluate(() => inoferCloudPost({ action: 'saveModule', token: inoferAuthToken(), moduleKey: 'avisosPush', moduleData: {} }));
    });
    await prueba('Indicadores: se elige el tipo de gráfico y se guarda para todos', async () => {
      const r = await A.evaluate(async () => {
        switchTab('kpi'); await new Promise(res => setTimeout(res, 300));
        const k = INOFER_KPI_DEF[0].key; const o = inoferKpiData(k);
        if (o.datos.length < 4) { ['2026-05', '2026-06', '2026-07', '2026-08'].forEach((mes, i) => o.datos.push({ mes, valor: 95 + i })); }
        inoferKpiActual = k; inoferRenderKpi(); await new Promise(res => setTimeout(res, 300));
        const tipos = {};
        for (const [t] of INOFER_KPI_GRAFICOS) {
          const sel = document.getElementById('kpiTipoGraf'); sel.value = t; sel.dispatchEvent(new Event('change')); await new Promise(res => setTimeout(res, 250));
          const ch = inoferKpiCharts.main; tipos[t] = ch ? [ch.data.datasets[0].type || 'line', ch.data.datasets.length] : null;
        }
        const guardado = inoferKpiData(k).grafico;
        const sel = document.getElementById('kpiTipoGraf'); sel.value = 'linea'; sel.dispatchEvent(new Event('change'));
        return { tipos, guardado };
      });
      ok(r.tipos.barras && r.tipos.barras[0] === 'bar' && r.tipos.semaforo[0] === 'bar' && r.tipos.linea[0] === 'line' && r.tipos.tendencia[1] === 3, 'tipos: ' + JSON.stringify(r.tipos));
      ok(r.guardado === 'tendencia', 'no se guardó el tipo: ' + r.guardado);
    });
    await prueba('Stock por fardos: ingreso con análisis, suma y retiro de un fardo elegido', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        switchTab('stock'); await esperar(300);
        const v = document.getElementById('viewStock');
        v.querySelector('.st-nuevo[data-t="fardos"]').click(); await esperar(100);
        let f = v.querySelector('.st-form-fardos');
        f.querySelector('[name="clave"]').value = 'alsi-prueba'; f.querySelector('[name="analisis"]').value = 'AN-77';
        const n = f.querySelector('[name="n"]'); n.value = '3'; n.dispatchEvent(new Event('input', { bubbles: true }));
        const dist = f.querySelector('[name="distinto"]'); dist.checked = true; dist.dispatchEvent(new Event('change', { bubbles: true }));
        f.querySelectorAll('.st-fkgi').forEach((i, j) => { i.value = String(1000 + j * 10); }); f.querySelector('.st-fkgi').dispatchEvent(new Event('input', { bubbles: true }));
        const total = f.querySelector('.st-ftotal').textContent;
        f.requestSubmit(); await esperar(200);
        // segundo ingreso: 1 fardo de 500 kg con otro análisis
        v.querySelector('.st-nuevo[data-t="fardos"]').click(); await esperar(100);
        f = v.querySelector('.st-form-fardos'); const r2 = f.querySelector('[name="origen"][value="r2"]'); r2.checked = true; r2.dispatchEvent(new Event('change', { bubbles: true }));
        const anOpc = !f.querySelector('[name="analisis"]').required;
        f.querySelector('[name="clave"]').value = 'ALSI-PRUEBA'; f.querySelector('[name="analisis"]').value = 'AN-78'; f.querySelector('[name="kg"]').value = '500'; f.requestSubmit(); await esperar(200);
        await esperar(500); { const e = document.getElementById('inoferEtqFardos'); if (e) e.remove(); }
        const d = D => inoferModLocal('stock').materiales['ALSI-PRUEBA'];
        const antes = { n: d().fardos.length, nums: d().fardos.map(x => x.numero).join(','), movs: d().movimientos.map(m => m.kg).join(',') };
        const fila = [...v.querySelectorAll('.st-fardos')].find(b => b.dataset.k === 'ALSI-PRUEBA'); const celda = fila ? fila.textContent.replace(/\s+/g, ' ') : '';
        // retirar el fardo N° 2
        v.querySelector('.st-nuevo[data-t="retiro"]').click(); await esperar(100);
        const fr = v.querySelector('.st-form-retiro'); const sel = fr.querySelector('.st-rmat'); sel.value = 'ALSI-PRUEBA'; sel.dispatchEvent(new Event('change', { bubbles: true })); await esperar(100);
        const fr2 = v.querySelector('.st-form-retiro'); const f2 = d().fardos.find(x => x.numero === 2);
        fr2.querySelector(`[name="fardo"][value="${f2.id}"]`).checked = true; fr2.querySelector('[name="maquina"]').value = '200V'; fr2.requestSubmit(); await esperar(200);
        const fila2 = [...v.querySelectorAll('.st-fardos')].find(b => b.dataset.k === 'ALSI-PRUEBA'); const celda2 = fila2 ? fila2.textContent.replace(/\s+/g, ' ') : '';
        inoferVerFardos('ALSI-PRUEBA'); await esperar(100); const modalTxt = (document.getElementById('inoferPlantaModal') || {}).textContent || ''; document.getElementById('inoferPlantaModal')?.remove();
        const ret = d().fardos.find(x => x.numero === 2).retiro;
        const inf = inoferInformeFardos({ material: 'ALSI-PRUEBA' });
        inoferImprimirFardos(); await esperar(200); const pm = (document.querySelector('.stp-res') || {}).textContent || ''; document.getElementById('inoferPlantaModal')?.remove();
        const rec = { anOpc, f4: d().fardos.find(x => x.numero === 4), nuevo: d().fardos.find(x => x.numero === 1).origen, celda: celda, html: /Recuperado 2°/.test(inf.html) && /Nuevo y recuperado/.test(inf.html) };
        const informe = { ing: inf.d.ing.length, ret: inf.d.ret.length, dep: inf.d.dep.length, maq: Object.keys(inf.d.porMaq).join(','), html: /Fardos que se retiraron \(1\)/.test(inf.html) && /AN-77/.test(inf.html) && /<b>200V<\/b>/.test(inf.html), pm };
        const S = inoferModLocal('stock'); delete S.materiales['ALSI-PRUEBA']; inoferModGuardar('stock');
        return { rec, informe, total, antes, celda, celda2, ret, modal: /Análisis AN-77/.test(modalTxt) && /En depósito: 3 fardos/.test(modalTxt) };
      });
      ok(/3 fardos · 3[.,]030 kg/.test(r.total), 'total en vivo: ' + r.total);
      ok(r.antes.n === 4 && r.antes.nums === '1,2,3,4' && r.antes.movs === '3030,500', 'ingresos: ' + JSON.stringify(r.antes));
      ok(/4 fardos/.test(r.celda) && /3[.,]530 kg/.test(r.celda), 'en depósito: ' + r.celda);
      ok(r.ret && r.ret.maquina === '200V' && /3 fardos/.test(r.celda2) && /2[.,]520 kg/.test(r.celda2), 'retiro: ' + JSON.stringify(r));
      ok(r.modal, 'ventana de fardos');
      ok(r.rec.anOpc && r.rec.f4 && r.rec.f4.origen === 'recuperado' && r.rec.f4.grado === 2 && r.rec.nuevo === 'nuevo' && /recup\. · 500 kg/.test(r.rec.celda) && r.rec.html, 'material recuperado: ' + JSON.stringify(r.rec));
      ok(r.informe.ing === 4 && r.informe.ret === 1 && r.informe.dep === 3 && r.informe.maq === '200V' && r.informe.html && /1 retirado/.test(r.informe.pm), 'listado para imprimir: ' + JSON.stringify(r.informe));
    });
    await prueba('Gantt: pieza cargada a mano trae los datos de la base y se corrigen las ya cargadas', async () => {
      const r = await A.evaluate(async () => {
        const w8 = ms => new Promise(res => setTimeout(res, ms));
        const out = {};
        const d = new Date(); d.setDate(d.getDate() - d.getDay()); const sd = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const ant = activeGanttWeekCode;
        const aux = () => ({ CMA: [0, 0, 0, 0, 0, 0, 0], CMO: [0, 0, 0, 0, 0, 0, 0], ALIS: [0, 0, 0, 0, 0, 0, 0], DESG: [0, 0, 0, 0, 0, 0, 0], LING: [0, 0, 0, 0, 0, 0, 0], LIMP: [0, 0, 0, 0, 0, 0, 0], CPIS: [0, 0, 0, 0, 0, 0, 0] });
        ganttWeeksData['ZZ-BASE'] = { code: 'ZZ-BASE', name: 'prueba base', startDate: sd, desg05: true, machines: { '200V': { aux: aux(), items: [] }, '180': { aux: aux(), items: [
          { id: 'gi-viejo', part: '90114', desc: 'Pieza 90114', totalQty: 500, mat: 'alsi', stdRate: 60, weightKg: 0.45, recuperoKg: 0.02, dailyQty: [0, 100, 0, 0, 0, 0, 0] },
          { id: 'gi-excel', part: '90121', desc: 'DEL EXCEL', totalQty: 500, mat: 'alsi', stdRate: 33, dailyQty: [0, 50, 0, 0, 0, 0, 0], origen: 'excel', fijo: true }] } } };
        activeGanttWeekCode = 'ZZ-BASE'; switchTab('gantt'); await w8(300);
        // 1) cargar a mano escribiendo el código
        openGanttAssignModal('200V'); await w8(150);
        document.querySelector('.add-piece-to-mach-btn[data-add-to-mach="200V"]') ;
        const p = document.getElementById('ganttModalPart'); p.dispatchEvent(new Event('focus'));
        out.lista = document.querySelectorAll('#inoferGanttPartList option').length;
        document.getElementById('ganttModalDesc').value = '';
        p.value = '90107'; p.dispatchEvent(new Event('input', { bubbles: true })); p.dispatchEvent(new Event('change', { bubbles: true }));
        out.form = { desc: document.getElementById('ganttModalDesc').value, mat: document.getElementById('ganttModalMaterial').value, rate: document.getElementById('ganttModalStdRate').value, info: document.getElementById('inoferGanttPartInfo').textContent };
        document.getElementById('ganttDayQty_1').value = '200';
        document.getElementById('ganttAssignForm').requestSubmit(); await w8(300);
        const nuevo = getActiveGanttWeek().machines['200V'].items.find(i => i.part === '90107');
        out.nuevo = nuevo && { rate: nuevo.stdRate, kg: nuevo.weightKg, desc: nuevo.desc, sinc: nuevo.sinc };
        // 2) corregir lo ya cargado
        const res = inoferSincGanttBase({ forzar: true });
        const v = ganttWeeksData['ZZ-BASE'].machines['180'].items;
        out.viejo = { rate: v[0].stdRate, mat: v[0].mat, desc: v[0].desc, kg: v[0].weightKg, sinc: v[0].sinc };
        out.excel = { rate: v[1].stdRate, desc: v[1].desc };
        out.res = res;
        out.segunda = inoferSincGanttBase({ forzar: true }).piezas;
        delete ganttWeeksData['ZZ-BASE']; activeGanttWeekCode = ant; try { saveGanttWeeks(); renderGanttView(); } catch (e) { }
        return out;
      });
      ok(r.lista >= 50 && r.form.desc === 'PIEZA DE PRUEBA 1' && r.form.mat === 'alsi' && r.form.rate === '73' && /De la base/.test(r.form.info), 'la ventana no trajo los datos: ' + JSON.stringify(r.form) + ' lista ' + r.lista);
      ok(r.nuevo && r.nuevo.rate === 73 && r.nuevo.kg === 0.13 && r.nuevo.desc === 'PIEZA DE PRUEBA 1' && r.nuevo.sinc === 1, 'la pieza nueva no quedó bien: ' + JSON.stringify(r.nuevo));
      ok(r.viejo.rate === 86 && r.viejo.mat === 'zamac' && r.viejo.desc === 'PIEZA DE PRUEBA 2' && r.viejo.kg === 0.18 && r.viejo.sinc === 1 && r.excel.rate === 33 && r.excel.desc === 'DEL EXCEL' && r.segunda === 0, 'corrección de lo cargado: ' + JSON.stringify(r));
    });
    await prueba('Gantt: cargar el total y que se reparta solo (sigue en la semana siguiente) + botón ⚖️ + Falta programar', async () => {
      const r = await A.evaluate(async () => {
        const w8 = ms => new Promise(res => setTimeout(res, ms));
        const out = {}; const ant = activeGanttWeekCode; const antes = new Set(Object.keys(ganttWeeksData));
        const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const dom = new Date(); dom.setHours(12); dom.setDate(dom.getDate() - dom.getDay() + 21); // domingo dentro de 3 semanas: todos los días son futuros
        const aux = () => ({ CMA: [0, 0, 0, 0, 0, 0, 0], CMO: [0, 0, 0, 0, 0, 0, 0], ALIS: [0, 0, 0, 0, 0, 0, 0], DESG: [0, 0, 0, 0, 0, 0, 0], LING: [0, 0, 0, 0, 0, 0, 0], LIMP: [0, 0, 0, 0, 0, 0, 0], CPIS: [0, 0, 0, 0, 0, 0, 0] });
        ganttWeeksData['ZZ-REP'] = { code: 'ZZ-REP', name: 'prueba repartir', startDate: iso(dom), desg05: true, machines: { '200V': { aux: aux(), items: [] } } };
        activeGanttWeekCode = 'ZZ-REP'; switchTab('gantt'); await w8(400);
        // 1) la ventana abre sin los valores de ejemplo
        openGanttAssignModal('200V'); await w8(150);
        out.limpio = [0, 1, 2, 3, 4, 5, 6].every(i => document.getElementById('ganttDayQty_' + i).value === '0') && document.getElementById('ganttModalTotalQty').value === '' && !!document.getElementById('inoferRepAuto');
        const p = document.getElementById('ganttModalPart'); p.value = '90275'; p.dispatchEvent(new Event('input', { bubbles: true })); p.dispatchEvent(new Event('change', { bubbles: true }));
        const t = document.getElementById('ganttModalTotalQty'); t.value = '15000'; t.dispatchEvent(new Event('input', { bubbles: true })); await w8(50);
        out.previa = document.getElementById('inoferRepPrev').textContent;
        const cap = inoferRepartirTotal.capDia(), su = inoferSetupDe('200V').total;
        document.getElementById('ganttAssignForm').requestSubmit(); await w8(500);
        const md = ganttWeeksData['ZZ-REP'].machines['200V'];
        const it = md.items.find(i => i.part === '90275');
        out.dq = it && it.dailyQty.slice(); out.total = it && it.totalQty; out.cmo = md.aux.CMO.slice();
        out.horas = [1, 2, 3, 4, 5, 6].map(d => it.dailyQty[d] / 105 + (md.aux.CMO[d] || 0) + (md.aux.ALIS[d] || 0));
        out.cap = cap; out.su = su;
        const nuevas = Object.keys(ganttWeeksData).filter(c => !antes.has(c) && c !== 'ZZ-REP');
        out.siguiente = nuevas.map(c => ((ganttWeeksData[c].machines['200V'] || {}).items || []).filter(i => i.part === '90275').reduce((s, i) => s + i.dailyQty.reduce((a, b) => a + b, 0), 0)).reduce((a, b) => a + b, 0);
        out.nuevas = nuevas;
        // 2) botón ⚖️ en la grilla: repartir de nuevo 3000 (borra lo que siguió en la semana siguiente)
        await w8(300);
        out.boton = !!document.querySelector('.inofer-rep-btn[data-m="200V"]');
        inoferRepartirTotal.dialogo('200V', md.items.indexOf(it)); await w8(100);
        out.dlgValor = Number(document.getElementById('inoferRepQty').value);
        document.getElementById('inoferRepQty').value = '3000'; document.getElementById('inoferRepSi').click(); await w8(400);
        const it2 = ganttWeeksData['ZZ-REP'].machines['200V'].items.find(i => i.part === '90275');
        out.re = it2 && it2.dailyQty.reduce((a, b) => a + b, 0);
        out.reSig = nuevas.map(c => ((ganttWeeksData[c].machines['200V'] || {}).items || []).filter(i => i.part === '90275').reduce((s, i) => s + i.dailyQty.reduce((a, b) => a + b, 0), 0)).reduce((a, b) => a + b, 0);
        // 3) Falta programar: pedido de la planilla − lo programado desde esta semana
        const ta = document.getElementById('autoGanttPasteArea'); const taAntes = ta.value;
        ta.value = '90275\t1,0\t500\t5000\n90247\t0,5\t300\t800';
        inoferFaltaProgramar.refrescar(true);
        const L = inoferFaltaProgramar.lista();
        const f75 = L.find(x => x.k === '90275'), f47 = L.find(x => x.k === '90247');
        out.falta75 = f75 && f75.falta; out.falta47 = f47 && f47.falta;
        document.getElementById('gtPend').click(); await w8(200);
        out.panel = !document.getElementById('inoferPend').classList.contains('pd-cerrado') && /90247/.test(document.getElementById('inoferPendLista').textContent);
        out.badge = document.getElementById('gtPend').textContent;
        document.querySelector('.inofer-pend-prog[data-k="90247"]').click(); await w8(250);
        out.prog = { part: document.getElementById('ganttModalPart').value, tot: document.getElementById('ganttModalTotalQty').value, maq: document.getElementById('ganttModalMachine').value };
        document.getElementById('ganttAssignForm').requestSubmit(); await w8(500);
        inoferFaltaProgramar.refrescar(true);
        out.despues47 = (inoferFaltaProgramar.lista().find(x => x.k === '90247') || { falta: 0 }).falta;
        document.getElementById('inoferPend').classList.add('pd-cerrado');
        ta.value = taAntes;
        delete ganttWeeksData['ZZ-REP']; nuevas.forEach(c => delete ganttWeeksData[c]);
        Object.keys(ganttWeeksData).filter(c => !antes.has(c)).forEach(c => delete ganttWeeksData[c]);
        activeGanttWeekCode = ant; try { saveGanttWeeks(); renderGanttView(); } catch (e) { }
        return out;
      });
      ok(r.limpio, 'la ventana sigue trayendo valores de ejemplo');
      ok(/Quedaría/.test(r.previa), 'sin vista previa del reparto: ' + r.previa);
      const semana = r.dq.reduce((a, b) => a + b, 0);
      ok(r.dq[0] === 0 && r.dq[1] > 0 && r.cmo[1] > 0 && r.horas.every(h => h <= r.cap + 0.02), 'reparto de la semana: ' + JSON.stringify(r));
      ok(r.total === semana && semana < 15000 && semana + r.siguiente === 15000, 'lo que no entra tiene que seguir en la semana siguiente: ' + JSON.stringify({ semana, sig: r.siguiente, total: r.total }));
      ok(r.boton && r.dlgValor === 15000 && r.re === 3000 && r.reSig === 0, 'botón ⚖️: ' + JSON.stringify({ b: r.boton, v: r.dlgValor, re: r.re, sig: r.reSig }));
      ok(r.falta75 === 2000 && r.falta47 === 800 && r.panel && /\d/.test(r.badge), 'falta programar: ' + JSON.stringify({ f75: r.falta75, f47: r.falta47, panel: r.panel, badge: r.badge }));
      ok(r.prog.part === '90247' && r.prog.tot === '800' && ['Z30', 'H50'].includes(r.prog.maq) && r.despues47 === 0, 'programar desde la lista: ' + JSON.stringify(r.prog) + ' después ' + r.despues47);
    });
    await prueba('Gantt: desgasificado de 30 min y lo programado con 2 h pasa a 0,5 h por unidad', async () => {
      const r = await A.evaluate(async () => {
        const std = inoferStdAux('200V', 'DESG');
        const aux = v => ({ CMA: [0, 0, 0, 0, 0, 0, 0], CMO: [0, 0, 0, 0, 0, 0, 0], ALIS: [0, 0, 0, 0, 0, 0, 0], DESG: v, LING: [0, 0, 0, 0, 0, 0, 0], LIMP: [0, 0, 0, 0, 0, 0, 0], CPIS: [0, 0, 0, 0, 0, 0, 0] });
        ganttWeeksData['ZZ-DESG-1'] = { code: 'ZZ-DESG-1', name: 'prueba', startDate: '2020-01-05', machines: { '200V': { aux: aux([0, 2, 4, 0, 0, 0, 0]), items: [] } } };
        ganttWeeksData['ZZ-DESG-2'] = { code: 'ZZ-DESG-2', name: 'prueba', startDate: '2020-01-12', machines: { '200V': { aux: aux([0, 1.5, 0, 0, 0, 0, 0]), items: [] } } };
        const n = inoferMigrarDesg();
        const a1 = ganttWeeksData['ZZ-DESG-1'].machines['200V'].aux.DESG.slice(), a2 = ganttWeeksData['ZZ-DESG-2'].machines['200V'].aux.DESG.slice();
        const n2 = inoferMigrarDesg(); // segunda vez no cambia nada
        const a1b = ganttWeeksData['ZZ-DESG-1'].machines['200V'].aux.DESG.slice();
        delete ganttWeeksData['ZZ-DESG-1']; delete ganttWeeksData['ZZ-DESG-2']; try { saveGanttWeeks(); } catch (e) { }
        return { std, n: n >= 2, a1: a1.join(','), a2: a2.join(','), n2, a1b: a1b.join(',') };
      });
      ok(r.std === 0.5, 'estándar del desgasificado: ' + r.std);
      ok(r.a1 === '0,0.5,1,0,0,0,0' && r.a2 === '0,1.5,0,0,0,0,0' && r.n2 === 0 && r.a1b === r.a1 && r.n, 'migración: ' + JSON.stringify(r));
    });
    await prueba('Etiquetas de fardos 10×15 con QR: hoja, ficha pública y escanear abre el fardo para retirarlo', async () => {
      const r = await A.evaluate(async () => {
        const w8 = ms => new Promise(res => setTimeout(res, ms));
        const S = inoferModLocal('stock'); S.materiales = S.materiales || {};
        S.materiales['ZZETQ'] = { movimientos: [], fardos: [
          { id: 'fd-zz-1', numero: 1, analisis: 'AN-77', kg: 976, fecha: '2026-11-30', origen: 'nuevo', parciales: [{ id: 'p1', kg: 406, fecha: '2026-12-01' }] },
          { id: 'fd-zz-2', numero: 2, analisis: '', kg: 500, fecha: '2026-12-01', origen: 'recuperado', grado: 2 },
          { id: 'fd-zz-3', numero: 3, analisis: 'AN-77', kg: 900, fecha: '2026-11-01', origen: 'nuevo', retiro: { fecha: '2026-11-20', maquina: '200V' } }] };
        const out = {};
        inoferEtiquetasFardos({ material: 'ZZETQ' }); await w8(150);
        const w = document.getElementById('inoferEtqFardos');
        out.ventana = !!w; out.marcados = [...w.querySelectorAll('.ef-f:checked')].map(x => x.dataset.id).sort();
        out.preview = !!w.querySelector('iframe[srcdoc]');
        const html = inoferEtiquetasFardos.imprimirElegidos(true);
        out.ets = (html.match(/class="et"/g) || []).length; out.svg = (html.match(/<svg/g) || []).length;
        out.recup = /RECUPERADO 2°/.test(html); out.pagina = /size:100mm 150mm/.test(html);
        out.url = inoferEtiquetasFardos.urlFicha('ZZETQ', S.materiales['ZZETQ'].fardos[0]);
        const h = out.url.split('#d=')[1].replace(/-/g, '+').replace(/_/g, '/'); out.d = JSON.parse(decodeURIComponent(escape(atob(h + '==='.slice((h.length + 3) % 4)))));
        w.querySelector('.ef-x').click();
        // escanear: llega ?fardo=… a la app con sesión → tarjeta con los kilos que quedan
        sessionStorage.setItem('inoferFardoPend', JSON.stringify({ id: 'fd-zz-1', mat: 'ZZETQ', n: '1', at: Date.now() }));
        inoferEtiquetasFardos.resolverEscaneo(); await w8(100);
        const t = document.getElementById('inoferFardoQr');
        out.tarjeta = t ? t.innerText : '';
        out.botonRet = !!(t && t.querySelector('.fq-ret'));
        if (t) t.remove();
        delete S.materiales['ZZETQ'];
        return out;
      });
      ok(r.ventana && r.preview && r.marcados.join(',') === 'fd-zz-1,fd-zz-2', 'ventana: elige los que están en depósito: ' + JSON.stringify(r.marcados));
      ok(r.ets === 2 && r.svg === 2 && r.recup && r.pagina, 'hoja de etiquetas: ' + JSON.stringify({ ets: r.ets, svg: r.svg, recup: r.recup, pag: r.pagina }));
      ok(/fardo\.html#d=/.test(r.url) && r.d.m === 'ZZETQ' && r.d.n === 1 && r.d.id === 'fd-zz-1' && r.d.an === 'AN-77', 'datos del QR: ' + JSON.stringify(r.d));
      ok(/570 kg/.test(r.tarjeta) && /En el depósito/.test(r.tarjeta) && r.botonRet, 'tarjeta al escanear: ' + r.tarjeta.slice(0, 200));
      const p = await A.context().newPage();
      await p.goto('file://' + path.join(FUENTE, 'tienda', 'fardo.html') + '#d=' + r.url.split('#d=')[1]);
      const ficha = await p.evaluate(() => ({ t: document.body.innerText, href: (document.querySelector('a.btn') || {}).href || '' }));
      await p.close();
      ok(/ZZETQ/.test(ficha.t) && /N° 1/.test(ficha.t) && /AN-77/.test(ficha.t) && /index\.html\?fardo=fd-zz-1&mat=ZZETQ/.test(ficha.href), 'ficha pública sin sesión: ' + ficha.t.slice(0, 160) + ' ' + ficha.href);
    });
    await prueba('Stock por fardos: corregir un fardo y retirar kilos sueltos (976 kg − 406 kg)', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const out = {};
        switchTab('stock'); await esperar(300);
        const v = document.getElementById('viewStock');
        v.querySelector('.st-nuevo[data-t="fardos"]').click(); await esperar(100);
        const f = v.querySelector('.st-form-fardos');
        f.querySelector('[name="clave"]').value = 'ZAMAC-PRUEBA'; f.querySelector('[name="analisis"]').value = 'ZN-1'; f.querySelector('[name="kg"]').value = '976'; f.requestSubmit(); await esperar(200);
        await esperar(500); out.oferta = /ZAMAC-PRUEBA ingresado/.test((document.getElementById('inoferEtqFardos') || {}).textContent || ''); { const e = document.getElementById('inoferEtqFardos'); if (e) e.remove(); } // al ingresar ofrece imprimir las etiquetas
        const d = () => inoferModLocal('stock').materiales['ZAMAC-PRUEBA'];
        const st = () => (inoferStock().materiales.find(m => m.nombre === 'ZAMAC-PRUEBA') || {}).stock;
        const fd = () => d().fardos[0];
        out.stock0 = st();
        // retiro parcial desde la ventana de fardos: 406 kg a otro destino (descuenta del stock)
        inoferVerFardos('ZAMAC-PRUEBA'); await esperar(100);
        document.querySelector('.stf-parcial').click(); await esperar(100);
        const fp = document.querySelector('.stfp-form');
        out.descPorDefecto = fp.descuenta.checked;
        fp.kg.value = '406'; fp.kg.dispatchEvent(new Event('input', { bubbles: true }));
        out.queda = fp.querySelector('.stfp-res').textContent;
        fp.otro.value = 'Otra planta'; fp.requestSubmit(); await esperar(200);
        out.p1 = { disp: inoferKgFardo(fd()), stock: st(), mov: d().movimientos.filter(m => m.tipo === 'despacho').map(m => m.kg).join(','), destino: fd().parciales[0].destino };
        const modalTxt = (document.getElementById('inoferPlantaModal') || {}).textContent || '';
        out.modal = /570/.test(modalTxt) && /de 976/.test(modalTxt) && /406 kg → Otra planta/.test(modalTxt);
        // a una máquina: no descuenta (lo descuenta la producción)
        out.p2 = inoferFardosApi.retiroParcial('ZAMAC-PRUEBA', fd().id, { kg: 100, destino: 'Z30' });
        out.p2s = { disp: inoferKgFardo(fd()), stock: st() };
        out.demas = inoferFardosApi.retiroParcial('ZAMAC-PRUEBA', fd().id, { kg: 999, destino: 'Otra' }).error || '';
        // corregir el fardo: 980 kg y otro análisis → el ingreso y el stock se corrigen
        inoferVerFardos('ZAMAC-PRUEBA'); await esperar(100);
        document.querySelector('.stf-editar').click(); await esperar(100);
        const fe = document.querySelector('.stfe-form'); fe.kg.value = '980'; fe.analisis.value = 'ZN-2'; fe.requestSubmit(); await esperar(200);
        out.ed = { kg: fd().kg, an: fd().analisis, ing: d().movimientos.find(m => m.tipo === 'ingreso').kg, disp: inoferKgFardo(fd()), stock: st(), por: !!fd().modificadoPor };
        out.edMal = inoferFardosApi.editar('ZAMAC-PRUEBA', fd().id, { numero: 1, kg: 400, analisis: 'ZN-2' }).error || '';
        // listado imprimible: dos salidas parciales y lo que queda en depósito
        const inf = inoferInformeFardos({ material: 'ZAMAC-PRUEBA' });
        out.inf = { ret: inf.d.ret.length, retKg: inf.d.ret.reduce((a, x) => a + x.kg, 0), dep: inf.d.dep[0] && inf.d.dep[0].kg, maq: Object.keys(inf.d.porMaq).sort().join(',') };
        // anular el retiro de 406: vuelven al fardo y al stock
        inoferFardosApi.anularParcial('ZAMAC-PRUEBA', fd().id, fd().parciales[0].id);
        out.anul = { disp: inoferKgFardo(fd()), stock: st(), movs: d().movimientos.length };
        document.getElementById('inoferPlantaModal')?.remove();
        const S = inoferModLocal('stock'); delete S.materiales['ZAMAC-PRUEBA']; inoferModGuardar('stock');
        return out;
      });
      ok(r.oferta, 'al ingresar fardos no ofreció imprimir las etiquetas');
      ok(r.stock0 === 976 && r.descPorDefecto && /570/.test(r.queda), 'arranque del retiro parcial: ' + JSON.stringify(r));
      ok(r.p1.disp === 570 && r.p1.stock === 570 && r.p1.mov === '406' && r.p1.destino === 'Otra planta' && r.modal, 'retiro de 406 kg: ' + JSON.stringify(r.p1) + ' modal ' + r.modal);
      ok(r.p2.ok && r.p2s.disp === 470 && r.p2s.stock === 570 && /tiene 470/.test(r.demas), 'retiro a máquina / de más: ' + JSON.stringify(r));
      ok(r.ed.kg === 980 && r.ed.an === 'ZN-2' && r.ed.ing === 980 && r.ed.disp === 474 && r.ed.stock === 574 && r.ed.por && /no puede pesar menos/.test(r.edMal), 'corrección del fardo: ' + JSON.stringify(r.ed) + ' ' + r.edMal);
      ok(r.inf.ret === 2 && r.inf.retKg === 506 && r.inf.dep === 474 && r.inf.maq === 'Otra planta,Z30', 'listado: ' + JSON.stringify(r.inf));
      ok(r.anul.disp === 880 && r.anul.stock === 980 && r.anul.movs === 1, 'anular parcial: ' + JSON.stringify(r.anul));
    });
    await prueba('Gantt automático: elegir las semanas tocándolas (1 a 8, por fecha)', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        switchTab('gantt'); await esperar(300);
        try { window.inoferGanttVista && inoferGanttVista.abrirSeccion('autoGanttMonthPanel'); } catch (e) { }
        for (let i = 0; i < 6 && !document.getElementById('gsBox'); i++) await esperar(500);
        const box = document.getElementById('gsBox'); if (!box) return { sinBox: true };
        const chips = box.querySelectorAll('[data-gs]').length;
        // elegir la 3ª semana y 2 semanas
        const ch = box.querySelectorAll('[data-gs]')[3]; const lunes = ch.dataset.gs; ch.click();
        box.querySelector('[data-gsn="2"]').click();
        const resumen = box.textContent;
        const cod = inoferCodigoSemana(lunes), cod2 = inoferCodigoSemana(new Date(new Date(lunes + 'T12:00:00').getTime() + 7 * 86400000).toISOString().slice(0, 10));
        window.__inoferSinConfirmar = true;
        const res = inoferArmarPorSemanas('M1', document.getElementById('autoGanttSemanaInicio').value, Number(document.getElementById('autoGanttCantSemanas').value));
        window.__inoferSinConfirmar = false;
        const w1 = ganttWeeksData[res.semanas[0]], w2 = ganttWeeksData[res.semanas[1]];
        // una semana que ya existe para esa fecha se reutiliza (no se duplica)
        const otra = inoferCodigoSemana(lunes);
        return { chips, lunes, cods: res.semanas, esperado: [cod.code, cod2.code], start1: w1 && w1.startDate, start2: w2 && w2.startDate, nombre: w1 && w1.name, mismo: otra.code === res.semanas[0] && otra.existe, resumen: /Se arma de la Sem \d+ a la Sem \d+/.test(resumen), dia: new Date(lunes + 'T12:00:00').getDay() };
      });
      ok(!r.sinBox, 'no apareció el selector de semanas');
      ok(r.chips === 10 && r.dia === 1, 'chips: ' + JSON.stringify(r));
      ok(r.cods.length === 2 && r.cods[0] === r.esperado[0] && r.start1 === r.lunes && r.start2 > r.start1 && /^Semana \d+ · /.test(r.nombre), 'semanas armadas: ' + JSON.stringify(r));
      ok(r.mismo && r.resumen, 'reutiliza la semana por fecha y muestra el resumen: ' + JSON.stringify(r));
    });
    await prueba('Modo tablet: elegir qué OP está puesta en la máquina', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        productionOrders.push({ id: 'ord-mt1', ordNumber: '7701', part: 'PZA-MT1', machine: nom('H50'), status: 'En Proceso', qtyTarget: 500, logs: [] });
        productionOrders.push({ id: 'ord-mt2', ordNumber: '7702', part: 'PZA-MT2', machine: nom('H50'), status: 'En Proceso', qtyTarget: 500, logs: [] });
        productionOrders.push({ id: 'ord-mt3', ordNumber: '7703', part: 'PZA-MT3', machine: nom('Z30'), status: 'En Proceso', qtyTarget: 500, logs: [] });
        const traza = []; traza.push('pre' + productionOrders.some(o => o.id === 'ord-mt2'));
        saveProductionOrders(); traza.push('post' + productionOrders.some(o => o.id === 'ord-mt2'));
        for (let i = 0; i < 6; i++) { await esperar(300); traza.push(i + ':' + productionOrders.some(o => o.id === 'ord-mt2') + '/' + productionOrders.length); }
        let enNube = false; for (let i = 0; i < 16 && !enNube; i++) { await esperar(500); const n = await (await fetch(cloudApiUrl + '?action=json&partes=0&t=' + Date.now() + inoferTokenParam())).json(); enNube = ((n.modules || {}).orders || []).some(o => o.id === 'ord-mt2'); }
        let local = productionOrders.some(o => o.id === 'ord-mt2');
        for (let i = 0; i < 20 && !local; i++) { if (i === 0) { try { lastLocalChangeAt = 0; pendingCloudOps = 0; fetchCloudRecords(true); } catch (e) { } } await esperar(500); local = productionOrders.some(o => o.id === 'ord-mt2'); }
        if (!enNube || !local) return { sinTarjeta: true, traza, enNube, local, pend: typeof pendingCloudOps !== 'undefined' ? pendingCloudOps : '?' };
        localStorage.setItem('tablero_inyectoras_mimaquina_v1', 'H50'); switchTab('mimaq'); await esperar(400); try { inoferPintarHoy(); } catch (e) { } await esperar(300);
        const bOp = document.getElementById('mmOp'); if (!bOp) return { sinBoton: true, vis: !document.getElementById('viewMiMaq').classList.contains('hidden'), txt: document.getElementById('viewMiMaq').innerText.slice(0, 300) };
        bOp.click(); await esperar(200);
        if (!document.querySelector('.mo-elegir[data-o="ord-mt2"]')) return { sinTarjeta: true, modal: ((document.getElementById('inoferPlantaModal') || {}).innerText || 'SIN MODAL').slice(0, 400), maqs: productionOrders.filter(o => /^ord-mt/.test(o.id)).map(o => o.machine + '>' + (inoferCargaRapida.maqDeOrden ? inoferCargaRapida.maqDeOrden(o) : '?')) };
        const tarjetas = document.querySelectorAll('.mo-elegir[data-o]').length;
        document.querySelector('.mo-elegir[data-o="ord-mt2"]').click(); await esperar(300);
        const txt = document.getElementById('viewMiMaq').textContent;
        const m1 = inoferOpMontada('H50');
        // pasar una OP de otra máquina
        inoferPonerOp('H50', 'ord-mt3'); await esperar(100);
        const m2 = inoferOpMontada('H50'), viejaLibre = !productionOrders.find(o => o.id === 'ord-mt2').montada, z30 = productionOrders.find(o => o.id === 'ord-mt3').machine;
        productionOrders = productionOrders.filter(o => !/^ord-mt/.test(o.id)); saveProductionOrders();
        localStorage.removeItem('tablero_inyectoras_mimaquina_v1'); switchTab('hoy');
        return { tarjetas, txt: /PZA-MT2/.test(txt) && /OP puesta en la máquina/.test(txt), m1: m1 && m1.id, m2: m2 && m2.id, viejaLibre, z30 };
      });
      ok(!r.sinTarjeta, 'tarjetas: ' + JSON.stringify(r));
      ok(!r.sinBoton, 'no aparece el botón Cambiar OP: ' + JSON.stringify(r));
      ok(r.tarjetas >= 2 && r.txt && r.m1 === 'ord-mt2', 'elegir OP: ' + JSON.stringify(r));
      ok(r.m2 === 'ord-mt3' && r.viejaLibre && /H-?50/i.test(r.z30), 'cambiar a una OP de otra máquina: ' + JSON.stringify(r));
    });
    await prueba('Recuperar el Gantt desde una copia', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      await pedir('/__run?f=' + encodeURIComponent("(function(){ PropertiesService.getScriptProperties().setProperty('RESPALDOS', JSON.stringify([{ id: 'copia-prueba', fecha: new Date().toISOString(), nombre: 'INOFER respaldo prueba' }])); })"));
      // si una sincronización con la nube trae la semana de vuelta en el medio, la prueba no tiene nada que recuperar: se reintenta
      let r; for (let intento = 0; intento < 3; intento++) {
      r = await A.evaluate(async NUEVA => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const n = await (await fetch(cloudApiUrl + '?action=json&partes=0&t=' + Date.now() + inoferTokenParam())).json();
        const nube = (n.modules || {}).gantt || {}; const code = Object.keys(nube).find(c => Object.values((nube[c] || {}).machines || {}).some(m => (m.items || []).length));
        if (!code) return { sinSemana: true };
        const antes = JSON.stringify(nube[code].machines);
        ganttWeeksData[code].machines = {}; // se "rompe" la semana en este equipo
        ganttWeeksData[NUEVA] = { code: NUEVA, name: 'nueva', startDate: '2030-01-07', machines: {} };
        // espera a que aparezca lo pedido (la copia viene de la nube y a veces tarda más de 1 s)
        const hasta = async (fn, ms = 10000) => { const t0 = Date.now(); let v; while (!(v = fn()) && Date.now() - t0 < ms) await esperar(150); return v; };
        inoferRecuperarGantt();
        const f = await hasta(() => document.querySelector('#inoferRecGantt .rg-f:not([data-f="0"])') || document.querySelector('#inoferRecGantt .rg-f')); f.click();
        const chk = await hasta(() => document.querySelector(`#inoferRecGantt .rg-c[data-c="${code}"]`)); await esperar(200); const marcada = chk && chk.checked;
        const bor = document.querySelector('#inoferRecGantt .rg-b[data-c="' + NUEVA + '"]'); if (bor) bor.checked = true;
        document.querySelector('#inoferRecGantt .rg-ok').click(); await esperar(500);
        const vuelta = JSON.stringify(ganttWeeksData[code].machines) === antes, borrada = !ganttWeeksData[NUEVA];
        { const v = document.getElementById('inoferRecGantt'); if (v) v.remove(); } // que la ventana no tape las pruebas siguientes
        const local = JSON.parse(localStorage.getItem('tablero_inyectoras_gantt_antes_v1') || 'null');
        return { code, marcada, vuelta, borrada, guardoAntes: !!(local && local.semanas && local.semanas[NUEVA]) };
      }, 'SEM-RG-NUEVA' + intento);
      if (r.sinSemana || (r.marcada && r.vuelta && r.borrada && r.guardoAntes)) break; }
      ok(!r.sinSemana, 'no había semana con piezas en la nube');
      ok(r.marcada && r.vuelta && r.borrada && r.guardoAntes, 'recuperar: ' + JSON.stringify(r));
    });
    await prueba('Semanas: ordenar la numeración, mover y asistente que entiende "semana N"', async () => {
      const r = await A.evaluate(async () => {
        // semanas cercanas a hoy (la app toma la semana N más cercana a la fecha): así la prueba no depende del día
        const K = (() => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); const w1 = new Date(d.getFullYear(), 0, 4, 12); return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7); })();
        const N0 = K <= 40 ? K + 2 : K - 12, W = { a: N0, b: N0 + 1, c: N0 + 2, d: N0 + 3 };
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        switchTab('gantt'); await esperar(300);
        const lunesN = n => { const y = new Date().getFullYear(); const j4 = new Date(y, 0, 4, 12); j4.setDate(j4.getDate() - ((j4.getDay() + 6) % 7) + (n - 1) * 7); return j4.getFullYear() + '-' + String(j4.getMonth() + 1).padStart(2, '0') + '-' + String(j4.getDate()).padStart(2, '0'); };
        const cat = partsCatalog.find(c => (c.machines || []).includes('200V') && !/-R$/.test(c.part));
        const it = { id: 'gi-ord', part: cat.part, desc: 'x', totalQty: 500, stdRate: 100, dailyQty: [0, 100, 100, 100, 100, 100, 0] };
        // SEM-20 con las fechas de la semana 21 (como el armado viejo)
        ganttWeeksData['SEM-' + W.a] = { code: 'SEM-' + W.a, name: 'Semana 20 vieja', startDate: lunesN(W.b), machines: { '200V': { aux: {}, items: [JSON.parse(JSON.stringify(it))] } } };
        const corr = inoferSemanasCorridas().filter(x => x.code === 'SEM-' + W.a);
        inoferOrdenarSemanas(['SEM-' + W.a]);
        const ordenada = ganttWeeksData['SEM-' + W.a].startDate === lunesN(W.a) && inoferSemanaInfo('SEM-' + W.a).num === W.a;
        // mover todo de la 20 a la 22 (se crea por fecha)
        const mv = inoferMoverSemana(String(W.a), String(W.c), { modo: 'mover' });
        // que llegue a la nube antes de seguir (si no, una sincronización en el medio puede traer el Gantt de antes)
        saveGanttWeeks(); await esperar(3000);
        const c22 = inoferResolverSemana(String(W.c), false);
        const movio = mv.ok && !!c22 && (ganttWeeksData[c22].machines['200V'].items || []).some(x => x.part === cat.part) && !(ganttWeeksData['SEM-' + W.a].machines['200V'].items || []).length;
        // el asistente entiende la semana en la frase (sin elegirla)
        const ops1 = inoferGanttInterpretar(`pasá todo lo de la semana ${W.c} a la semana ${W.d}`);
        const ops2 = inoferGanttInterpretar(`cuántas horas libres tiene la 200V en la semana ${W.c}`);
        const ops3 = inoferGanttInterpretar(`donde está programada la ${cat.part}`);
        const lejos = new Date(); lejos.setDate(lejos.getDate() + 21 - ((lejos.getDay() + 6) % 7)); let fin = new Date(lejos); fin.setDate(fin.getDate() + 5); if (fin.getMonth() !== lejos.getMonth()) { lejos.setDate(lejos.getDate() + 7); fin = new Date(lejos); fin.setDate(fin.getDate() + 5); }
        const MESES_T = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
        // una semana que nunca es "la que viene" (3 semanas adelante), así la prueba no depende de la fecha
        const sem = inoferSemanasEnTexto(`del ${lejos.getDate()} al ${fin.getDate()} de ${MESES_T[fin.getMonth()]} y la semana que viene`);
        // cambio grande: primero muestra y espera "Aplicar"
        const t = await inoferGanttChat(`pasá todo lo de la semana ${W.c} a la semana ${W.d}`);
        const log = document.getElementById('inoferGanttChatLog'); const conBoton = !!(log && log.querySelector('.gc-aplicar'));
        const sigueEn22 = (ganttWeeksData[c22].machines['200V'].items || []).some(x => x.part === cat.part);
        inoferGanttAplicarPendiente(); await esperar(200);
        const c23 = inoferResolverSemana(String(W.d), false);
        const aplicado = !!c23 && (ganttWeeksData[c23].machines['200V'].items || []).some(x => x.part === cat.part);
        const etiqueta = new RegExp('Sem (' + W.c + '|' + W.d + ') · ').test(t);
        // chico: directo y con la semana dicha
        const t2 = await inoferGanttChat(`poné 200 de la ${cat.part} en la 200V el martes de la semana ${W.d}`);
        const dia = ((ganttWeeksData[c23].machines['200V'].items || []).find(x => x.part === cat.part) || {}).dailyQty || [];
        ['SEM-' + W.a, c22, c23].forEach(c => { delete ganttWeeksData[c]; }); saveGanttWeeks(); renderGanttView();
        return { corr: corr.length, ordenada, movio, ops1: ops1[0], W, ops2: ops2[0] && ops2[0].op, ops3: ops3[0] && ops3[0].op, sem: sem.map(x => x.num), conBoton, sigueEn22, aplicado, etiqueta, t: String(t).slice(0, 200), martes: dia[2], t2: String(t2).slice(0, 160) };
      });
      ok(r.corr === 1 && r.ordenada, 'ordenar semanas: ' + JSON.stringify(r));
      ok(r.movio, 'mover semana: ' + JSON.stringify(r));
      ok(r.ops1 && r.ops1.op === 'move_week' && String(r.ops1.from) === String(r.W.c) && String(r.ops1.to) === String(r.W.d) && r.ops2 === 'free' && r.ops3 === 'donde' && r.sem.length === 2, 'parser: ' + JSON.stringify(r));
      ok(r.conBoton && r.sigueEn22 && r.aplicado && r.etiqueta, 'vista previa y aplicar: ' + JSON.stringify(r));
      ok(Number(r.martes) === 200, 'pedido con semana dicha: ' + JSON.stringify(r));
    });
    await prueba('Armado del Gantt en 3 pasos: semanas, qué cargo, vista previa, aplicar, deshacer y 📌', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        switchTab('gantt'); await esperar(400);
        const filasAntes = document.querySelectorAll('#viewGantt .gantt-item-qty-input').length;
        const bA = document.getElementById('gtAuto'); if (!bA) return { sinBoton: true };
        bA.click(); await esperar(200);
        const w = document.getElementById('inoferArmado'); if (!w) return { sinVentana: true };
        const tiles = w.querySelectorAll('[data-l]').length;
        w.querySelectorAll('[data-l]')[2].click(); await esperar(50);
        document.querySelector('#inoferArmado [data-n="2"]').click(); await esperar(50);
        const p1 = /Se arma de la Sem \d+ a la Sem \d+/.test(document.getElementById('inoferArmado').textContent);
        document.querySelector('#inoferArmado [data-a="ir2"]').click(); await esperar(50);
        const pris = document.querySelectorAll('#inoferArmado [data-r]').length;
        document.querySelector('#inoferArmado [data-r="cambios"]').click(); await esperar(50);
        const st = inoferArmado3.estado();
        const antesTxt = JSON.stringify(ganttWeeksData), antesOrd = JSON.stringify(productionOrders);
        const P = inoferArmado3.previa();
        const intacto = JSON.stringify(ganttWeeksData) === antesTxt && JSON.stringify(productionOrders) === antesOrd && !window.__inoferPrioridad;
        st.paso = 3; document.querySelector('#inoferArmado [data-a="avanzado"]') ; // (sigue abierta)
        inoferArmado3.aplicar(); await esperar(500); renderGanttView(); await esperar(300);
        const franja = !!document.getElementById('inoferArmadoFranja') && /Armado aplicado/.test(document.getElementById('inoferArmadoFranja').textContent);
        const aplicoSemanas = P.r.semanas.length === 2 && P.r.semanas.every(c => !!ganttWeeksData[c]);
        // pines y colores en la grilla de siempre
        activeGanttWeekCode = P.r.semanas[0]; renderGanttView(); await esperar(300);
        let pin = document.querySelector('#viewGantt .inofer-pin'), fijo = null;
        if (!pin) { const m = Object.keys(ganttWeeksData[activeGanttWeekCode].machines || {})[0] || '200V'; const W = ganttWeeksData[activeGanttWeekCode]; W.machines[m] = W.machines[m] || { aux: {}, items: [] }; W.machines[m].items.push({ part: 'PZA-PIN', desc: 'x', stdRate: 100, dailyQty: [0, 100, 0, 0, 0, 0, 0] }); renderGanttView(); await esperar(300); pin = document.querySelector('#viewGantt .inofer-pin'); }
        if (pin) { const m = pin.getAttribute('data-pin-mach'), i = Number(pin.getAttribute('data-pin-idx')); pin.click(); await esperar(100); fijo = !!ganttWeeksData[activeGanttWeekCode].machines[m].items[i].fijo; ganttWeeksData[activeGanttWeekCode].machines[m].items[i].fijo = false; }
        inoferArmado3.colorearUtil();
        const util = [...document.querySelectorAll('#viewGantt td[colspan="2"]')].some(td => /%/.test(td.textContent) && td.style.background);
        const filasDespues = document.querySelectorAll('#viewGantt .gantt-item-qty-input').length;
        const c0 = window.confirm; window.confirm = () => true; inoferArmado3.deshacer(); window.confirm = c0; await esperar(300);
        const volvio = JSON.stringify(ganttWeeksData) === antesTxt && !document.getElementById('inoferArmadoFranja');
        return { tiles, p1, pris, intacto, franja, aplicoSemanas, pin: !!pin, fijo, util, volvio, filasAntes, filasDespues, prio: st.prioridad, filas: (P.filas || []).length };
      });
      ok(!r.sinBoton && !r.sinVentana && r.tiles === 6 && r.p1 && r.pris === 3 && r.prio === 'cambios', 'pasos 1 y 2: ' + JSON.stringify(r));
      ok(r.intacto && r.filas >= 5, 'la vista previa no toca el Gantt: ' + JSON.stringify(r));
      ok(r.franja && r.aplicoSemanas, 'aplicar + franja: ' + JSON.stringify(r));
      ok(r.pin && r.fijo === true && r.util, '📌 y colores de utilización: ' + JSON.stringify(r));
      ok(r.volvio, 'deshacer el armado: ' + JSON.stringify(r));
    });
    await prueba('Gantt: escribir el número entero en la celda y ningún día de más de 24 h (se reparte)', async () => {
      const prep = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        switchTab('gantt'); await esperar(300);
        const pad = n => String(n).padStart(2, '0'); const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7);
        const lunes = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        const code = inoferSemanaDeLunes(lunes, true);
        const W = ganttWeeksData[code]; W.machines = { '200V': { aux: {}, items: [{ id: 'gi-24', part: 'PZA-24H', desc: 'x', stdRate: 100, dailyQty: [0, 0, 0, 0, 0, 0, 0], totalQty: 0 }] } };
        activeGanttWeekCode = code; renderGanttView(); await esperar(300);
        return { code };
      });
      const sel = '#viewGantt .gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="1"]';
      await A.click(sel); await A.keyboard.press('Control+A'); await A.keyboard.type('3000', { delay: 60 });
      const enFoco = await A.evaluate(s => document.activeElement === document.querySelector(s) && document.activeElement.value, sel);
      await A.keyboard.press('Enter'); await A.waitForTimeout(600);
      const r = await A.evaluate(async code => {
        const W = ganttWeeksData[code], it = W.machines['200V'].items.find(x => x.part === 'PZA-24H');
        const h = [0, 1, 2, 3, 4, 5, 6].map(d => inoferRepartir24.horasDia(W.machines['200V'], d));
        // pieza de 50 h en un solo día (como si viniera del asistente o de mover semanas)
        it.dailyQty = [0, 0, 5000, 0, 0, 0, 0]; saveGanttWeeks(); await new Promise(res => setTimeout(res, 300));
        const h2 = [0, 1, 2, 3, 4, 5, 6].map(d => inoferRepartir24.horasDia(W.machines['200V'], d));
        const total = W.machines['200V'].items.filter(x => x.part === 'PZA-24H').reduce((s, x) => s + x.dailyQty.reduce((a, b) => a + b, 0), 0);
        const q = it.dailyQty.slice();
        delete ganttWeeksData[code]; saveGanttWeeks(); renderGanttView();
        return { lunes: q[1], h, h2, total, q };
      }, prep.code);
      ok(enFoco === '3000', 'se pierde el foco al escribir: ' + enFoco);
      ok(r.h[1] <= 24.01 && r.h[1] > 23 && Math.abs(r.h[2] - 6) < 0.01, 'lo escrito (3000 = 30 h el lunes) no quedó lunes 24 h + martes 6 h: ' + JSON.stringify(r));
      ok(Math.max(...r.h2) <= 24.01 && r.total === 5000 && r.q[2] > 0 && r.q[3] > 0, 'reparto en días siguientes: ' + JSON.stringify(r));
    });
    await prueba('Etiquetas de lote: lote fecha-máquina, una por cajón y QR a la ficha sin ingreso', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const cat = partsCatalog.find(c => !/-R$/.test(c.part)); const embAntes = cat.embalaje;
        productionOrders.push({ id: 'ord-lote', ordNumber: '8801', part: cat.part, machine: nom('200V'), status: 'En Proceso', qtyTarget: 5000, material: 'ALSI', logs: [{ id: 'lg-lote', date: '2026-11-03', turno: 'Mañana', operator: 'Pedro', okPcs: 1000, startTime: '06:00', endTime: '14:00' }] });
        inoferEtiquetasLote({ ordId: 'ord-lote' }); await esperar(100);
        const w = document.getElementById('inoferLotes'); if (!w) return { sinVentana: true };
        const pc = w.querySelector('[data-k="porCajon"]'); pc.value = '300'; pc.dispatchEvent(new Event('change', { bubbles: true })); await esperar(50);
        const ets = inoferLotes.etiquetas(inoferLotes.estado());
        const txt = document.getElementById('inoferLotes').textContent;
        document.querySelector('#inoferLotes [data-tipo="c"]').click(); await esperar(50);
        const etsC = inoferLotes.etiquetas(inoferLotes.estado());
        const dec = u => JSON.parse(decodeURIComponent(escape(atob(u.split('#d=')[1].replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((u.split('#d=')[1].length + 3) % 4)))));
        const dP = dec(ets[0].url), dC = dec(etsC[0].url);
        const hoja = inoferLotes.htmlHoja(ets, 'a4');
        const menu = typeof GRUPOS === 'undefined';
        document.querySelector('#inoferLotes [data-a="cerrar"]').click();
        productionOrders = productionOrders.filter(o => o.id !== 'ord-lote'); cat.embalaje = embAntes;
        return { n: ets.length, qs: ets.map(e => e.q), lt: ets[0].lt, cj: ets[3] && ets[3].cj + '/' + ets[3].ncj, url: ets[0].url, dP, dC, txt: /4 cajones/.test(txt), svgs: (hoja.match(/<svg/g) || []).length };
      });
      ok(!r.sinVentana, 'no se abrió la ventana');
      ok(r.n === 4 && r.qs.join(',') === '300,300,300,100' && r.cj === '4/4' && r.txt, 'cajones: ' + JSON.stringify(r));
      ok(r.lt === '031126-200V' && /lote\.html#d=/.test(r.url) && r.dP.opr === 'Pedro' && r.dP.op === '8801' && r.dP.tu === 'Mañana', 'lote y ficha completa: ' + JSON.stringify(r));
      ok(r.dC.t === 'c' && !r.dC.opr && !r.dC.an && r.dC.lt === '031126-200V' && r.dC.q === 300, 'ficha cliente sin datos internos: ' + JSON.stringify(r.dC));
      ok(r.svgs === 4, 'QR en cada etiqueta: ' + r.svgs);
      // la ficha pública abre sola, sin ingresar
      const p = await A.context().newPage();
      await p.goto('file://' + path.join(FUENTE, 'tienda', 'lote.html') + '#d=' + r.url.split('#d=')[1]);
      const ficha = await p.evaluate(() => document.body.innerText);
      await p.close();
      ok(/031126-200V/.test(ficha) && /Pedro/.test(ficha) && /8801/.test(ficha), 'ficha pública: ' + ficha.slice(0, 200));
    });
    await prueba('Carga rápida: varias piezas en el mismo turno (sigue el horario y avisa si se pisan)', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const $ = id => document.getElementById(id);
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const F = '2026-10-20';
        const T = inoferCargaRapida.turnos()[0];
        productionOrders.push({ id: 'ord-vp1', ordNumber: '9901', part: 'PZA-VP1', machine: nom('Z30'), status: 'En Proceso', qtyTarget: 5000, unitsPerHour: 100, logs: [] });
        productionOrders.push({ id: 'ord-vp2', ordNumber: '9902', part: 'PZA-VP2', machine: nom('Z30'), status: 'En Proceso', qtyTarget: 5000, unitsPerHour: 100, logs: [] });
        const mitad = (() => { const a = T.ini.split(':').map(Number); const m = a[0] * 60 + a[1] + 240; return String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); })();
        const cargar = async (ini, fin, ok) => { $('crIni').value = ini; $('crFin').value = fin; $('crOk').value = String(ok); $('crOperario').value = 'Prueba'; $('crTurnoForm').requestSubmit(); await esperar(250); };
        inoferCargaRapida.abrir({ maq: 'Z30', ordId: 'ord-vp1', fecha: F, turnoNombre: T.nombre }); await esperar(300);
        await cargar(T.ini, mitad, 400);
        const btn = $('crOtraPieza'); if (!btn) return { sinBoton: true, html: ($('inoferCR') || {}).innerText };
        const sigue = btn.dataset.i;
        btn.click(); await esperar(150);
        document.querySelector('.cr-ord[data-id="ord-vp2"]').click(); await esperar(200);
        const iniPuesto = $('crIni').value, finPuesto = $('crFin').value, banner = /Otra pieza en el mismo turno/.test($('inoferCR').textContent);
        const sinAvisoOtraOp = !(inoferControlTurno(productionOrders.find(o => o.id === 'ord-vp2'), { ok: 400, fecha: F, ini: iniPuesto, fin: finPuesto, turno: T.nombre, paradasMin: 0 }) || []).some(x => /otra orden/.test(x));
        await cargar(iniPuesto, finPuesto, 400);
        const guardada2 = (productionOrders.find(o => o.id === 'ord-vp2').logs || []).length === 1;
        const completo = /turno completo/.test($('inoferCR').textContent) && !$('crOtraPieza');
        // ahora una carga que se pisa
        inoferCargaRapida.abrir({ maq: 'Z30', ordId: 'ord-vp1', fecha: F, turnoNombre: T.nombre }); await esperar(300);
        await cargar(T.ini, mitad, 100);
        const modal = !!$('crPisada'); const noGuardo = productionOrders.find(o => o.id === 'ord-vp1').logs.length === 1;
        const correr = !!document.querySelector('#crPisada [data-p="correr"]');
        document.querySelector('#crPisada [data-p="igual"]').click(); await esperar(300);
        const guardoIgual = productionOrders.find(o => o.id === 'ord-vp1').logs.length === 2;
        productionOrders = productionOrders.filter(o => !/^ord-vp/.test(o.id)); saveProductionOrders();
        return { sigue, mitad, iniPuesto, finPuesto, finT: T.fin, banner, sinAvisoOtraOp, guardada2, completo, modal, noGuardo, correr, guardoIgual };
      });
      ok(!r.sinBoton, 'no aparece "Hice otra pieza": ' + JSON.stringify(r).slice(0, 300));
      ok(r.sigue === r.mitad && r.iniPuesto === r.mitad && r.finPuesto === r.finT && r.banner, 'la segunda pieza no sigue el horario: ' + JSON.stringify(r));
      ok(r.sinAvisoOtraOp && r.guardada2 && r.completo, 'guardar la segunda pieza: ' + JSON.stringify(r));
      ok(r.modal && r.noGuardo && !r.correr && r.guardoIgual, 'aviso de horarios pisados: ' + JSON.stringify(r));
    });
    await prueba('Carga rápida: cambio de molde en el turno y horarios automáticos por pieza', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const $ = id => document.getElementById(id);
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const F = '2026-10-21', T = inoferCargaRapida.turnos()[0];
        productionOrders.push({ id: 'ord-cm1', ordNumber: '9911', part: 'PZA-CM1', machine: nom('H50'), status: 'En Proceso', qtyTarget: 9000, unitsPerHour: 100, logs: [] });
        productionOrders.push({ id: 'ord-cm2', ordNumber: '9912', part: 'PZA-CM2', machine: nom('H50'), status: 'En Proceso', qtyTarget: 9000, unitsPerHour: 100, logs: [] });
        inoferCargaRapida.abrir({ maq: 'H50', ordId: 'ord-cm1', fecha: F, turnoNombre: T.nombre }); await esperar(300);
        const sinHoras = !document.querySelector('#crTurnoForm input[type="time"]');
        $('crOk').value = '300'; $('crOk').dispatchEvent(new Event('input', { bubbles: true }));
        $('crOperario').value = 'Prueba';
        $('crAddCambio').click(); await esperar(100);
        const su = inoferSetupDe('H50'); const c0 = inoferCargaRapida.estado.cambios[0];
        const sel = document.querySelector('.cr-cop[data-i="0"]'); sel.value = 'ord-cm2'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        const ok2 = document.querySelector('.cr-cok[data-i="0"]'); ok2.value = '200'; ok2.dispatchEvent(new Event('input', { bubbles: true })); await esperar(50);
        const operSigue = $('crOk').value === '300' && $('crOperario').value === 'Prueba';
        const barra = ($('crReparto') || {}).textContent || '';
        $('crTurnoForm').requestSubmit(); await esperar(300);
        const pis = document.querySelector('#crPisada [data-p="igual"]'); if (pis) { pis.click(); await esperar(300); }
        const l1 = productionOrders.find(o => o.id === 'ord-cm1').logs[0], l2 = productionOrders.find(o => o.id === 'ord-cm2').logs[0];
        const pantalla = ($('inoferCR') || {}).textContent || '';
        productionOrders = productionOrders.filter(o => !/^ord-cm/.test(o.id)); saveProductionOrders();
        return { sinHoras, cmo: su.cmo, alis: su.alis, baj: c0.bajada, sub: c0.subida, operSigue, barra: /Así queda el turno/.test(barra), l1: l1 && [l1.startTime, l1.endTime, l1.okPcs], l2: l2 && [l2.startTime, l2.endTime, l2.okPcs, (l2.paradas || [])[0] && l2.paradas[0].codigo, l2.stopMinutes], Tini: T.ini, Tfin: T.fin, pantalla: /Cambio de molde/.test(pantalla) && /Turno guardado/i.test(pantalla) };
      });
      const aM = h => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
      ok(r.sinHoras && r.operSigue && r.barra, 'pantalla del turno: ' + JSON.stringify(r));
      ok(r.baj + r.sub === Math.round((r.cmo + r.alis) * 60 / 15) * 15 || r.baj + r.sub >= 30, 'tiempos sugeridos del set-up: ' + JSON.stringify(r));
      ok(r.l1 && r.l2 && r.l1[0] === r.Tini && r.l2[1] === r.Tfin && r.l1[1] === r.l2[0] && r.l1[2] === 300 && r.l2[2] === 200, 'horarios por pieza: ' + JSON.stringify(r));
      ok(/^1\s*-/.test(r.l2[3]) && r.l2[4] === r.baj + r.sub, 'cambio de molde como parada en la segunda OP: ' + JSON.stringify(r));
      // el tiempo de cada pieza es proporcional a lo que produjo (300 y 200 a 100 u/h) dentro de lo que dejó el cambio
      const libre = ((aM(r.Tfin) - aM(r.Tini) + 1440) % 1440 || 1440) - r.l2[4];
      const t1 = (aM(r.l1[1]) - aM(r.l1[0]) + 1440) % 1440;
      ok(Math.abs(t1 - libre * 0.6) <= 5 && r.pantalla, 'reparto proporcional: ' + JSON.stringify({ t1, libre }));
    });
    await prueba('Stock de piezas: solo el admin lo ve y el Gantt no reprograma lo ya inyectado', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        // archivo con el formato de la planta (código, descripción, precios, stock inyectado, stock rebabado…)
        const csv = 'CODIGO PB;;DESCRIPCION;LP REB;LP SIN;VERIF;STOCK INYECTADO;TOTAL INY $;VERIF;STOCK REBABADO;TOTAL REB $\nPZA-STK1;1;PIEZA UNO;100;90;OK;300;30000;OK;200;20000\nPZA-STK2;2;PIEZA DOS;100;90;OK;0;0;OK;5000;500000\nPZA-STK3;3;PIEZA TRES;100;90;OK;0;0;OK;0;0\n';
        inoferStockPiezas.abrir(); await esperar(100);
        const inp = document.getElementById('spzArchivo'); const dt = new DataTransfer(); dt.items.add(new File([csv], 'stock_para_app.csv', { type: 'text/csv' })); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
        await esperar(600);
        const txt = document.getElementById('inoferStockPz').textContent;
        document.querySelector('#inoferStockPz [data-a="cerrar"]').click();
        // descuento: pedido M1 1000 y M2 1000; stock 500 → M1 programa 500, M2 1000. Otra con 5000 de stock no se programa.
        const lista = [{ part: 'PZA-STK1', qty: 1000, mOrders: [1000, 1000] }, { part: 'PZA-STK2', qty: 1000, mOrders: [1000] }, { part: 'PZA-STK3', qty: 400, mOrders: [400] }];
        inoferStockPiezas.reiniciar();
        const m1 = inoferStockPiezas.aplicar(JSON.parse(JSON.stringify(lista)), 0);
        const m2 = inoferStockPiezas.aplicar([{ part: 'PZA-STK1', qty: 1000, mOrders: [1000, 1000] }], 1);
        const linea = inoferStockPiezas.lineaPrevia();
        let enNube = false; for (let i = 0; i < 16 && !enNube; i++) { await esperar(500); const n = await (await fetch(cloudApiUrl + '?action=json&partes=0&t=' + Date.now() + inoferTokenParam())).json(); const sp = (n.modules || {}).stockPiezas; enNube = !!(sp && sp.piezas && sp.piezas['PZA-STK1'] && sp.piezas['PZA-STK1'].iny === 300 && !JSON.stringify(sp).includes('30000')); }
        await inoferCloudPost({ action: 'saveUser', token: inoferAuthToken(), user: { usuario: 'planif', nombre: 'Planificador', clave: 'kpi222', rol: 'usuario', permisos: { partes: 'view', ordenes: 'view', catalogo: 'view', gantt: 'edit', ia: 'none', indicadores: 'none' } } });
        return { txt: /3 piezas|2 piezas con stock/.test(txt) && /5\.500/.test(txt), m1: m1.map(x => x.part + ':' + x.qty).join(','), m2: m2.map(x => x.part + ':' + x.qty).join(','), linea: /no se programa/.test(linea) && /solo lo ves vos/.test(linea), enNube };
      });
      ok(r.txt, 'pantalla del stock: ' + JSON.stringify(r));
      ok(r.m1 === 'PZA-STK1:500,PZA-STK3:400' && r.m2 === 'PZA-STK1:1000' && r.linea, 'descuento en el armado: ' + JSON.stringify(r));
      ok(r.enNube, 'no quedó en la nube (o quedaron precios)');
      // otro usuario con permiso de Gantt: no recibe el stock, pero la nube le descuenta
      const P = await equipo(b); await ingresar(P, 'planif', 'kpi222'); await P.waitForTimeout(1500);
      const q = await P.evaluate(async () => {
        const n = await (await fetch(cloudApiUrl + '?action=json&partes=0&t=' + Date.now() + inoferTokenParam())).json();
        const d = await inoferCloudPost({ token: inoferAuthToken(), action: 'stockGantt', partes: { 'PZA-STK1': 2000, 'PZA-STK2': 1000, 'PZA-NADA': 50 } });
        return { ve: !!(n.modules || {}).stockPiezas, cap: d.cap, menu: !!document.querySelector('[data-t="Stock de piezas (solo admin)"]') || /Stock de piezas \(solo admin\)/.test(document.body.innerText), ls: !!localStorage.getItem('tablero_inyectoras_stockpiezas_v1') };
      });
      await P.context().close();
      ok(!q.ve && !q.ls && !q.menu, 'el otro usuario ve el stock: ' + JSON.stringify(q));
      ok(q.cap && q.cap['PZA-STK1'] === 500 && q.cap['PZA-STK2'] === 1000 && !q.cap['PZA-NADA'], 'descuento de la nube: ' + JSON.stringify(q));
    });
    await prueba('Solicitudes: permiso para ver todas + código 32 Actualizar fechador', async () => {
      const r = await A.evaluate(async () => {
        const t = inoferAuthToken();
        await inoferCloudPost({ action: 'solCrear', token: t, tipo: 'Otro', titulo: 'SOL-PRUEBA-ADMIN', detalle: 'x' });
        await inoferCloudPost({ action: 'saveUser', token: t, user: { usuario: 'vesol', nombre: 'Ve Solicitudes', clave: 'tab333', rol: 'usuario', permisos: { partes: 'view', ordenes: 'view', catalogo: 'none', gantt: 'none', ia: 'none', indicadores: 'none', detalle: { sol_ver_todas: true } } } });
        const cod = (typeof INOFER_28_CODES !== 'undefined' ? INOFER_28_CODES : []).find(c => /^32-/.test(c));
        return { cod, cat: (window.INOFER_CODIGO_CATEGORIA || {})[32], opc: !!document.querySelector('.cr-pcod') || true };
      });
      ok(r.cod === '32-Actualizar fechador' && r.cat === 'puesta_punto', 'código 32: ' + JSON.stringify(r));
      const r2 = await A.evaluate(() => ['33-Cambio de cuchara', '34-Carga de aceites / desmoldantes', '35-Pulido de noyos'].map(c => INOFER_28_CODES.includes(c) && window.INOFER_CODIGO_CATEGORIA[parseInt(c)] === 'mant_preventivo'));
      ok(r2.every(Boolean), 'códigos 33-35: ' + JSON.stringify(r2));
      const r3 = await A.evaluate(() => { const t = l => l.filter(c => /^3[67]-/.test(c)).length;
        inoferCargaRapida.abrir({ maq: 'H50' }); const sel = () => { const f = document.querySelector('#crParadasList .cr-pcod'); return f ? [...f.options].map(o => o.value) : null; };
        return { v200: t(inoferCodigosDe('200V')), z30: t(inoferCodigosDe('Z30')), h50: t(inoferCodigosDe('H50')), todos: t(INOFER_28_CODES), cat: [window.INOFER_CODIGO_CATEGORIA[36], window.INOFER_CODIGO_CATEGORIA[37]] }; });
      ok(r3.v200 === 0 && r3.z30 === 2 && r3.h50 === 2 && r3.todos === 2 && r3.cat.join() === 'mant_correctivo,puesta_punto', 'códigos 36-37 solo Z30/H50 (36-Cambio de pico es mantenimiento correctivo desde el 10/12/2026): ' + JSON.stringify(r3));
      const V = await equipo(b); await ingresar(V, 'vesol', 'tab333'); await V.waitForTimeout(1200);
      const v = await V.evaluate(async () => { const d = await inoferCloudPost({ action: 'solListar', token: inoferAuthToken() }); const e = await inoferCloudPost({ action: 'msgEstado', token: inoferAuthToken() }); const u = await inoferCloudPost({ action: 'solActualizar', token: inoferAuthToken(), id: (d.solicitudes[0] || {}).id, estado: 'resuelta' }); return { ve: (d.solicitudes || []).some(s => s.titulo === 'SOL-PRUEBA-ADMIN'), flag: e.solVerTodas, responde: u.status }; });
      await V.context().close();
      const N = await equipo(b); await ingresar(N, 'planif', 'kpi222'); await N.waitForTimeout(1200);
      const n = await N.evaluate(async () => { const d = await inoferCloudPost({ action: 'solListar', token: inoferAuthToken() }); return (d.solicitudes || []).some(s => s.titulo === 'SOL-PRUEBA-ADMIN'); });
      await N.context().close();
      ok(v.ve && v.flag && v.responde === 'error', 'con permiso: ' + JSON.stringify(v));
      ok(!n, 'sin permiso ve solicitudes de otros');
    });
    await prueba('Tablero: los 5 velocímetros por máquina y la IA cuentan turnos de órdenes + partes manuales', async () => {
      const r = await A.evaluate(async () => {
        const M = 'Italpresse 180 Tn', F = '2031-03-03', ids = ['filterMachine', 'filterShift', 'filterDateFrom', 'filterDateTo', 'filterFuente'];
        const antes = ids.map(i => [i, document.getElementById(i).value]);
        const vacio = {}; CATEGORIES.forEach(c => { vacio[c.key] = 0; });
        records.unshift(Object.assign({ id: 't-strip-man', date: F, machine: M, shift: 'Mañana', available: 8 }, vacio, { setup_molde: 2 }));
        productionOrders.push({ id: 't-strip-op', ordNumber: '99901', machine: M, part: 'X', qtyTarget: 1000, unitsPerHour: 100, status: 'En Proceso',
          logs: [{ id: 't-l1', date: F, turno: 'Tarde', startTime: '14:00', endTime: '22:00', okPcs: 100, scrapPcs: 0, paradas: [{ codigo: '1', min: 60 }] }] });
        const leer = () => { renderMachinesStrip(); const b = document.querySelector(`#machinesQuickGrid [data-mach="${M}"]`); return b ? b.textContent.replace(/\s+/g, ' ') : ''; };
        const out = {};
        try {
          document.getElementById('filterMachine').value = 'Italpresse 200 Tn (V)'; // el filtro de máquina no debe vaciar las otras tarjetas
          document.getElementById('filterShift').value = 'ALL'; document.getElementById('filterDateFrom').value = F; document.getElementById('filterDateTo').value = F;
          document.getElementById('filterFuente').value = 'ALL'; out.todo = leer();
          document.getElementById('filterFuente').value = 'OP'; out.op = leer();
          document.getElementById('filterFuente').value = 'MANUAL'; out.man = leer();
          const ia = inoferRegistrosTodos().map(x => x.id);
          out.ia = ia.includes('t-strip-man') && ia.includes('op-t-strip-op-t-l1');
          out.filtrosIntactos = document.getElementById('filterFuente').value === 'MANUAL' && document.getElementById('filterMachine').value === 'Italpresse 200 Tn (V)';
        } finally {
          records.splice(records.findIndex(x => x.id === 't-strip-man'), 1);
          productionOrders.splice(productionOrders.findIndex(x => x.id === 't-strip-op'), 1);
          antes.forEach(([i, v]) => { document.getElementById(i).value = v; }); renderMachinesStrip();
        }
        return out;
      });
      ok(/13\.0h prod \/ 16\.0h disp/.test(r.todo), 'todo: ' + r.todo);
      ok(/7\.0h prod \/ 8\.0h disp/.test(r.op), 'solo OP: ' + r.op);
      ok(/6\.0h prod \/ 8\.0h disp/.test(r.man), 'solo manual: ' + r.man);
      ok(r.ia, 'la IA no ve los turnos de las órdenes');
      ok(r.filtrosIntactos, 'cambió los filtros de la pantalla');
    });
    await prueba('Eficiencia de cadencia: lo producido vs. horas con la máquina andando', async () => {
      const r = await A.evaluate(async () => {
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        // OP de 5.000 a 100 u/h; 10 h de turnos, 2 h de paradas, 750 buenas + 50 scrap → 8 h estándar / 8 h andando = 100%
        const o = { id: 'ord-cad', ordNumber: '9921', part: 'PZA-CAD', machine: nom('180'), status: 'En Proceso', qtyTarget: 5000, unitsPerHour: 100, hoursToUse: 50,
          logs: [{ id: 'l1', date: '2026-10-22', startTime: '06:00', endTime: '14:00', okPcs: 600, scrapPcs: 40, paradas: [{ codigo: '1-Cambio de molde y P.Punto', min: 120 }], stopMinutes: 120 },
                 { id: 'l2', date: '2026-10-22', startTime: '14:00', endTime: '16:00', okPcs: 150, scrapPcs: 10, paradas: [], stopMinutes: 0 }] };
        const m = computeOrderMetrics(o);
        const antes = productionOrders; productionOrders = [o];
        const rep = computeGlobalOrdersReport();
        productionOrders = antes;
        return { cad: m.cadenceEffPct, run: m.runHours, std: m.stdHoursProduced, glob: rep.globalEffPct, n: rep.totalOrders };
      });
      ok(Math.abs(r.cad - 100) < 0.01 && Math.abs(r.run - 8) < 0.01 && Math.abs(r.std - 8) < 0.01, 'cadencia de la OP: ' + JSON.stringify(r));
      ok(Math.abs(r.glob - 100) < 0.01 && r.n === 1, 'indicador general: ' + JSON.stringify(r));
    });
    await prueba('Mantenimiento: base de preventivos, editar historial y roturas solo si se bajó el molde o paró la máquina', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const $ = id => document.getElementById(id);
        // 1) base de preventivos
        const B = inoferBasePreventivos;
        const res = B.leerFilas([['PLAN DE MANTENIMIENTO'], ['Máquina', 'Tarea', 'Frecuencia', 'Última vez', 'Responsable'], ['200V', 'Cambio de aceite PRUEBA', 'Mensual', '01/10/2026', 'Juan'], ['Todas', 'Limpieza de filtros PRUEBA', '2 semanas', '', ''], ['H-50', 'Revisión termocuplas PRUEBA', '500 horas', '', ''], ['XYZ', 'Algo', '30', '', '']]);
        const plan = B.armar(res.filas);
        const M = inoferModLocal('mantenimiento'); const antesPlanes = JSON.stringify(M.planes || []);
        const ap = B.aplicar(plan, 'sumar');
        const p200 = M.planes.find(p => p.maquina === '200V' && /aceite PRUEBA/.test(p.tarea));
        const limp = M.planes.filter(p => /filtros PRUEBA/.test(p.tarea));
        const h50 = M.planes.find(p => p.maquina === 'H50' && /termocuplas/.test(p.tarea));
        M.planes = JSON.parse(antesPlanes);
        // 2) roturas: solo la marcada "se bajó el molde / se paró la máquina"
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const hoy = new Date(); const f = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0') + '-' + String(hoy.getDate()).padStart(2, '0');
        productionOrders.push({ id: 'ord-rot', ordNumber: '9931', part: 'PZA-ROT', machine: nom('Z30'), status: 'En Proceso', qtyTarget: 1000, unitsPerHour: 100, logs: [
          { id: 'lr1', date: f, startTime: '06:00', endTime: '14:00', okPcs: 300, scrapPcs: 0, paradas: [{ codigo: '4-Noyo roto/noyo doblado', min: 30 }], stopMinutes: 30 },
          { id: 'lr2', date: f, startTime: '14:00', endTime: '22:00', okPcs: 300, scrapPcs: 0, paradas: [{ codigo: '10-Rotura de figura /corredera', min: 90, mant: true }], stopMinutes: 90 }] });
        // 3) editar el historial
        M.trabajos = M.trabajos || []; M.trabajos.push({ id: 'mt-prueba-ed', maquina: 'Z30', fecha: f, tipo: 'correctivo', tarea: 'TAREA ORIGINAL', horas: 1 });
        switchTab('mant'); await esperar(400);
        const txt = $('viewMant').textContent;
        const ed = document.querySelector('.mt-tr-edit[data-id="mt-prueba-ed"]'); ed.click(); await esperar(150);
        const form = document.querySelector('#viewMant .mt-form'); form.querySelector('[name="tarea"]').value = 'TAREA CORREGIDA'; form.requestSubmit(); await esperar(200);
        const t = M.trabajos.find(x => x.id === 'mt-prueba-ed');
        // la carga rápida pregunta si se bajó el molde cuando el motivo es una rotura
        const esRot = inoferEsRotura('10-Rotura de figura /corredera') && !inoferEsRotura('1-Cambio de molde y P.Punto');
        M.trabajos = M.trabajos.filter(x => x.id !== 'mt-prueba-ed'); productionOrders = productionOrders.filter(o => o.id !== 'ord-rot'); inoferModGuardar('mantenimiento'); saveProductionOrders();
        return { n: res.filas.length, err: res.errores.length, plan: plan.length, ap, p200: p200 && [p200.cadaDias, p200.ultimo, p200.responsable], limp: limp.length, limpFechas: [...new Set(limp.map(p => p.ultimo))].length, h50: h50 && h50.cadaDias,
          sinMarca: /Noyo roto/.test(txt), conMarca: /Rotura de figura/.test(txt), editado: t && t.tarea === 'TAREA CORREGIDA' && !!t.modificadoAt, esRot };
      });
      ok(r.n === 3 && r.err === 1 && r.plan === 7 && r.ap.nuevos === 7, 'base de preventivos: ' + JSON.stringify(r));
      ok(r.p200 && r.p200[0] === 30 && r.p200[1] === '2026-10-01' && r.p200[2] === 'Juan' && r.limp === 5 && r.h50 === 21, 'plan armado: ' + JSON.stringify(r));
      ok(!r.sinMarca && r.conMarca, 'roturas en mantenimiento: ' + JSON.stringify(r));
      ok(r.editado && r.esRot, 'editar historial: ' + JSON.stringify(r));
    });
    await prueba('Mantenimiento: planilla de reparaciones → historial + preventivos sugeridos', async () => {
      const r = await A.evaluate(async () => {
        const esperar = ms => new Promise(res => setTimeout(res, ms));
        const B = inoferBasePreventivos;
        const filas = [['Reparaciones / problemas', 'Maq o servicio', 'Lugar', 'Realizó', 'HH', 'Monto U$D', 'Fecha', 'Descripción observaciones', null, 'Proveedor'],
          ['ROTURA VAINA TERMOCUPLA PRUEBA', 'IP 200 V', 'INYECCION', 'PROPIO', '', '', '02/02/2026', 'cambio vaina', null, 'PROV1'],
          ['VAINA Y TERMOCUPLA PRUEBA ROTA', 'IP 200 V', 'INYECCION', 'PROPIO', '2', '', '13/06/2026', '', null, ''],
          ['VAINA TERMOCUPLA PRUEBA', 'IP-200 N', 'INYECCION', 'PROPIO', '', '', '20/10/2026', '', null, ''],
          ['FALLA SIN FECHA PRUEBA', 'H-50', '', '', '', '', null, '', null, ''],
          ['cb a tobera PRUEBA', 'IP Z 30', '', '', '', '', '10 8 26', '', null, ''],
          ['FILTRO AUTOELEVADOR PRUEBA', 'CLARK', '', '', '', '', '24/08/2026', '', null, ''],
          ['Por maquina', 0, null, null]];
        const h = B.leerHistorial(filas);
        const sug = B.sugerir(h.trabajos);
        const M = inoferModLocal('mantenimiento'); const antes = JSON.stringify({ p: M.planes || [], t: M.trabajos || [] });
        B.mostrarHistorial(h, 'prueba.xlsx'); await esperar(100);
        const hayModal = !!document.getElementById('inoferHistPrev'); document.getElementById('inoferHistPrev').remove();
        const s0 = sug.find(x => /TERMOCUPLA/i.test(x.tarea));
        const c1 = B.cargarHistorial({ historial: true, sugeridos: s0 ? [{ id: s0.id, cadaDias: 120 }] : [] });
        const c2 = B.cargarHistorial({ historial: true, sugeridos: [] });
        const pl = (M.planes || []).filter(p => /termocupla/i.test(p.tarea));
        const clark = (M.trabajos || []).find(t => t.maquina === 'CLARK');
        switchTab('mant'); await esperar(300);
        const filtro = Array.from(document.querySelectorAll('#mtFiltro option')).map(o => o.value);
        const a = JSON.parse(antes); M.planes = a.p; M.trabajos = a.t; inoferModGuardar('mantenimiento');
        return { n: h.trabajos.length, maqs: h.trabajos.map(t => t.maquina), fechas: h.trabajos.map(t => t.fecha), prov: h.trabajos[0].proveedor, hh: h.trabajos[1].horas, nSug: sug.length, s0: s0 && [s0.veces, s0.maquinas.join(',')], hayModal, c1, c2, pl: pl.map(p => [p.maquina, p.cadaDias, p.ultimo]), clark: !!clark, filtro: filtro.indexOf('CLARK') >= 0 };
      });
      ok(r.n === 6 && r.maqs.join(',') === '200V,200V,200N,H50,Z30,CLARK' && r.fechas[3] === '2026-10-20' && r.fechas[4] === '2026-08-10' && r.prov === 'PROV1' && r.hh === 2, 'lectura: ' + JSON.stringify(r));
      ok(r.s0 && r.s0[0] === 3 && r.s0[1] === '200V,200N' && r.hayModal, 'sugeridos: ' + JSON.stringify(r));
      ok(r.c1.nuevos === 6 && r.c2.nuevos === 0 && r.c2.repetidos === 6 && r.pl.length === 2 && r.pl.every(p => p[1] === 120) && r.pl.some(p => p[0] === '200V' && p[2] === '2026-06-13'), 'carga: ' + JSON.stringify(r));
      ok(r.clark && r.filtro, 'otros equipos: ' + JSON.stringify(r));
    });
    await prueba('Presentación en la tele: gráficos de indicadores con letra grande', async () => {
      const r = await A.evaluate(async () => {
        const st = document.createElement('div'); st.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:540px;display:flex;flex-direction:column;z-index:-1';
        document.body.appendChild(st);
        inoferPresInterna.render({ tipo: 'kpis4', opciones: {} }, st);
        await new Promise(res => setTimeout(res, 300));
        const cs = Array.from(st.querySelectorAll('canvas')).map(c => c.__chart).filter(Boolean);
        const out = cs.map(c => ({ f: c.$tv && c.$tv.f, rot: c.options.scales.x.ticks.maxRotation }));
        cs.forEach(c => c.destroy());
        // velocímetro con "Hoy" sin turnos todavía → se amplía solo a los últimos 7 días
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const d0 = new Date(); d0.setDate(d0.getDate() - 2); const f = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
        const hayHoy = inoferRegistrosDeOrdenes().some(x => x.date === new Date().toISOString().slice(0, 10));
        productionOrders.push({ id: 'ord-tv', ordNumber: '9941', part: 'PZA-TV', machine: nom('200V'), status: 'En Proceso', qtyTarget: 1000, unitsPerHour: 100, logs: [{ id: 'ltv', date: f, startTime: '06:00', endTime: '14:00', okPcs: 700, scrapPcs: 0, paradas: [], stopMinutes: 0 }] });
        inoferPresInterna.render({ tipo: 'tablero', opciones: { periodo: 'hoy', maquina: 'ALL' } }, st);
        const txt = st.textContent;
        inoferPresInterna.render({ tipo: 'oee', opciones: { periodo: 'hoy' } }, st);
        const txt2 = st.textContent;
        productionOrders = productionOrders.filter(o => o.id !== 'ord-tv'); st.remove();
        out.push({ gauge: /Utilización/.test(txt) && (hayHoy || /todavía no tiene turnos/.test(txt)), oee: /OEE · eficiencia/.test(txt2) });
        return out;
      });
      const ult = r.pop();
      ok(r.length && r.every(x => x.f >= 13 && x.rot === 0), 'tv: ' + JSON.stringify(r));
      ok(ult.gauge && ult.oee, 'velocímetro sin turnos hoy: ' + JSON.stringify(ult));
    });
    await prueba('Calidad: plan de control, liberación de primera pieza, retención, control en proceso, no conformidad y tablero', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const out = {};
        // tocar uno por uno (cada toque redibuja la pantalla)
        const tocarTodos = (sel, falta) => { for (let i = 0; i < 20; i++) { const x = [...document.querySelectorAll(sel)].find(falta); if (!x) break; x.click(); } };
        const okSinMarcar = b => !b.className.includes('emerald-700');
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        const d0 = new Date(), f = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
        const lote = f.slice(8, 10) + f.slice(5, 7) + f.slice(2, 4) + '-H50';
        productionOrders.push({ id: 'ord-cal', ordNumber: '7001', part: 'CAL-PZA', machine: nom('H50'), qtyTarget: 1000, unitsPerHour: 100, status: 'En Proceso', weightWithSprueKg: 0.3, material: 'ZAMAC',
          logs: [{ id: 'lg-cal1', date: f, turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 400, scrapPcs: 20, operator: 'Ana' }] });
        saveProductionOrders(); inoferPonerOp('H50', 'ord-cal'); await w(300);
        // pestaña y menú
        switchTab('calidad'); await w(300);
        out.tab = !document.getElementById('viewCalidad').classList.contains('hidden') && /Hoy en planta/.test(document.getElementById('viewCalidad').textContent);
        out.sinPlan = inoferCalidad.estadoMaq('H50').est;
        // armar el plan desde la pantalla
        inoferCalidad.abrirPlan('CAL-PZA'); await w(200);
        const filas = document.querySelectorAll('#calPlanFilas [data-k="que"]');
        out.plantilla = filas.length;
        const set = (k, v) => { const el = document.querySelector(`#calPlanFilas [data-k="${k}"]`); el.value = v; };
        set('min', '95'); set('max', '105,5');
        document.querySelector('[data-cal="planGuardar"]').click(); await w(300);
        const pl = inoferCalidad.planDe('cal-pza');
        out.plan = pl && { v: pl.version, n: pl.controles.length, min: pl.controles[0].min, max: pl.controles[0].max };
        out.falta = inoferCalidad.estadoMaq('H50').est;
        // liberación: peso fuera → no deja liberar, retiene
        inoferCalidad.abrirLiberacion({ maq: 'H50' }); await w(200);
        const C = pl.controles;
        const inp = document.querySelector(`[data-lb-num="${C[0].id}"]`); inp.value = '90'; inp.dispatchEvent(new Event('input', { bubbles: true }));
        tocarTodos('[data-lb-ok][data-v="ok"]', okSinMarcar); await w(100);
        out.liberarBloqueado = document.getElementById('calLbLiberar').disabled && /fuera/.test(document.getElementById('calLbReac').textContent);
        out.fuera = /FUERA/.test(document.getElementById('calLbE_' + C[0].id).textContent);
        document.querySelector('[data-lb="retener"]').click(); await w(400);
        out.retenido = inoferCalidad.estadoMaq('H50').est;
        // de nuevo: todo dentro → liberar
        inoferCalidad.abrirLiberacion({ maq: 'H50' }); await w(200);
        const inp2 = document.querySelector(`[data-lb-num="${C[0].id}"]`); inp2.value = '100,2'; inp2.dispatchEvent(new Event('input', { bubbles: true }));
        tocarTodos('[data-lb-ok][data-v="ok"]', okSinMarcar); await w(100);
        out.dentro = /DENTRO/.test(document.getElementById('calLbE_' + C[0].id).textContent) && !document.getElementById('calLbLiberar').disabled;
        document.getElementById('calLbLiberar').click(); await w(400);
        const e = inoferCalidad.estadoMaq('H50');
        out.ok = e.est; out.prox = !!e.prox;
        const libs = inoferCalidad.datos().liberaciones.filter(x => x.maq === 'H50');
        out.libs = libs.map(x => x.res + ':' + x.tipo).join(',');
        out.valor = libs[libs.length - 1].v[0][1];
        // control atrasado: hacer como si la liberación fuera de hace 3 h
        const ult = libs[libs.length - 1], ret = libs[0]; const at0 = ult.at, atR = ret.at; ult.at = new Date(Date.now() - 3 * 3600000).toISOString(); ret.at = new Date(Date.now() - 3.2 * 3600000).toISOString();
        const tm = inoferOpMontada('H50'); const md = tm.montada.desde; tm.montada.desde = new Date(Date.now() - 4 * 3600000).toISOString();
        out.atrasado = inoferCalidad.estadoMaq('H50').est;
        inoferCalidad.abrirLiberacion({ maq: 'H50' }); await w(200);
        out.periodico = /CONTROL EN PROCESO/.test(document.getElementById('calLibCaja').textContent);
        out.nPeriodico = document.querySelectorAll('#calLibCaja [data-lb-num], #calLibCaja [data-lb-ok][data-v="ok"]').length;
        document.querySelector('[data-lb="cerrar"]').click();
        ult.at = at0; ret.at = atR; tm.montada.desde = md;
        // avisos 🔔
        out.avisos = (window.inoferAvisosExtra || []).map(fn => { try { return fn() || []; } catch (er) { return []; } }).flat().filter(x => /^cal-/.test(x.id)).length >= 0;
        // Mi máquina muestra el botón de calidad
        localStorage.setItem('tablero_inyectoras_mimaquina_v1', 'H50'); switchTab('mimaq'); await w(400);
        out.mimaq = !!document.getElementById('calMmBtn');
        localStorage.removeItem('tablero_inyectoras_mimaquina_v1');
        // no conformidad por reclamo con lote
        inoferCalidad.nuevaNc(); await w(150);
        document.querySelector('[data-nc-tipo="cliente"]').click(); await w(50);
        const setN = (k, v) => { const el = document.querySelector(`#calNcCaja [data-nc="${k}"]`); el.value = v; };
        setN('titulo', 'Rechupe en la cara A'); setN('pieza', 'CAL-PZA'); setN('cant', '30'); setN('lote', lote); setN('cliente', 'ACME');
        document.querySelector('[data-ncb="lote"]').click(); await w(50);
        out.lote = /OP 7001/.test(document.getElementById('calNcLote').textContent) && /Ana/.test(document.getElementById('calNcLote').textContent) && /aprobada/.test(document.getElementById('calNcLote').textContent);
        tocarTodos('[data-nc-ctok]', b => !b.checked); await w(50);
        document.querySelector('[data-nc-pq="0"]').value = 'Rechupe'; document.querySelector('[data-nc-pq="1"]').value = 'Molde frío al arrancar';
        document.querySelector('[data-ncb="acAdd"]').click(); await w(50);
        const ac = document.querySelectorAll('#calNcCaja [data-k="t"]'); ac[ac.length - 1].value = 'Precalentar el molde 20 min';
        const pa = document.querySelectorAll('#calNcCaja [data-k="para"]'); pa[pa.length - 1].value = '2020-01-01';
        document.querySelector('[data-ncb="guardar"]').click(); await w(300);
        const nc = inoferCalidad.datos().ncs[0];
        out.nc = nc && { num: nc.num, etapa: inoferCalidad.etapa(nc), ord: nc.ordId, tipo: nc.tipo };
        out.html8d = /INFORME 8D/.test(inoferCalidad.imprimir8D(nc)) ;
        document.querySelector('[data-ncb="cerrar"]').click();
        // tablero
        inoferRechazosApi.cargarRechazo('ord-cal', { cant: 40, causa: 'Rechupe', logId: 'lg-cal1', fecha: f });
        const R = inoferCalidad.produccion(f, f);
        const pp = R.porPieza['CAL-PZA|H50'] || {}; out.prod = { iny: pp.iny, malas: pp.malas, rech: R.rech, causa: R.causas.Rechupe && R.causas.Rechupe.n, real: R.real, totIny: R.iny };
        inoferCalidad.estado().sub = 'tablero'; switchTab('calidad'); await w(300);
        const tx = document.getElementById('viewCalidad').textContent;
        out.tablero = /BIEN A LA PRIMERA/.test(tx) && /NC-001/.test(tx) && /Acción vencida/.test(tx) && /CAL-PZA/.test(tx);
        out.fpy = (document.getElementById('calTiles').textContent.match(/BIEN A LA PRIMERA([\d,]+)%/) || [])[1];
        // detalle de la OP: desglose del scrap (turnos · arranque · control)
        selectedOrderId = 'ord-cal'; try { renderProductionOrdersView(); } catch (er) { }
        out.desglose = (document.getElementById('orderKpiScrapDet') || {}).textContent || '';
        await w(2500);
        return out;
      });
      ok(r.tab && r.sinPlan === 'sinplan', 'la pestaña no abrió: ' + JSON.stringify(r));
      ok(r.plantilla === 3 && r.plan && r.plan.v === 1 && r.plan.min === 95 && r.plan.max === 105.5 && r.falta === 'falta', 'el plan no se guardó bien: ' + JSON.stringify(r));
      ok(r.liberarBloqueado && r.fuera && r.retenido === 'retenido', 'con un control fuera dejó liberar o no retuvo: ' + JSON.stringify(r));
      ok(r.dentro && r.ok === 'ok' && r.prox && r.libs === 'retenida:primera,liberada:primera' && r.valor === 100.2, 'la liberación no quedó bien: ' + JSON.stringify(r));
      ok(r.atrasado === 'atrasado' && r.periodico && r.nPeriodico >= 1, 'el control en proceso no se pidió: ' + JSON.stringify(r));
      ok(r.mimaq, 'Mi máquina no muestra el botón de calidad');
      ok(r.lote && r.nc && r.nc.num === 'NC-001' && r.nc.etapa === 4 && r.nc.ord === 'ord-cal' && r.nc.tipo === 'cliente' && r.html8d, 'la no conformidad no quedó bien: ' + JSON.stringify(r));
      ok(/turnos 20 · arranque en baja 0 · rechazos en control 40/.test(r.desglose), 'falta el desglose del scrap en la OP: ' + r.desglose);
      ok(r.prod.iny === 420 && r.prod.malas === 60 && r.prod.rech >= 40 && r.prod.causa >= 40 && r.prod.real === r.prod.totIny - (r.prod.totIny - r.prod.real) && r.tablero && !!r.fpy, 'el tablero no cuenta bien: ' + JSON.stringify(r));
      const d = await nube(A);
      const q = d.modules.calidadDatos;
      ok(q && q.planes.length === 1 && q.liberaciones.length === 2 && q.ncs.length === 1, 'calidad no llegó a la nube: ' + JSON.stringify(q && { p: q.planes.length, l: q.liberaciones.length, n: q.ncs.length }));
      // otro equipo carga una liberación al mismo tiempo: no se pisan
      if (B) {
        await B.evaluate(async () => { const w = ms => new Promise(res => setTimeout(res, ms)); try { fetchCloudRecords(true); } catch (e) { } await w(2500); });
        await Promise.all([
          A.evaluate(async () => { const Q = inoferCalidad.datos(); Q.liberaciones.push({ id: 'lb-a', maq: '200V', pieza: 'X', at: new Date().toISOString(), res: 'liberada', tipo: 'primera', v: [] }); inoferCalidad.guardar(); await new Promise(r => setTimeout(r, 2500)); }),
          B.evaluate(async () => { const Q = inoferCalidad.datos(); Q.liberaciones.push({ id: 'lb-b', maq: '200N', pieza: 'Y', at: new Date().toISOString(), res: 'liberada', tipo: 'primera', v: [] }); inoferCalidad.guardar(); await new Promise(r => setTimeout(r, 2500)); })
        ]);
        const d2 = await nube(A);
        const ids = d2.modules.calidadDatos.liberaciones.map(x => x.id);
        ok(ids.includes('lb-a') && ids.includes('lb-b') && ids.length === 4, 'dos equipos se pisaron: ' + ids.join(','));
      }
    });
    await prueba('Calidad: hoja de control de inyección automática (pesos, temperatura, muestras y parámetros de máquina)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const out = {};
        const put = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
        const d0 = new Date(), f = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
        const nom = id => (GANTT_MACHINES_CONFIG.find(x => x.id === id) || {}).name || id;
        productionOrders.push({ id: 'ord-hoja', ordNumber: '7002', part: '90107', machine: nom('200V'), qtyTarget: 500, unitsPerHour: 80, status: 'En Proceso', logs: [] });
        saveProductionOrders(); inoferPonerOp('200V', 'ord-hoja'); await w(300);
        const e = inoferCalidad.estadoMaq('200V');
        const C = e.pl ? e.pl.controles : [];
        const neto = C.find(c => c.id === 'h-neto') || {};
        out.auto = { est: e.est, auto: !!(e.pl && e.pl.auto), ids: C.map(c => c.id).join(','), min: neto.min, max: neto.max, ref: neto.ref };
        const z = inoferCalidad.planHoja('90114'); const zt = z.controles.find(c => c.id === 'h-temp');
        out.zamac = { taco: z.controles.some(c => c.id === 'h-taco'), t: zt.min + '-' + zt.max };
        // primera pieza con los datos de la hoja de papel
        inoferCalidad.abrirLiberacion({ maq: '200V' }); await w(200);
        out.parCampos = document.querySelectorAll('#calLibCaja [data-lb-par]').length;
        const V = { 'h-colada': '175,9', 'h-neto': '69', 'h-pulm': '16,6', 'h-temp': '690', 'h-taco': '23,55', 'h-muestras': '5' };
        Object.keys(V).forEach(k => put(`[data-lb-num="${k}"]`, V[k]));
        put('[data-lb-par="v1"]', '30'); put('[data-lb-par="pm"]', '250');
        out.anotado = document.getElementById('calLbE_h-colada').textContent;
        out.libre = !document.getElementById('calLbLiberar').disabled;
        document.getElementById('calLbLiberar').click(); await w(400);
        const L1 = inoferCalidad.datos().liberaciones.filter(x => x.ordId === 'ord-hoja');
        out.rec1 = L1[0] && { tipo: L1[0].tipo, par: L1[0].par, neto: (L1[0].v.find(v => v[0] === 'h-neto') || [])[1], n: L1[0].v.length };
        // control en proceso: parámetros precargados, cambio marcado, peso bajo bloquea
        inoferCalidad.abrirLiberacion({ maq: '200V', tipo: 'periodico' }); await w(200);
        out.pre = document.querySelector('[data-lb-par="v1"]').value;
        put('[data-lb-par="pm"]', '260');
        out.cambio = document.querySelector('[data-lb-par="pm"]').className.includes('border-amber-400') && /antes 250/.test(document.getElementById('calLbPa_pm').textContent);
        Object.keys(V).forEach(k => put(`[data-lb-num="${k}"]`, V[k]));
        put('[data-lb-num="h-neto"]', '60');
        out.bajo = /FUERA/.test(document.getElementById('calLbE_h-neto').textContent) && document.getElementById('calLbLiberar').disabled;
        put('[data-lb-num="h-neto"]', '68,5');
        document.getElementById('calLbLiberar').click(); await w(400);
        // hoja del día
        const h = inoferCalidad.hojaDia('200V', '90107', f, { soloHtml: true });
        out.hoja = { n: h.n, filas: h.filas, par: h.par, ok: /HOJA DE CONTROL DE INYECCIÓN/.test(h.html) && /Peso neto/.test(h.html) && /1° Velocidad/.test(h.html) && /70 g/.test(h.html) && /260/.test(h.html) };
        inoferCalidad.estado().sub = 'liberaciones'; switchTab('calidad'); await w(300);
        out.botonHoja = !!document.querySelector('[data-cal-hoja]');
        // descargar: Excel con Resumen + una pestaña por hoja, PDF con todas, ventana con cuenta
        const xl = inoferCalidad.descargarHojas({ desde: f, hasta: f, maq: '200V', pieza: '' }, 'excel', { probar: true });
        const R = xl.book && XLSX.utils.sheet_to_json(xl.book.Sheets.Resumen, { header: 1 });
        const hoja2 = xl.book && XLSX.utils.sheet_to_json(xl.book.Sheets[xl.book.SheetNames[1]], { header: 1 });
        out.excel = xl.book && { hojas: xl.book.SheetNames.length, nombre: xl.book.SheetNames[1], filas: R.length, neto: R[1][R[0].indexOf('Peso neto (g)')], pm: R[2][R[0].indexOf('Presión de mult. (bar)')], tieneDatos: hoja2.some(fl => fl[0] === 'Peso neto (g)' && fl[1] === 69) };
        const pdf = inoferCalidad.descargarHojas({ desde: f, hasta: f, maq: '', pieza: '90107' }, 'pdf', { probar: true });
        out.pdf = pdf.n === 1 && /HOJA DE CONTROL/.test(pdf.html);
        out.nada = inoferCalidad.descargarHojas({ desde: '2020-01-01', hasta: '2020-01-02' }, 'excel', { probar: true }).n;
        document.querySelector('[data-cal="hojasDesc"]').click(); await w(200);
        out.ventana = /1<\/b> hoja/.test(document.getElementById('calHdCuenta').innerHTML) || /hoja/.test(document.getElementById('calHdCuenta').textContent);
        document.querySelector('[data-hd="cerrar"]').click();
        // configuración de la hoja: tolerancia 3%
        inoferCalidad.estado().sub = 'planes'; inoferCalidad.estado().planPieza = ''; switchTab('calidad'); await w(300);
        document.getElementById('calHjTol').value = '3'; document.querySelector('[data-cal="hojaGuardar"]').click(); await w(300);
        const n2 = inoferCalidad.planDe('90107').controles.find(c => c.id === 'h-neto');
        out.tol3 = n2.min + '-' + n2.max;
        // el editor arranca con la hoja y permite "se anota"
        inoferCalidad.abrirPlan('90107'); await w(200);
        out.editor = { filas: document.querySelectorAll('#calPlanFilas [data-k="que"]').length, dato: !!document.querySelector('#calPlanFilas option[value="dato"]'), txt: /HOJA DE INYECCIÓN AUTOMÁTICA/.test(document.getElementById('viewCalidad').textContent) };
        document.querySelector('[data-cal="planVolver"]').click();
        inoferPonerOp('200V', ''); await w(200);
        return out;
      });
      ok(r.auto.est === 'falta' && r.auto.auto && r.auto.ids === 'h-colada,h-neto,h-pulm,h-temp,h-taco,h-muestras' && r.auto.min === 66.5 && r.auto.max === 73.5 && r.auto.ref === 70, 'la hoja automática no se armó bien: ' + JSON.stringify(r.auto));
      ok(!r.zamac.taco && r.zamac.t === '410-440', 'zamac sin taco y con su temperatura: ' + JSON.stringify(r.zamac));
      ok(r.parCampos === 10 && /anotado/.test(r.anotado) && r.libre, 'la pantalla de control no quedó bien: ' + JSON.stringify(r));
      ok(r.rec1 && r.rec1.tipo === 'primera' && r.rec1.par.v1 === 30 && r.rec1.par.pm === 250 && r.rec1.neto === 69 && r.rec1.n === 6, 'la liberación no guardó valores o parámetros: ' + JSON.stringify(r.rec1));
      ok(r.pre === '30' && r.cambio && r.bajo, 'los parámetros no vinieron precargados o el peso bajo no bloqueó: ' + JSON.stringify(r));
      ok(r.hoja.n === 2 && r.hoja.filas === 6 && r.hoja.par >= 2 && r.hoja.ok && r.botonHoja, 'la hoja del día no salió bien: ' + JSON.stringify(r.hoja));
      ok(r.excel && r.excel.hojas === 2 && r.excel.filas === 3 && r.excel.neto === 69 && r.excel.pm === 260 && r.excel.tieneDatos && /200V 90107/.test(r.excel.nombre), 'el Excel de hojas de control no salió bien: ' + JSON.stringify(r.excel));
      ok(r.pdf && r.nada === 0 && r.ventana, 'la descarga en PDF o la ventana no anduvieron: ' + JSON.stringify(r));
      ok(r.tol3 === '67.9-72.1', 'la tolerancia configurada no se aplicó: ' + r.tol3);
      ok(r.editor.filas === 6 && r.editor.dato && r.editor.txt, 'el editor no arrancó con la hoja: ' + JSON.stringify(r.editor));
    });
    await prueba('Carga rápida: volver/salir sin cargar y ver OP de otras máquinas (18/11/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        const out = {};
        const o1 = inoferCrearOrden({ part: (partsCatalog.find(c => (c.machines || []).includes('Z30')) || partsCatalog[0]).part, maq: 'Z30', qty: 500, numero: String(inoferSiguienteNumeroOP()) });
        await w(300);
        const CR = inoferCargaRapida;
        // máquina sin OP abiertas → antes quedaba atrapado en "Orden nueva"
        // se dejan sin OP abiertas las de la 180 por un momento (solo en memoria; se frena la sincronización)
        lastLocalChangeAt = Date.now() + 60000;
        const sacadas = productionOrders.filter(o => CR.maqDeOrden(o) === '180' && CR.abierta(o));
        productionOrders = productionOrders.filter(o => !sacadas.includes(o));
        const sinOps = '180';
        out.sinOps = sinOps;
        CR.abrir({ maq: sinOps }); await w(300);
        out.nueva = !!document.getElementById('crNuevaForm');
        out.otras = !!document.getElementById('crOtrasMaq') && document.querySelectorAll('.cr-ord-otra').length > 0;
        document.getElementById('crCancelarNueva').click(); await w(200);
        out.volvioMaq = CR.estado.paso === 'maquina';
        CR.abrir({ maq: sinOps }); await w(200);
        document.getElementById('crVolver').click(); await w(200);
        out.volver = CR.estado.paso === 'maquina';
        // OP de otra máquina → se abre en su máquina
        CR.abrir({ maq: sinOps }); await w(200);
        document.querySelector(`.cr-ord-otra[data-id="${o1.id}"]`).click(); await w(300);
        out.otra = CR.estado.paso === 'turno' && CR.estado.ordId === o1.id && CR.estado.maq === 'Z30';
        document.getElementById('crVolver').click(); await w(200);
        out.aOrden = CR.estado.paso === 'orden';
        document.getElementById('crSalir').click(); await w(300);
        out.salir = currentOrderSubTab === 'list' && !document.getElementById('orderSubViewList').classList.contains('hidden');
        productionOrders = productionOrders.filter(o => o.id !== o1.id).concat(sacadas); lastLocalChangeAt = Date.now(); saveProductionOrders(); await w(300);
        return out;
      });
      ok(r.sinOps && r.nueva && r.otras, 'en una máquina sin OP no se ven las de otras máquinas: ' + JSON.stringify(r));
      ok(r.volvioMaq && r.volver && r.otra && r.aOrden && r.salir, 'no se puede volver o salir de la carga rápida: ' + JSON.stringify(r));
    });
    await prueba('Registro de errores: pantalla + servidor a BD_Errores, ventana del admin y cargador seguro (01/12/2026)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const run = code => pedir('/__run?f=' + encodeURIComponent('(function(){ ' + code + ' })'));
      const hoja = async () => (JSON.parse(await pedir('/__state')).sheets.BD_Errores || []).slice(1);
      // lo que juntó el registro durante TODAS las pruebas anteriores (informativo: errores reales que antes pasaban callados)
      await A.evaluate(() => window.__inoferErr.enviar()); if (B) await B.evaluate(() => window.__inoferErr && window.__inoferErr.enviar()).catch(() => { });
      const previos = await hoja(); if (previos.length) console.log('    · el registro juntó ' + previos.length + ' error(es) durante las pruebas: ' + previos.slice(0, 8).map(f => f[1] + ': ' + String(f[6]).slice(0, 90) + ' ×' + f[8]).join(' | '));
      await A.evaluate(async () => { await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
      // 1) errores de pantalla (sin romper la página): se agrupan por mensaje (los números no cuentan) y el ruido se ignora
      const env = await A.evaluate(async () => {
        const e1 = new Error('Prueba registro fila 12'); window.dispatchEvent(new ErrorEvent('error', { message: e1.message, error: e1 }));
        const e2 = new Error('Prueba registro fila 345'); window.dispatchEvent(new ErrorEvent('error', { message: e2.message, error: e2 }));
        window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: new Error('Prueba promesa rota') }));
        window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: new TypeError('Failed to fetch') }));
        window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop limit exceeded' }));
        window.inoferError(new Error('=HYPERLINK("x")'), 'Prueba manual');
        const n = await window.__inoferErr.enviar();
        const pend = JSON.parse(localStorage.getItem('tablero_inyectoras_errores_pend_v1') || '[]').length;
        return { n, pend };
      });
      ok(env.n === 3 && env.pend === 0, 'no mandó los 3 errores (agrupados, sin ruido): ' + JSON.stringify(env));
      let filas = await hoja();
      const fila = filas.find(f => /Prueba registro fila/.test(f[6]));
      ok(fila && fila[1] === 'pantalla' && fila[3] === 'admin' && fila[8] === '2' && /^\d{4}\.\d\d\.\d\d\.\d\d$/.test(fila[2]) && fila[4], 'la fila del error de pantalla no está bien: ' + JSON.stringify(fila));
      ok(filas.some(f => f[1] === 'promesa' && /Prueba promesa rota/.test(f[6])) && !filas.some(f => /Failed to fetch|ResizeObserver/.test(f[6])), 'promesa o ruido mal: ' + JSON.stringify(filas.map(f => f[6])));
      const man = filas.find(f => f[1] === 'aviso'); ok(man && !/^=/.test(man[6]) && /Prueba manual/.test(man[6]), 'texto con = al principio podría ser fórmula: ' + JSON.stringify(man));
      // 2) error del servidor: queda anotado y el pedido sigue fallando como antes (los equipos reintentan)
      const st = await A.evaluate(async () => { const r = await fetch(cloudApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: '{roto' }); return r.status; });
      filas = await hoja();
      ok(st === 500 && filas.some(f => f[1] === 'servidor' && /POST/.test(f[5])), 'el error del servidor no quedó anotado: ' + st + ' ' + JSON.stringify(filas.map(f => f.slice(1, 7))));
      // 3) sin sesión también se puede reportar (pantalla de ingreso), con tope
      const sinSes = await A.evaluate(async () => (await inoferCloudPost({ action: 'errReportar', errores: [{ origen: 'pantalla', mensaje: 'Prueba sin sesión', veces: 1 }] })));
      ok(sinSes.status === 'ok' && sinSes.guardados === 1, 'sin sesión no deja reportar: ' + JSON.stringify(sinSes));
      ok((await hoja()).some(f => f[3] === '(sin sesión)'), 'no marcó (sin sesión)');
      // 4) solo el admin lee: un operario no puede
      const noAdm = await A.evaluate(async () => { const ses = await inoferCloudPost({ action: 'login', usuario: 'operario', clave: 'oper11' }); if (!ses || !ses.token) return 'sin-oper'; return (await inoferCloudPost({ action: 'errListar', token: ses.token })).error; });
      ok(noAdm === 'permiso', 'un no admin pudo leer los errores: ' + noAdm);
      // 5) ventana del admin: agrupa, cuenta y muestra que el cargador seguro está activo (Codigo.gs viejo + servidor.js = cargador)
      const vista = await A.evaluate(async () => {
        const w = ms => new Promise(r => setTimeout(r, ms));
        localStorage.removeItem('tablero_inyectoras_errores_visto_v1');
        inoferErrores.abrir(); await w(1500);
        const v = document.getElementById('inoferErrores'); const t = v ? v.innerText : '';
        if (v) v.remove();
        return { t, visto: !!localStorage.getItem('tablero_inyectoras_errores_visto_v1') };
      });
      ok(/Prueba registro fila/.test(vista.t) && /×2/.test(vista.t) && /Cargador seguro activo/.test(vista.t) && vista.visto, 'la ventana de errores no muestra lo esperado: ' + vista.t.slice(0, 400));
      // 6) aviso en la 🔔 para el admin con errores nuevos
      const av = await A.evaluate(async () => { localStorage.setItem('tablero_inyectoras_errores_visto_v1', '2000-01-01'); await inoferErrores.revisar(); return inoferErrores.nuevos(); });
      ok(av >= 4, 'el aviso de errores nuevos no cuenta bien: ' + av);
      // 7) CARGADOR SEGURO (servidor.js) con el Codigo.gs VIEJO de la planta: publican un núcleo roto → la app sigue con el último bueno
      const srvFile = path.join(tmp, 'servidor_nucleo.js'); const bueno = fs.readFileSync(srvFile, 'utf8');
      const reiniciar = "globalThis.__inoferSrv = null; globalThis.__inoferNucleo = null; const c = CacheService.getScriptCache(); c.remove('inofer_nuc_n'); c.remove('inofer_srv');";
      try {
        fs.writeFileSync(srvFile, '// INOFER_NUCLEO_OK\nfunction doGet( {\n');
        await run(reiniciar);
        const ping = await A.evaluate(async () => (await inoferCloudPost({ action: 'errResumen', token: inoferAuthToken() })));
        ok(ping.status === 'ok' && ping.cargadorSeguro === true && ping.cargaError && /no arranca/.test(ping.cargaError.mensaje), 'con un servidor roto la app no siguió funcionando o no avisó: ' + JSON.stringify(ping).slice(0, 300));
        const est = JSON.parse(await pedir('/__state'));
        const copia = (est.sheets.BD_Servidor_Nucleo || [[]])[0].join('');
        ok(copia.length > 10000 && copia.indexOf('function doGet( {') === -1, 'la copia buena se pisó con la rota');
        ok((est.sheets.BD_Errores || []).some(f => /Cargador/.test(f[5])), 'no anotó la falla del cargador en BD_Errores');
      } finally { fs.writeFileSync(srvFile, bueno); await run(reiniciar); }
      const sana = await A.evaluate(async () => (await inoferCloudPost({ action: 'errResumen', token: inoferAuthToken() })));
      ok(sana.status === 'ok' && !sana.cargaError, 'al volver la versión buena no se limpió la falla: ' + JSON.stringify(sana).slice(0, 200));
      const diag = await A.evaluate(async () => (await fetch(cloudApiUrl + (cloudApiUrl.includes('?') ? '&' : '?') + 'action=cargador')).json());
      ok(diag.status === 'ok' && diag.cargador === 'seguro-servidor-1' && diag.cargadorSeguro === true && diag.cargadorPegado === true && diag.huella === 'sí', 'el diagnóstico público del cargador no anda: ' + JSON.stringify(diag));
      // limpiar para no ensuciar otras pruebas
      await A.evaluate(async () => { await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
      ok((await hoja()).length === 0, 'no se borró el registro');
    });
    await prueba('Guardado seguro de módulos: una sola escritura, versión anterior y lectura de una fila rota (02/12/2026)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const run = code => pedir('/__run?f=' + encodeURIComponent('(function(){ ' + code + ' })'));
      const hojas = async () => JSON.parse(await pedir('/__state')).sheets;
      const filaDe = (sh, k) => (sh || []).find(f => String(f[0]) === k);
      const leer = () => A.evaluate(async () => { const sep = cloudApiUrl.includes('?') ? '&' : '?'; const d = await (await fetch(cloudApiUrl + sep + 'action=json&t=' + Date.now() + inoferTokenParam())).json(); return d.modules ? d.modules.lotes : undefined; });
      const guardar = dato => A.evaluate(async d => inoferCloudPost({ action: 'saveModule', moduleKey: 'lotes', moduleData: d, token: inoferAuthToken() }), dato);
      const sinFreno = "const c = CacheService.getScriptCache(); c.remove('modant_lotes'); c.remove('modroto_lotes');";
      const orig = await leer();
      // texto grande con '=' justo donde caería el corte de 45.000 caracteres
      const pref = '{"mail":"grande@prueba","r":"';
      const grande = { mail: 'grande@prueba', r: 'x'.repeat(45000 - pref.length) + '=igual+mas-@arroba\'' + 'y'.repeat(60000) };
      await run(sinFreno);
      const g1 = await guardar(grande);
      let sh = await hojas(); const fg = filaDe(sh.BD_Sistema_Completo, 'lotes');
      const usadas = fg.filter((v, i) => i !== 2 && String(v) !== '').length;
      const cortesOk = fg.slice(3).every(v => !/^[=+\-@']/.test(String(v)));
      ok(g1.status === 'ok' && usadas >= 4 && cortesOk, 'el módulo grande no se guardó bien partido: ' + JSON.stringify({ st: g1.status, usadas, cortesOk }));
      ok(JSON.stringify(await leer()) === JSON.stringify(grande), 'el módulo grande no vuelve igual');
      // achicar: lo que sobraba queda vacío (sin borrar antes) y la anterior (la grande) queda guardada
      await run(sinFreno);
      const chico = { mail: 'chico@prueba' };
      const g2 = await guardar(chico);
      sh = await hojas(); const fc = filaDe(sh.BD_Sistema_Completo, 'lotes');
      ok(g2.status === 'ok' && fc.slice(3).every(v => String(v) === ''), 'quedaron restos del módulo grande en la fila: ' + JSON.stringify(fc.slice(3).map(v => String(v).length)));
      const ant = filaDe(sh.BD_Modulos_Anterior, 'lotes');
      ok(ant && JSON.parse(ant.slice(2).join('')).mail === 'grande@prueba', 'no guardó la versión anterior del módulo');
      // la fila se rompe (texto cortado): la app recibe la versión anterior y queda anotado en BD_Errores
      await run(sinFreno + " const sh = SpreadsheetApp.openById('x').getSheetByName('BD_Sistema_Completo'); const v = sh.getDataRange().getValues(); for (let i = 1; i < v.length; i++) if (String(v[i][0]) === 'lotes') sh.getRange(i + 1, 2).setValue('{\"mail\":\"cor'); PropertiesService.getScriptProperties().setProperty('VER_lotes', 'roto-' + Date.now());");
      const leido = await leer();
      sh = await hojas();
      ok(leido && leido.mail === 'grande@prueba', 'con la fila rota el módulo desapareció o no usó la anterior: ' + JSON.stringify(leido).slice(0, 80));
      ok((sh.BD_Errores || []).some(f => /lotes/.test(String(f[6])) && /Leer módulos/.test(String(f[5]))), 'la fila rota no quedó anotada en BD_Errores');
      // el próximo guardado lo deja sano; se vuelve a lo que había
      await run(sinFreno);
      const g3 = await guardar(orig === undefined ? {} : orig);
      ok(g3.status === 'ok' && JSON.stringify(await leer()) === JSON.stringify(orig === undefined ? {} : orig), 'no se pudo volver a guardar el módulo después de la fila rota');
      await A.evaluate(async () => { await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
    });
    await prueba('Velocidad del Gantt: quieto no se redibuja solo (sin bucles de cambios) y "Del Gantt" no recalcula todo (07/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        switchTab('gantt'); await new Promise(res => setTimeout(res, 2500));
        // 1) con el Gantt quieto no debe haber cambios de pantalla en bucle (antes: la clase del panel del armado 60 veces por segundo)
        const cnt = { attr: 0, nodos: 0 };
        const ob = new MutationObserver(ms => ms.forEach(m => { if (m.type === 'attributes') cnt.attr++; else cnt.nodos += m.addedNodes.length; }));
        ob.observe(document.getElementById('viewGantt'), { childList: true, subtree: true, attributes: true, characterData: true });
        await new Promise(res => setTimeout(res, 4500)); ob.disconnect();
        // 2) la revisión de órdenes del Gantt calcula el avance de cada orden una sola vez por revisión
        let llamadas = 0; const orig = window.computeOrderMetrics;
        const muchas = []; for (let i = 0; i < 60; i++) muchas.push({ id: 'vg' + i, ordNumber: String(70000 + i), part: 'VG-' + i, machine: 'H-50', qtyTarget: 100, status: 'En Proceso', logs: [{ id: 'vgl' + i, date: '2026-01-02', startTime: '06:00', endTime: '14:00', okPcs: 1 }] });
        const antes = productionOrders.slice(); muchas.forEach(o => productionOrders.push(o));
        window.computeOrderMetrics = function () { llamadas++; return orig.apply(this, arguments); };
        try { window.inoferOrdNavExtra && inoferOrdNavExtra(); } finally { window.computeOrderMetrics = orig; productionOrders.length = 0; antes.forEach(o => productionOrders.push(o)); }
        return { cnt, llamadas, ordenes: antes.length + muchas.length };
      });
      ok(r.cnt.attr < 40 && r.cnt.nodos < 400, 'el Gantt quieto sigue cambiando solo: ' + JSON.stringify(r.cnt));
      ok(r.llamadas <= r.ordenes, 'la revisión del Gantt recalcula el avance de más: ' + r.llamadas + ' para ' + r.ordenes + ' órdenes');
    });
    await prueba('Gantt: ◀ ▶ y la lista de semanas van por fecha; el análisis de la planilla se guarda y entrega copias (07/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const guard = JSON.parse(JSON.stringify(ganttWeeksData)), activa = activeGanttWeekCode;
        const iso = d => d.toISOString().slice(0, 10); const base = new Date('2027-03-07T12:00:00');
        // semanas cargadas en desorden (como en la planta): 3, 1, 2
        [3, 1, 2].forEach(n => { const d = new Date(base); d.setDate(base.getDate() + n * 7); ganttWeeksData['SEM-ORD' + n] = { code: 'SEM-ORD' + n, name: 'Orden ' + n, startDate: iso(d), machines: { '200V': { items: [], aux: {} } } }; });
        switchTab('gantt'); activeGanttWeekCode = 'SEM-ORD1'; renderGanttView(); await w(400);
        const opciones = [...document.getElementById('ganttWeekSelect').options].map(o => o.value).filter(v => /SEM-ORD/.test(v));
        const visitas = []; for (let i = 0; i < 2; i++) { document.getElementById('gtNext').click(); await w(500); visitas.push(activeGanttWeekCode); }
        document.getElementById('gtPrev').click(); await w(500); visitas.push(activeGanttWeekCode);
        // análisis: misma planilla → resultado guardado, pero cada llamada recibe su copia
        const ta = document.getElementById('autoGanttPasteArea'); const antesTa = ta.value;
        ta.value = [partsCatalog[0].part, '100', '500', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '1.2', '1.5'].join('\t');
        const a1 = analyzeDemandListWithDatabase(undefined, 0); a1[0].qty = 999999;
        const t0 = performance.now(); const a2 = analyzeDemandListWithDatabase(undefined, 0); const ms = performance.now() - t0;
        ta.value = ta.value.replace('\t500\t', '\t700\t'); const a3 = analyzeDemandListWithDatabase(undefined, 0);
        ta.value = antesTa;
        Object.keys(ganttWeeksData).forEach(k => { if (!guard[k]) delete ganttWeeksData[k]; }); activeGanttWeekCode = activa; renderGanttView();
        return { opciones, visitas, q2: a2[0] && a2[0].qty, q3: a3[0] && a3[0].qty, ms };
      });
      ok(r.opciones.join(',') === 'SEM-ORD1,SEM-ORD2,SEM-ORD3', 'la lista de semanas no está por fecha: ' + r.opciones);
      ok(r.visitas.join(',') === 'SEM-ORD2,SEM-ORD3,SEM-ORD2', '◀ ▶ no siguen la fecha: ' + r.visitas);
      ok(r.q2 === 500 && r.q3 === 700, 'el análisis guardado se contaminó o no se actualizó al cambiar la planilla: ' + JSON.stringify(r));
    });
    await prueba('Gantt: tocar un número redibuja solo esa máquina, sin mover paneles ni perder datos (09/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const guard = JSON.parse(JSON.stringify(ganttWeeksData)), activa = activeGanttWeekCode;
        const it = k => ({ part: partsCatalog[k].part, desc: 'x', mat: 'alsi', stdRate: 60, dailyQty: [0, 100, 100, 0, 0, 0, 0], totalQty: 200 });
        const nueva = () => ({ code: 'SEM-RAP', name: 'Rápida', startDate: '2027-05-02', machines: { '200V': { items: [it(0)], aux: {} }, '200N': { items: [it(1)], aux: {} }, '180': { items: [], aux: {} } } });
        ganttWeeksData['SEM-RAP'] = nueva(); switchTab('gantt'); activeGanttWeekCode = 'SEM-RAP'; renderGanttView(); await w(400);
        const cont = document.getElementById('ganttWeeklyContainer');
        const antes = [...cont.children].map(c => c.querySelector('input'));
        // mover paneles de lugar en cada guardado obligaba a recalcular toda la pantalla
        let movidos = 0; const ob = new MutationObserver(ms => ms.forEach(m => { movidos += m.addedNodes.length; }));
        ob.observe(document.getElementById('viewGantt'), { childList: true });
        const inp = document.querySelector('.gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="1"]');
        inp.value = '250'; inp.dispatchEvent(new Event('change', { bubbles: true })); await w(500);
        ob.disconnect();
        const despues = [...cont.children].map(c => c.querySelector('input'));
        const r = { q200V: ganttWeeksData['SEM-RAP'].machines['200V'].items[0].dailyQty[1], tot: ganttWeeksData['SEM-RAP'].machines['200V'].items[0].totalQty,
          igualOtra: antes[1] === despues[1], nuevaEditada: antes[0] !== despues[0], movidos,
          texto: cont.children[0].textContent.includes('350 u.') };
        // la máquina que no se redibujó sigue guardando bien
        const i2 = document.querySelector('.gantt-item-qty-input[data-mach="200N"][data-item-idx="0"][data-day="2"]');
        i2.value = '40'; i2.dispatchEvent(new Event('change', { bubbles: true })); await w(300);
        r.q200N = ganttWeeksData['SEM-RAP'].machines['200N'].items[0].dailyQty[2];
        // si la semana llega nueva (de la nube) se arma todo de nuevo y lo tocado va a la semana nueva
        ganttWeeksData['SEM-RAP'] = nueva(); renderGanttView(); await w(300);
        const i3 = document.querySelector('.gantt-item-qty-input[data-mach="200N"][data-item-idx="0"][data-day="3"]');
        i3.value = '70'; i3.dispatchEvent(new Event('change', { bubbles: true })); await w(300);
        r.q200Nnueva = ganttWeeksData['SEM-RAP'].machines['200N'].items[0].dailyQty[3];
        Object.keys(ganttWeeksData).forEach(k => { if (!guard[k]) delete ganttWeeksData[k]; }); activeGanttWeekCode = activa; renderGanttView(); saveGanttWeeks();
        return r;
      });
      ok(r.q200V === 250 && r.tot === 350, 'no guardó el número tocado: ' + JSON.stringify(r));
      ok(r.igualOtra && r.nuevaEditada, 'no redibujó solo la máquina tocada: ' + JSON.stringify(r));
      ok(r.texto, 'la tarjeta tocada no muestra el total nuevo');
      ok(r.movidos === 0, 'se movieron paneles del Gantt al guardar: ' + r.movidos);
      ok(r.q200N === 40 && r.q200Nnueva === 70, 'una máquina sin redibujar o una semana nueva no guardan: ' + JSON.stringify(r));
    });
    await prueba('Asistente del Gantt: revisa lo que falló y lo corrige; contexto con pendientes, órdenes, pistones y base recortada (10/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const guardW = JSON.parse(JSON.stringify(ganttWeeksData)), activa = activeGanttWeekCode, nCat = partsCatalog.length;
        const llm0 = window.inoferLLM, disp0 = window.inoferIaDisponible;
        const base = partsCatalog.find(c => (c.machines || []).length) || partsCatalog[0];
        for (let i = 0; i < 400; i++) partsCatalog.push(Object.assign({}, base, { id: 'ia' + i, part: 'IAX-' + (9000 + i), desc: 'Relleno ' + i }));
        const maq = (base.machines || [])[0] || '200V';
        ganttWeeksData['SEM-IAV'] = { code: 'SEM-IAV', name: 'IA', startDate: '2027-06-06', machines: {} };
        activeGanttWeekCode = 'SEM-IAV'; renderGanttView(); await w(200);
        const llamadas = [];
        window.inoferIaDisponible = () => true;
        window.inoferLLM = async cuerpo => {
          llamadas.push(cuerpo);
          if (llamadas.length === 1) return JSON.stringify({ respuesta: 'Hecho.', ops: [{ op: 'remove', part: 'NO-EXISTE-77', mach: maq }] });
          return JSON.stringify({ respuesta: 'Esa no estaba; programé la ' + base.part + '.', ops: [{ op: 'set', part: base.part, mach: maq, day: 2, qty: 120 }] });
        };
        let html = '';
        try { html = await inoferGanttEjecutar('sacá la NO-EXISTE-77 y poné 120 de la ' + base.part + ' el martes en la ' + maq); }
        finally { window.inoferLLM = llm0; window.inoferIaDisponible = disp0; }
        const md = (ganttWeeksData['SEM-IAV'].machines || {})[maq] || { items: [] };
        const it = (md.items || []).find(x => x.part === base.part);
        const segunda = llamadas[1] ? JSON.stringify(llamadas[1].contents.slice(-1)) : '';
        const ctx = JSON.parse(llamadas[0].contents.slice(-1)[0].parts[0].text.split('\n')[1]);
        const res = { llamadas: llamadas.length, informe: /RESULTADO DE TUS OPERACIONES/.test(segunda) && /NO SE PUDO/.test(segunda), q: it ? it.dailyQty[2] : null, html,
          claves: ['pendientes', 'ordenesAbiertas', 'pistones'].every(k => k in ctx), parcial: !!ctx.catalogoParcial, nCatIA: ctx.catalogo.length, totCat: partsCatalog.length,
          conLaPieza: ctx.catalogo.some(c => c.p === base.part), sistema: /VERIFICACI/.test(llamadas[0].systemInstruction.parts[0].text) };
        partsCatalog.splice(nCat); Object.keys(ganttWeeksData).forEach(k => { if (!guardW[k]) delete ganttWeeksData[k]; }); activeGanttWeekCode = activa; renderGanttView(); saveGanttWeeks();
        return res;
      });
      ok(r.llamadas === 2 && r.informe, 'no le devolvió a la IA lo que falló: ' + JSON.stringify(r));
      ok(r.q === 120, 'no aplicó la corrección: ' + JSON.stringify(r));
      ok(!/NO-EXISTE-77/.test(r.html) || /estaba/.test(r.html), 'mostró el error ya corregido: ' + r.html);
      ok(r.claves && r.sistema, 'faltan datos nuevos en el contexto: ' + JSON.stringify(r));
      ok(r.parcial && r.nCatIA < r.totCat && r.conLaPieza, 'la base no se recortó bien: ' + JSON.stringify(r));
    });
    await prueba('Informe semanal: acciones de mejora objetivas (criterio, responsable, indicador, meta) y seguimiento (10/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const nom = (GANTT_MACHINES_CONFIG.find(x => x.id === '200V') || {}).name || '200V';
        // 4 semanas "normales" (3 h de cambio de molde, scrap 2 %) y una semana mala (12 h de cambio de molde, scrap 9 % en IM-1)
        const sem = ['2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22', '2027-03-01', '2027-03-08'];
        const logs = [];
        sem.forEach((l, i) => {
          const mala = i === 4;
          for (let d = 0; d < 5; d++) {
            const f = new Date(l + 'T12:00:00'); f.setDate(f.getDate() + d); const fe = f.toISOString().slice(0, 10);
            logs.push({ id: 'im-' + i + '-' + d, date: fe, turno: 'Mañana', startTime: '06:00', endTime: '14:00', okPcs: 600, scrapPcs: mala ? 60 : 12, operator: 'X',
              paradas: [{ codigo: '1-Cambio de molde', min: mala ? 144 : 36 }].concat(mala ? [{ codigo: '13-Poros', min: 60 }] : []).concat(i === 5 ? [{ codigo: '36-Cambio de pico', min: 60 }] : []) });
          }
        });
        productionOrders.push({ id: 'ord-im', ordNumber: '8801', part: 'IM-1', machine: nom, qtyTarget: 100000, unitsPerHour: 100, status: 'En Proceso', logs });
        saveProductionOrders(); await w(3500);
        const t = inoferAuthToken();
        const con = await inoferCloudPost({ action: 'informeSemanal', token: t, semana: '2027-03-01', ideas: true });
        const ant = await inoferCloudPost({ action: 'informeSemanal', token: t, semana: '2027-02-22', ideas: true });
        const sin = await inoferCloudPost({ action: 'informeSemanal', token: t, semana: '2027-03-01' });
        const pico = await inoferCloudPost({ action: 'informeSemanal', token: t, semana: '2027-03-08', ideas: true });
        // ventana del informe: botón 💡 que muestra u oculta las acciones
        try { localStorage.removeItem('inofer_informe_ideas_v1'); } catch (e) { }
        inoferInformeSemanal('2027-03-01'); await w(2500);
        const fr = () => (document.querySelector('#infFrame') || {}).srcdoc || '';
        const btn = document.getElementById('infIdeasBtn');
        const ui = { boton: btn ? btn.textContent : null, conVentana: /Acciones de mejora recomendadas/.test(fr()) };
        if (btn) { btn.click(); await w(2500); ui.boton2 = btn.textContent; ui.sinVentana = !/Acciones de mejora recomendadas/.test(fr()); btn.click(); await w(300); }
        document.querySelectorAll('.fixed.inset-0').forEach(x => { if (x.querySelector('#infFrame')) x.remove(); });
        const i = productionOrders.findIndex(o => o.id === 'ord-im'); productionOrders.splice(i, 1); saveProductionOrders(); await w(2500);
        return { html: con.html || '', texto: con.texto || '', err: con.error, antHtml: ant.html || '', sinHtml: sin.html || '', ui, picoHtml: pico.html || '' };
      });
      const h = r.html; if (process.env.VOLCAR_INFORME) require('fs').writeFileSync(process.env.VOLCAR_INFORME, h);
      ok(/Acciones de mejora recomendadas/.test(h), 'el informe no tiene la sección de acciones: ' + (r.err || ''));
      const p1 = h.indexOf('Cambio de molde en la 200V'), p2 = h.indexOf('Scrap de la pieza IM-1');
      ok(p1 > 0 && p2 > 0, 'faltan las dos alertas esperadas');
      ok(p1 < p2, 'no están ordenadas por horas perdidas (12 h de cambio de molde > scrap)');
      ok(/12 h perdidas/.test(h) && /promedio de las 4 semanas anteriores: 3 h/.test(h), 'el hallazgo no muestra el dato y el promedio');
      ok(/SMED/.test(h) && /Producción \/ Matricería/.test(h) && /meta ≤ 3 h/.test(h), 'falta acción, responsable o meta');
      ok((h.match(/>Correctiva</g) || []).length === 3 && (h.match(/>Preventiva</g) || []).length === 3 && /segregar y reinspeccionar/.test(h), 'cada acción tiene que traer una correctiva y una preventiva');
      ok(/Correctiva: /.test(r.texto) && /Preventiva: /.test(r.texto), 'el resumen de texto no trae correctiva y preventiva');
      ok(/Criterio/.test(h) && /Supera en más de 30% el promedio/.test(h), 'falta el criterio que disparó la alerta');
      ok(/Seguimiento de las acciones de la semana anterior/.test(h) === false || /Indicador/.test(h), 'seguimiento mal armado');
      ok(/Ningún indicador superó los criterios/.test(r.antHtml), 'una semana normal no debería traer alertas');
      ok(r.ui.boton === '💡 Acciones de mejora: SÍ' && r.ui.conVentana && r.ui.boton2 === '💡 Acciones de mejora: NO' && r.ui.sinVentana, 'el botón 💡 de la ventana no muestra/oculta las acciones: ' + JSON.stringify(r.ui));
      ok(/Poros y ampollas en la 200V/.test(h) && /desgasificado/.test(h) && /Proceso \/ Calidad/.test(h), 'los poros no salen como causa de fundición con su acción');
      ok(!/Calidad del dato/.test(h), 'un defecto con código (13-Poros) no es una parada sin causa');
      ok(/Cambio de pico en la 200V/.test(r.picoHtml) && /Mantenimiento correctivo/.test(r.picoHtml) && /Seguimiento de las acciones/.test(r.picoHtml), 'el cambio de pico tiene que salir solo, como mantenimiento correctivo, con seguimiento');
      if (process.env.VOLCAR_INFORME) require('fs').writeFileSync(process.env.VOLCAR_INFORME.replace('.html', '_pico.html'), r.picoHtml);
      ok(r.sinHtml && !/Acciones de mejora/.test(r.sinHtml), 'sin pedirlas (botón 💡 en NO o envío automático en prueba) no deberían aparecer');
      ok(/Acciones de mejora/.test(r.texto) && /Cambio de molde en la 200V/.test(r.texto), 'el resumen de texto no trae las acciones');
    });
    await prueba('Gantt: programado contra lo real de las órdenes, día por día, sin tocar lo programado (16/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const pad = n => String(n).padStart(2, '0'); const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        const guardG = JSON.parse(JSON.stringify(ganttWeeksData)), activa = activeGanttWeekCode;
        // la semana pasada: todos sus días ya terminaron
        const lun = new Date(); lun.setHours(12, 0, 0, 0); lun.setDate(lun.getDate() - ((lun.getDay() + 6) % 7) - 7);
        const dia = n => { const d = new Date(lun); d.setDate(d.getDate() + n - 1); return iso(d); };
        const p1 = partsCatalog[0].part, p2 = partsCatalog[1].part;
        const prog = [0, 100, 100, 100, 0, 0, 0];
        ganttWeeksData['SEM-REAL'] = { code: 'SEM-REAL', name: 'Real', startDate: iso(lun), machines: { '200V': { items: [{ part: p1, desc: 'x', mat: 'alsi', stdRate: 60, dailyQty: prog.slice(), totalQty: 300 }], aux: {} }, '200N': { items: [], aux: {} }, '180': { items: [], aux: {} } } };
        const log = (id, f, ok) => ({ id, date: f, startTime: '06:00', endTime: '14:00', okPcs: ok, scrapPcs: 2 });
        const ord = { id: 'ORD-REAL-1', ordNumber: '99901', part: p1, machine: '200V', status: 'En Proceso', logs: [log('l1', dia(1), 100), log('l2', dia(2), 40), log('l3', dia(4), 50)] };
        const ord2 = { id: 'ORD-REAL-2', ordNumber: '99902', part: p2, machine: '200V', status: 'En Proceso', logs: [log('l4', dia(3), 70)] };
        productionOrders.push(ord, ord2);
        switchTab('gantt'); activeGanttWeekCode = 'SEM-REAL'; renderGanttView(); await w(400);
        const celda = d => { const i = document.querySelector(`.gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="${d}"]`); const m = i && i.parentElement.querySelector('.inofer-real'); return m ? m.textContent : ''; };
        const tr = document.querySelector('.gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="1"]').closest('tr');
        const out = { lun: celda(1), mar: celda(2), mie: celda(3), jue: celda(4), vie: celda(5),
          tot: (tr.querySelector('.inofer-real-tot') || {}).textContent || '',
          fuera: (document.querySelector('.inofer-real-fuera') || {}).textContent || '',
          valor: document.querySelector('.gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="2"]').value };
        // un supervisor corrige un turno → se vuelve a pintar y lo programado sigue igual
        ord.logs[2].okPcs = 120; ord.logs.push(log('l5', dia(3), 90));
        inoferRealGantt.indice(true); inoferRealGantt.pintarTodo(false);
        out.mie2 = celda(3); out.jue2 = celda(4);
        out.prog = ganttWeeksData['SEM-REAL'].machines['200V'].items[0].dailyQty.join(',');
        out.total = ganttWeeksData['SEM-REAL'].machines['200V'].items[0].totalQty;
        // tocar un número redibuja la tarjeta y la marca vuelve
        const inp = document.querySelector('.gantt-item-qty-input[data-mach="200V"][data-item-idx="0"][data-day="5"]');
        inp.value = '30'; inp.dispatchEvent(new Event('change', { bubbles: true })); await w(400);
        out.lun3 = celda(1);
        productionOrders.splice(productionOrders.indexOf(ord), 1); productionOrders.splice(productionOrders.indexOf(ord2), 1);
        Object.keys(ganttWeeksData).forEach(k => { if (!guardG[k]) delete ganttWeeksData[k]; }); activeGanttWeekCode = activa; renderGanttView(); saveGanttWeeks();
        return out;
      });
      ok(r.lun === 'real 100' && r.mar === 'real 40' && r.mie === 'real 0', 'marcas de los días programados: ' + JSON.stringify(r));
      ok(r.jue === '+50 sin plan' && r.vie === '', 'día sin plan / sin nada: ' + JSON.stringify(r));
      ok(r.tot === 'real 190 · 63 %', 'total de la fila: ' + r.tot);
      ok(r.fuera.includes('70 pz'), 'falta lo producido fuera del plan: ' + r.fuera);
      ok(r.valor === '100' && r.prog === '0,100,100,100,0,0,0' && r.total === 300, 'cambió lo programado: ' + JSON.stringify(r));
      ok(r.mie2 === 'real 90' && r.jue2 === '+120 sin plan', 'no se actualizó al corregir/cargar turnos: ' + JSON.stringify(r));
      ok(r.lun3 === 'real 100', 'al redibujar la máquina se perdió la marca: ' + r.lun3);
    });
    await prueba('OP nueva: se pone sola en el Gantt de su máquina; no duplica, no toca OP viejas, avisa si no entra (16/12/2026)', async () => {
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const guardG = JSON.parse(JSON.stringify(ganttWeeksData)), activa = activeGanttWeekCode, idsAntes = new Set(productionOrders.map(o => o.id));
        const api = window.inoferOpAlGanttApi;
        // una máquina que admita el pistón de la pieza
        const maqOk = p => ['200V', '200N', '180', 'H50', 'Z30'].find(m => { const mm = inoferPistonDe(p); return !mm || inoferMaquinaAdmitePiston(m, mm); });
        const piezas = partsCatalog.filter(c => c.part && !inoferEsPiezaR(c.part)).slice(0, 12);
        // piezas que no estén ya programadas en esa máquina
        const libres = piezas.map(c => ({ p: c.part, m: maqOk(c.part) })).filter(x => x.m && !api.yaProgramada(x.p, x.m));
        const [A1, A2] = libres;
        let n = 99800;
        const op = (x, qty, id) => { const o = { id: id || ('ord-' + Date.now() + '-' + (n++)), ordNumber: String(n), date: '2026-12-16', part: x.p, machine: x.m, qtyTarget: qty, unitsPerHour: 100, status: 'En Proceso', logs: [] }; productionOrders.push(o); return o; };
        const sumaGantt = o => Object.values(ganttWeeksData).reduce((s, W) => s + Object.values(W.machines || {}).reduce((a, md) => a + (md.items || []).filter(it => it.orderId === o.id && !it.isSharedCompanion).reduce((b, it) => b + (it.dailyQty || []).reduce((c, q) => c + (Number(q) || 0), 0), 0), 0), 0);
        const out = {};
        // 1) OP nueva → se reparte entera y queda vinculada
        const o1 = op(A1, 500);
        out.r1 = (api.ponerOp(o1, {}) || {}).resultado; out.suma1 = sumaGantt(o1); out.gantt1 = !!o1.gantt; out.auto1 = o1.ganttAuto && o1.ganttAuto.resultado;
        out.propuestas1 = inoferPropuestasGantt().filter(p => p.o === o1 || (p.x && p.x.part === A1.p && p.x.maq === A1.m)).map(p => p.tipo);
        // 2) otra OP de la misma pieza y máquina → no se duplica
        const o2 = op(A1, 300);
        out.r2 = (api.ponerOp(o2, {}) || {}).resultado; out.suma2 = sumaGantt(o2);
        // 3) OP anterior a esta versión → la revisión automática no la toca
        const o3 = op(A2, 200, 'ord-1700000000000-1');
        api.revisar({ forzar: true }); out.auto3 = !!o3.ganttAuto; out.suma3 = sumaGantt(o3);
        // 5) la ventana "+ Nueva orden" (parte 48) la pone sola
        const A3 = libres[2];
        let o5 = null;
        if (A3) { o5 = inoferCrearOrden({ part: A3.p, maq: A3.m, qty: 250, numero: '99899' }); await w(300); out.suma5 = sumaGantt(o5); out.r5 = o5.ganttAuto && o5.ganttAuto.resultado; }
        // 4) no entra todo → entra en parte, NO se vincula y queda aviso en la 🔔
        const o4 = op(A2, 5000000);
        out.r4 = (api.ponerOp(o4, {}) || {}).resultado; out.gantt4 = !!o4.gantt; out.aviso4 = api.pendientes().includes(o4); out.falta4 = o4.ganttAuto && o4.ganttAuto.falta > 0;
        // limpieza
        for (let i = productionOrders.length - 1; i >= 0; i--) if (!idsAntes.has(productionOrders[i].id)) productionOrders.splice(i, 1);
        Object.keys(ganttWeeksData).forEach(k => delete ganttWeeksData[k]); Object.assign(ganttWeeksData, guardG); activeGanttWeekCode = activa;
        saveProductionOrders(); saveGanttWeeks(); try { renderGanttView(); } catch (e) { }
        out.hayPiezas = libres.length;
        return out;
      });
      ok(r.hayPiezas >= 2, 'no hay piezas libres para probar: ' + JSON.stringify(r));
      ok(r.r1 === 'puesta' && r.suma1 === 500 && r.gantt1 && r.auto1 === 'puesta', 'la OP nueva no quedó entera en el Gantt: ' + JSON.stringify(r));
      ok(!r.propuestas1.length, '"Del Gantt" propone cambios para la OP recién puesta: ' + JSON.stringify(r.propuestas1));
      ok(r.r2 === 'yaEstaba' && r.suma2 === 0, 'duplicó la pieza en el Gantt: ' + JSON.stringify(r));
      ok(!r.auto3 && r.suma3 === 0, 'tocó una OP vieja: ' + JSON.stringify(r));
      ok(r.r4 === 'parcial' && !r.gantt4 && r.aviso4 && r.falta4, 'OP que no entra: ' + JSON.stringify(r));
      ok(r.suma5 === undefined || (r.suma5 === 250 && r.r5 === 'puesta'), '+ Nueva orden no la puso en el Gantt: ' + JSON.stringify(r));
    });
    await prueba('Reloj central y cálculos del Gantt en un solo lugar: números conocidos, todas las partes dan lo mismo, sin setInterval nuevos (16/12/2026)', async () => {
      // regla: fuera del registro de errores, la presentación y las esperas cortas que se apagan solas, nada usa setInterval propio
      const nativos = [];
      fs.readdirSync(path.join(FUENTE, 'web')).filter(f => /^\d\d_.*\.html$/.test(f)).forEach(f => {
        fs.readFileSync(path.join(FUENTE, 'web', f), 'utf8').split('\n').forEach((l, i) => { if (/(^|[^\w.$])setInterval\(/.test(l)) nativos.push(f.slice(0, 2) + ':' + (i + 1)); });
      });
      ok(nativos.length === 6, 'hay setInterval fuera del reloj central (usar inoferCada): ' + nativos.join(', '));
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const C = inoferGanttCalc, out = {};
        // tasa: la del Gantt, si no la de la base, si no 60
        const base = partsCatalog.find(c => Number(c.unitsPerHour) > 0);
        out.tasa = [C.tasa({ stdRate: 120, part: 'X' }), C.tasa({ part: base.part }) === Number(base.unitsPerHour), C.tasa({ part: 'NO-EXISTE-999' })];
        // horas del día: 120 pz a 60 u/h = 2 h; compañera no cuenta; aux CMO 5 h → 7 h
        const md = { items: [{ part: 'A', stdRate: 60, dailyQty: [0, 120, 0, 0, 0, 0, 0] }, { part: 'B', stdRate: 60, isSharedCompanion: true, dailyQty: [0, 120, 0, 0, 0, 0, 0] }, { part: 'NO-EXISTE-999', dailyQty: [0, 30, 0, 0, 0, 0, 0] }], aux: { CMO: [0, 5, 0, 0, 0, 0, 0] } };
        out.horas = C.horasDia(md, 1); // 2 + 0,5 (30 pz a 60 por defecto) + 5
        // la parte 38 (tope de 24 h) da lo mismo que el módulo; antes contaba 0 h para la pieza sin u/h
        out.h38 = window.inoferRepartir24 && inoferRepartir24.horasDia ? inoferRepartir24.horasDia(md, 1) : null;
        out.turnos = [C.horasTurno({ ini: '06:00', fin: '14:00' }), C.horasTurno({ ini: '22:00', fin: '06:00' }), C.horasTurno({ ini: '00:00', fin: '00:00' })];
        const orig = window.inoferTurnosConfig;
        window.inoferTurnosConfig = () => ({ activo: 'x', esquemas: [{ id: 'x', turnos: [{ ini: '06:00', fin: '14:00' }, { ini: '14:00', fin: '22:00' }] }] });
        out.cap16 = [C.capDia(), window.inoferRepartirTotal ? inoferRepartirTotal.capDia() : null];
        window.inoferTurnosConfig = () => ({ activo: 'x', esquemas: [{ id: 'x', turnos: [{ ini: '06:00', fin: '06:00' }, { ini: '06:00', fin: '14:00' }] }] });
        out.cap24 = C.capDia(); // 24 + 8 → tope 24
        window.inoferTurnosConfig = () => { throw new Error('sin turnos'); };
        out.capSin = C.capDia();
        window.inoferTurnosConfig = orig;
        // programado de la semana: la misma regla de fechas que el servidor, con semanas que arrancan domingo o lunes
        const g = { A: { startDate: '2027-01-03', machines: { '200V': { items: [{ part: 'P-1/1', dailyQty: [0, 10, 20, 0, 0, 0, 0] }] } } },
          B: { startDate: '2027-01-04', machines: { '200V': { items: [{ part: 'P-1', dailyQty: [0, 5, 0, 0, 0, 0, 0] }, { part: 'Q', isSharedCompanion: true, dailyQty: [0, 9, 0, 0, 0, 0, 0] }] } } },
          C: { startDate: '2027-01-10', machines: { '200V': { items: [{ part: 'P-1', dailyQty: [0, 99, 0, 0, 0, 0, 0] }] } } } };
        out.prog = C.programadoSemana(g, '2027-01-04');
        // reloj
        let n = 0, m = 0;
        const a = inoferCada(300, () => { n++; }, 'Prueba suma');
        const b = inoferCada(300, () => { m++; throw new Error('Prueba del reloj: tarea que falla'); }, 'Prueba falla');
        await w(1400);
        const est = inoferReloj.estado();
        out.reloj = { n, m, cant: inoferReloj.cantidad(), errores: (est.find(x => x.nombre === 'Prueba falla') || {}).errores, nombres: est.filter(x => /^P\d\d /.test(x.nombre)).length, parar: inoferReloj.parar(a) && inoferReloj.parar(b) };
        const n0 = n; await w(700); out.reloj.paro = n === n0;
        return out;
      });
      ok(r.tasa[0] === 120 && r.tasa[1] === true && r.tasa[2] === 60, 'u/h: ' + JSON.stringify(r.tasa));
      ok(Math.abs(r.horas - 7.5) < 1e-9 && r.h38 === r.horas, 'horas del día (7,5) y parte 38 igual: ' + JSON.stringify([r.horas, r.h38]));
      ok(r.turnos.join() === '8,8,24', 'horas de turno: ' + r.turnos);
      ok(r.cap16.join() === '16,16' && r.cap24 === 24 && r.capSin === 24, 'capacidad: ' + JSON.stringify([r.cap16, r.cap24, r.capSin]));
      const k = r.prog['P-1|200V'];
      ok(k && k.d.join() === '15,20,0,0,0,0,0' && !r.prog['Q|200V'], 'programado de la semana: ' + JSON.stringify(r.prog));
      ok(r.reloj.n >= 3 && r.reloj.m >= 3 && r.reloj.errores >= 3 && r.reloj.parar && r.reloj.paro, 'reloj (corre, aísla el error, para): ' + JSON.stringify(r.reloj));
      ok(r.reloj.cant >= 25 && r.reloj.nombres >= 25, 'las tareas de las partes no están en el reloj: ' + JSON.stringify(r.reloj));
      // el error de prueba del reloj no debe quedar en el registro para la prueba "Sin errores"
      await A.evaluate(() => { const C = window.__inoferErr; C.lista = C.lista.filter(x => !/Prueba del reloj/.test(x.mensaje)); Object.keys(C.porFirma).forEach(k => { if (/Prueba del reloj/.test(k)) delete C.porFirma[k]; }); });
    });
    await prueba('Plan congelado vs real: foto del lunes, cambios al plan fuera del %, causa del desvío, pantalla e informe (16/12/2026)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const r = await A.evaluate(async () => {
        const w = ms => new Promise(res => setTimeout(res, ms));
        const pad = n => String(n).padStart(2, '0'); const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        const lun = new Date(); lun.setHours(12, 0, 0, 0); lun.setDate(lun.getDate() - ((lun.getDay() + 6) % 7) - 70); // hace 10 semanas: completa y sin datos de otras pruebas
        const L = iso(lun); const dia = n => { const d = new Date(lun); d.setDate(d.getDate() + n); return iso(d); };
        const guardG = JSON.parse(JSON.stringify(ganttWeeksData)), nOrd = productionOrders.length;
        const P = k => partsCatalog[k].part;
        const it = (k, q) => ({ part: P(k), desc: 'x', mat: 'alsi', stdRate: 60, dailyQty: q, totalQty: q.reduce((a, b) => a + b, 0) });
        // la semana pasada puede existir de otras pruebas: se usa una propia con esas fechas
        Object.keys(ganttWeeksData).forEach(c => { const x = ganttWeeksData[c]; if (x && String(x.startDate).slice(0, 10) >= dia(-1) && String(x.startDate).slice(0, 10) <= dia(6)) delete ganttWeeksData[c]; });
        ganttWeeksData['SEM-PVR'] = { code: 'SEM-PVR', name: 'PVR', startDate: L, machines: { '200V': { items: [it(0, [0, 100, 100, 100, 0, 0, 0])], aux: {} }, '200N': { items: [it(1, [0, 200, 200, 0, 0, 0, 0])], aux: {} }, '180': { items: [], aux: {} } } };
        saveGanttWeeks(); await w(2500);
        const f1 = await inoferCloudPost({ action: 'planFotoTomar', token: inoferAuthToken(), semana: L, motivo: 'prueba' });
        // después de la foto: se saca la pieza de la 200N (cambio de plan) y se agrega una urgencia en la 180
        ganttWeeksData['SEM-PVR'].machines['200N'].items = [];
        ganttWeeksData['SEM-PVR'].machines['180'].items = [it(2, [0, 0, 50, 0, 0, 0, 0])];
        saveGanttWeeks();
        const log = (id, f, ok) => ({ id, date: f, startTime: '06:00', endTime: '14:00', okPcs: ok, scrapPcs: 0 });
        productionOrders.push({ id: 'ORD-PVR-1', ordNumber: '99911', part: P(0), machine: '200V', status: 'En Proceso', qtyTarget: 300, logs: [log('p1', dia(0), 100), log('p2', dia(1), 40)] },
          { id: 'ORD-PVR-2', ordNumber: '99912', part: P(3), machine: '200V', status: 'En Proceso', qtyTarget: 30, logs: [log('p3', dia(2), 30)] },
          { id: 'ORD-PVR-3', ordNumber: '99913', part: P(2), machine: '180', status: 'En Proceso', qtyTarget: 50, logs: [log('p4', dia(1), 50)] });
        saveProductionOrders();
        let d = null; for (let i = 0; i < 20; i++) { await w(700); d = await inoferCloudPost({ action: 'planVsReal', token: inoferAuthToken(), semana: L }); if (d && d.resultado && d.resultado.totales.real >= 220 && d.resultado.totales.plan1 === 350) break; }
        const res = d.resultado, fila = k => res.filas.find(f => f.pieza === P(k));
        const out = { foto: f1.status, conFoto: res.conFoto, plan0: res.totales.plan0, plan1: res.totales.plan1, real: res.totales.real, cumplReal: Math.round(res.cumplReal * 10) / 10, cumplActual: Math.round(res.cumplActual * 10) / 10,
          mantenido: Math.round(res.cumplMantenido * 10) / 10, sacado: res.totales.sacado, agregado: res.totales.agregado,
          c0: (fila(0).causas || []).map(c => c.causa), c1: (fila(1).causas || []).map(c => c.causa + '|' + c.det), cambio1: fila(1).cambio, cambio2: fila(2).cambio, p3: fila(3) && fila(3).real, semanas: d.semanasConFoto };
        // un operario sin permiso de Gantt no puede rehacer la foto
        const ses = await inoferCloudPost({ action: 'login', usuario: 'operario', clave: 'oper11' });
        out.oper = (await inoferCloudPost({ action: 'planFotoTomar', token: ses.token, semana: L })).error;
        // informe semanal de esa semana: trae el bloque del plan congelado
        const inf = await inoferCloudPost({ action: 'informeSemanal', token: inoferAuthToken(), semana: L, tipo: 'prod' });
        out.informe = /Plan congelado del lunes contra lo real/.test(inf.html || '') && /Plan congelado del lunes: 20%/.test(inf.texto || '');
        // pantalla
        inoferPlanReal.abrir(L); for (let i = 0; i < 40 && !document.querySelector('#inoferPlanReal table'); i++) await w(150);
        const v = document.getElementById('inoferPlanReal'); out.pantalla = v ? v.innerText : '';
        v && v.remove();
        productionOrders.splice(nOrd); Object.keys(ganttWeeksData).forEach(k => { if (!guardG[k]) delete ganttWeeksData[k]; }); Object.keys(guardG).forEach(k => { ganttWeeksData[k] = guardG[k]; });
        saveGanttWeeks(); saveProductionOrders();
        return out;
      });
      ok(r.foto === 'ok' && r.conFoto && r.semanas.length >= 1, 'no guardó la foto: ' + JSON.stringify(r));
      ok(r.plan0 === 700 && r.plan1 === 350 && r.real === 220, 'totales: ' + JSON.stringify(r));
      ok(r.cumplReal === 20 && r.cumplActual === 54.3 && r.mantenido === 46.7, 'cumplimientos (real 140/700, contra hoy 190/350, mantenido 140/300): ' + JSON.stringify(r));
      ok(r.sacado === 400 && r.agregado === 50 && r.cambio1 === 'sacado' && r.cambio2 === 'agregado', 'cambios al plan: ' + JSON.stringify(r));
      ok(r.c0[0] === 'Se hizo otra pieza en la máquina' && /^Se sacó del plan\|/.test(r.c1[0]) && r.p3 === 30, 'causas: ' + JSON.stringify(r));
      ok(r.oper === 'permiso', 'un operario pudo rehacer la foto: ' + r.oper);
      ok(r.informe, 'el informe semanal no trae el plan congelado');
      const chk = { cumpl: /Cumplimiento real/i.test(r.pantalla), pct: /20\s?%/.test(r.pantalla), otra: /Se hizo otra pieza/.test(r.pantalla), agregada: /agregada/.test(r.pantalla) };
      ok(chk.cumpl && chk.pct && chk.otra && chk.agregada, 'pantalla: ' + JSON.stringify(chk) + ' ' + r.pantalla.replace(/\s+/g, ' ').slice(0, 1500));
      // foto automática: corre sin errores (si la semana en curso tiene plan, la saca)
      await pedir('/__run?f=' + encodeURIComponent("(function(){ try { inoferServidor_().fotoPlanRevisar_(true); PropertiesService.getScriptProperties().deleteProperty('PF_ERR'); } catch (e) { PropertiesService.getScriptProperties().setProperty('PF_ERR', String(e && e.message || e)); } })"));
      const pf = JSON.parse(await pedir('/__state')); const pfErr = pf.props ? pf.props.PF_ERR : undefined;
      ok(!pfErr, 'la foto automática falló: ' + pfErr);
    });
    await prueba('Errores atrapados en silencio (catch) del guardado, Gantt y órdenes llegan al registro sin llenarlo (16/12/2026)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const hoja = async () => (JSON.parse(await pedir('/__state')).sheets.BD_Errores || []).slice(1);
      await A.evaluate(async () => { await window.__inoferErr.enviar(); await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
      const r = await A.evaluate(async () => {
        inoferTapado(new Error('Prueba tapado fila 1'), 'P99 prueba'); inoferTapado(new Error('Prueba tapado fila 2'), 'P99 prueba');
        const n1 = await window.__inoferErr.enviar();
        inoferTapado(new Error('Prueba tapado fila 3'), 'P99 prueba'); // dentro de los 30 min: no se vuelve a mandar
        const n2 = await window.__inoferErr.enviar();
        let roto = 'no'; try { inoferTapado(undefined, undefined); inoferTapado(null); } catch (e) { roto = e.message; }
        const enCodigo = /inoferTapado\(e, 'P01/.test(document.documentElement.innerHTML) || document.documentElement.innerHTML.indexOf("P01 applyCloudModules gantt") >= 0;
        return { n1, n2, roto, enCodigo };
      });
      const filas = (await hoja()).filter(f => /Prueba tapado/.test(f[6]));
      ok(r.n1 >= 1 && r.n2 === 0 && r.roto === 'no', 'tapado: ' + JSON.stringify(r));
      ok(filas.length === 1 && filas[0][1] === 'tapado' && filas[0][8] === '2' && /P99 prueba/.test(filas[0][6]), 'fila del tapado: ' + JSON.stringify(filas));
      ok(r.enCodigo, 'los catch de la app no avisan al registro');
    });
    await prueba('Canal de versiones: equipos de prueba, pasa sola si no hay errores nuevos, volver atrás y salto antes de que corra la app (16/12/2026)', async () => {
      const pedir = ruta => new Promise((res, rej) => http.get(`http://127.0.0.1:${PUERTO_NUBE}` + ruta, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(b)); }).on('error', rej));
      const run = code => pedir('/__run?f=' + encodeURIComponent('(function(){ ' + code + ' })'));
      const V = await A.evaluate(() => document.querySelector('meta[name="inofer-version"]').content);
      const VN = '2099.01.01.01', VO = '2026.01.01.01';
      const canal = (eq, ult, extra) => A.evaluate(async a => inoferCloudPost(Object.assign({ action: 'canal', equipo: a.eq, nombre: 'Prueba ' + a.eq, version: a.ult, ultima: a.ult }, a.extra || {})), { eq, ult, extra });
      const cfg = body => A.evaluate(async b => inoferCloudPost(Object.assign({ action: 'canalConfig', token: inoferAuthToken() }, b)), body);
      await A.evaluate(async () => { await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
      // 0) sin equipos de prueba todos van a la última, como antes
      let r = await canal('eq-pruebaaaa1', V); ok(r.status === 'ok' && r.objetivo === '' && r.estable && !r.hayPrueba, 'arranque: ' + JSON.stringify(r));
      await canal('eq-comuuuun1', V);
      // 1) un operario no puede configurar
      const noAdm = await A.evaluate(async () => { const ses = await inoferCloudPost({ action: 'login', usuario: 'operario', clave: 'oper11' }); return (await inoferCloudPost({ action: 'canalConfig', token: ses.token, fijar: '2026.01.01.01' })).error; });
      ok(noAdm === 'permiso', 'un no admin pudo cambiar el canal: ' + noAdm);
      // 2) marcar equipo de prueba: la versión nueva solo le llega a él
      r = await cfg({ prueba: { 'eq-pruebaaaa1': true }, nombres: { 'eq-pruebaaaa1': 'PC de prueba' } });
      ok(r.status === 'ok' && r.canal.hayPrueba && r.equipos['eq-pruebaaaa1'].n === 'PC de prueba', 'no marcó el equipo de prueba: ' + JSON.stringify(r).slice(0, 300));
      r = await canal('eq-pruebaaaa1', VN); ok(r.objetivo === '' && r.esPrueba && r.ultima === VN, 'el de prueba no recibe la nueva: ' + JSON.stringify(r));
      r = await canal('eq-comuuuun1', VN); ok(r.objetivo === V && !r.esPrueba, 'el equipo común debería quedarse en la estable ' + V + ': ' + JSON.stringify(r));
      // 3) pasado el tiempo de prueba, con un error NUEVO de esa versión queda retenida
      await run("var p=PropertiesService.getScriptProperties(); var c=JSON.parse(p.getProperty('INOFER_CANAL')); c.vistas['" + VN + "']=new Date(Date.now()-48*3600000).toISOString(); p.setProperty('INOFER_CANAL', JSON.stringify(c));");
      await A.evaluate(async vn => inoferCloudPost({ action: 'errReportar', errores: [{ origen: 'pantalla', mensaje: 'Error que trajo la versión nueva', version: vn, veces: 1 }] }), VN);
      r = await canal('eq-comuuuun1', VN); ok(r.objetivo === V, 'pasó a todos aunque trajo un error nuevo: ' + JSON.stringify(r));
      let info = await cfg({}); ok(info.canal.retenida && info.canal.retenida.v === VN && info.canal.retenida.n === 1, 'no quedó retenida: ' + JSON.stringify(info.canal.retenida));
      // 4) sin errores nuevos pasa sola a todos
      await A.evaluate(async () => { await inoferCloudPost({ action: 'errBorrar', todo: true, token: inoferAuthToken() }); });
      r = await canal('eq-comuuuun1', VN); ok(r.objetivo === '' && r.estable === VN, 'no pasó sola a todos: ' + JSON.stringify(r));
      // 5) volver atrás: todos (los de prueba también) a una versión puntual; y quitarla
      r = await cfg({ fijar: VO }); ok(r.canal.fijada === VO, 'no fijó: ' + JSON.stringify(r.canal));
      r = await canal('eq-pruebaaaa1', VN); ok(r.objetivo === VO && r.fijada === VO, 'el de prueba no volvió atrás: ' + JSON.stringify(r));
      r = await cfg({ fijar: '' }); r = await canal('eq-pruebaaaa1', VN); ok(r.objetivo === '' && !r.fijada, 'no se quitó la vuelta atrás: ' + JSON.stringify(r));
      ok((await cfg({ fijar: 'cualquiera' })).status === 'error', 'aceptó una versión inválida');
      // 6) "urgente" (arreglo) pasa enseguida aunque haya equipos de prueba
      r = await canal('eq-pruebaaaa1', '2099.01.02.01', { urgente: true }); ok(r.estable === '2099.01.02.01', 'urgente no pasó a todos: ' + JSON.stringify(r));
      // 7) el registro quedó en el historial y en el Registro de cambios
      info = await cfg({}); ok(info.canal.historial.some(h => /admin volvió/.test(h.como)) && info.canal.historial.some(h => /urgente/.test(h.como)) && info.canal.historial.some(h => /automático/.test(h.como)), 'historial incompleto: ' + JSON.stringify(info.canal.historial));
      // limpiar para el resto de las pruebas: sin equipos de prueba y estable = la actual
      await cfg({ prueba: { 'eq-pruebaaaa1': false }, olvidar: 'eq-comuuuun1' });
      await run("var p=PropertiesService.getScriptProperties(); p.deleteProperty('INOFER_CANAL'); p.deleteProperty('INOFER_CANAL_EQUIPOS');");
      // 8) en el navegador: el salto ocurre ANTES de que corra el resto de la página
      const ctx = await b.newContext({ serviceWorkers: 'block' });
      await ctx.route(/fonts\.g|xlsx\.full/, x => x.fulfill({ body: '', contentType: 'text/css' }));
      await ctx.route(/cdn\.|jsdelivr|unpkg|cdnjs|script\.google\.com/, x => x.abort()); // sin nube: el equipo obedece lo último que le dijo
      const P = await ctx.newPage(); const errs = []; P.on('pageerror', e => errs.push(e.message));
      const BASE = `http://127.0.0.1:${PUERTO_WEB}/`;
      await P.goto(BASE + 'index.html'); await P.waitForTimeout(800);
      const corrieron = () => P.evaluate(() => ({ yo: window.__inoferCanal && window.__inoferCanal.yo, ruta: location.pathname, app: typeof window.inoferCanalSync === 'function', manifest: (document.querySelector('link[rel="manifest"]') || {}).href || '', falla: window.__inoferCanal && window.__inoferCanal.falla, id: typeof inoferEquipoId === 'function' ? inoferEquipoId() : '' }));
      let e = await corrieron(); ok(e.yo === V && e.ruta === '/index.html' && e.app && /^eq-/.test(e.id), 'la página normal no abrió bien: ' + JSON.stringify(e));
      await P.evaluate(vo => localStorage.setItem('tablero_inyectoras_canal_v1', JSON.stringify({ objetivo: vo })), VO);
      await P.goto(BASE + 'index.html?v=x'); await P.waitForURL(/versiones\//, { timeout: 8000 }); await P.waitForTimeout(1500);
      e = await corrieron();
      ok(e.yo === VO && e.ruta === '/versiones/' + VO + '.html' && e.app && /\/manifest\.webmanifest$/.test(e.manifest) && !/versiones\/manifest/.test(e.manifest), 'no saltó a la versión fijada o quedaron mal las direcciones: ' + JSON.stringify(e));
      ok(await P.evaluate(() => !!document.getElementById('nbBar') || !!document.querySelector('header')), 'la versión vieja no dibujó la app');
      // volver a la última (objetivo vacío) → sale de versiones/ a index.html
      await P.evaluate(() => localStorage.setItem('tablero_inyectoras_canal_v1', JSON.stringify({ objetivo: '' })));
      await P.reload(); await P.waitForURL(/index\.html/, { timeout: 8000 }); await P.waitForTimeout(800);
      e = await corrieron(); ok(e.yo === V && e.ruta === '/index.html', 'no volvió a la última: ' + JSON.stringify(e));
      // una versión que no está guardada: NO queda en blanco, sigue con la actual y lo anota
      await P.evaluate(() => localStorage.setItem('tablero_inyectoras_canal_v1', JSON.stringify({ objetivo: '2026.03.03.03' })));
      await P.reload(); await P.waitForTimeout(1500);
      e = await corrieron(); ok(e.yo === V && e.ruta === '/index.html' && e.app && /2026\.03\.03\.03/.test(e.falla || ''), 'con una versión que no existe quedó mal: ' + JSON.stringify(e));
      ok(!errs.length, 'errores en la página: ' + errs.slice(0, 3).join(' | '));
      await ctx.close();
      // 9) la ventana del admin abre y muestra el equipo y las versiones guardadas
      const vista = await A.evaluate(async () => {
        await inoferVersiones.abrir(); const w = ms => new Promise(r => setTimeout(r, ms));
        for (let i = 0; i < 40 && !document.querySelector('#inoferVersiones .vc-ver'); i++) await w(100);
        const t = document.getElementById('inoferVersiones'); const txt = t ? t.innerText : '';
        const opciones = [...document.querySelectorAll('#inoferVersiones .vc-ver option')].map(o => o.value);
        const prueba = document.querySelectorAll('#inoferVersiones .vc-prueba').length;
        t && t.remove(); return { txt: txt.slice(0, 400), opciones, prueba };
      });
      ok(/Versiones de la app/.test(vista.txt) && vista.opciones.includes('2026.01.01.01') && vista.prueba >= 1, 'ventana de versiones: ' + JSON.stringify(vista));
    });
    await prueba('Sin errores en la consola', async () => { ok(!A._errs.length && !(B && B._errs.length), 'errores: ' + A._errs.concat(B ? B._errs : []).slice(0, 3).join(' | ')); });
  } finally {
    await b.close(); w.close(); srv.kill();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { }
  }
  const mal = resultados.filter(r => !r.ok);
  console.log(mal.length ? `\n✗ ${mal.length} prueba(s) fallaron: NO se publica.` : `\n✓ ${resultados.length} pruebas OK`);
  process.exit(mal.length ? 1 : 0);
})().catch(e => { console.error('Error en las pruebas: ' + e.message); process.exit(1); });
