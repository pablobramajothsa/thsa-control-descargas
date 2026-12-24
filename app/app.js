/* Control de Descargas — app web (sin dependencias). */
(function () {
  'use strict';

  // ------------------------------------------------------------------ definiciones

  // Indicadores por CP/CTG. "malo" = valor que pide atención; tono = color del estado cuando es "malo".
  var FLAGS = [
    { k: 'descargada', t: 'Desc.', largo: 'Descargada', malo: 'No', tono: 'error' },
    { k: 'ferroviaria', t: 'Ferro', largo: 'Ferroviaria', malo: 'Si', tono: 'info' },
    { k: 'algoritmo', t: 'Alg.', largo: 'Está en Algoritmo', malo: 'No', tono: 'error' },
    { k: 'afip', t: 'AFIP', largo: 'Confirmada en AFIP', malo: 'No', tono: 'error' },
    { k: 'williams', t: 'Williams', largo: 'Descargada en Williams', malo: 'No', tono: 'error' },
    { k: 'stop', t: 'STOP', largo: 'Descargada en STOP', malo: 'No', tono: 'error' },
    { k: 'errorPeso', t: 'Alg ≠ Wil', largo: 'Kilos Algoritmo distintos de Williams', malo: 'Si', tono: 'error' },
    { k: 'acondicionadora', t: 'Acond.', largo: 'Ingreso a planta sin egreso (acondicionadora)', malo: 'Si', tono: 'aviso' },
    { k: 'balanzaVirtual', t: 'B. virt.', largo: 'Balanza virtual', malo: 'Si', tono: 'aviso' },
    { k: 'vueltaAOrigen', t: 'V. orig.', largo: 'Vuelta a origen', malo: 'Si', tono: 'aviso' },
    { k: 'discrepanciaCuit', t: 'CUIT', largo: 'CUIT AFIP distinto de Algoritmo', malo: 'Si', tono: 'error', oculta: true },
    { k: 'discrepanciaEspCos', t: 'Esp/Cos', largo: 'Especie/cosecha AFIP distinta de Algoritmo', malo: 'Si', tono: 'error', oculta: true },
    { k: 'retiroProductor', t: 'Ret. prod.', largo: 'Retiro productor', malo: 'Si', tono: 'aviso', oculta: true },
  ];
  var FLAG = {}; FLAGS.forEach(function (f) { FLAG[f.k] = f; });

  // Vistas = marcadores del tablero QlikView (BM01…BM07).
  var VISTAS = [
    { id: 'pendientes', t: 'Pendientes de descarga', d: 'CPs sin descarga, sin acondicionadora, balanza virtual ni vuelta a origen.',
      f: { descargada: 'No', acondicionadora: 'No', balanzaVirtual: 'No', vueltaAOrigen: 'No' } },
    { id: 'pend-algoritmo', t: 'Pendientes en Algoritmo', d: 'Están en Algoritmo y no tienen descarga.', f: { algoritmo: 'Si', descargada: 'No' } },
    { id: 'pend-williams', t: 'Pendientes de Williams', d: 'Williams las descargó, AFIP las confirmó y no están en Algoritmo.',
      f: { afipEstado: 'CN', algoritmo: 'No', williams: 'Si', descargada: 'No', acondicionadora: 'No', balanzaVirtual: 'No', vueltaAOrigen: 'No' } },
    { id: 'kilos', t: 'Kilos Williams vs. Algoritmo', d: 'Los kilos netos de Williams no coinciden con los de Algoritmo.', f: { errorPeso: 'Si' } },
    { id: 'afip', t: 'CPs AFIP sin Algoritmo', d: 'Confirmadas en AFIP (contrato de venta, directo a destino o sin egreso) que no están en Algoritmo ni Williams.',
      f: { afipEstado: 'CN', afipTipoEgreso: ['N', 'N/A', 'C'], algoritmo: 'No', williams: 'No', acondicionadora: 'No', vueltaAOrigen: 'No' }, todas: true },
    { id: 'cuit', t: 'CUIT AFIP vs. Algoritmo', d: 'El CUIT de origen en AFIP es distinto del productor en Algoritmo.', f: { discrepanciaCuit: 'Si' }, todas: true },
    { id: 'espcos', t: 'Especie y cosecha AFIP vs. Algoritmo', d: 'La especie o cosecha de AFIP es distinta de la de Algoritmo.', f: { discrepanciaEspCos: 'Si' }, todas: true },
  ];
  var VISTA = {}; VISTAS.forEach(function (v) { VISTA[v.id] = v; });

  var TAM_PAGINA = 50;

  // ------------------------------------------------------------------ estado

  var S = {
    estado: null, registros: [], generado: null, token: '', yo: null, sso: null,
    filtros: {}, q: '', desde: '', hasta: '', especie: '', soloMostrar: true, vista: null,
    orden: { k: 'fEnvio', dir: -1 }, pagina: 0,
  };

  // ------------------------------------------------------------------ utilidades

  var nf = new Intl.NumberFormat('es-AR');
  function num(v) { return v === null || v === undefined || v === '' ? '' : nf.format(v); }
  function fecha(iso) { if (!iso) return ''; var p = iso.slice(0, 10).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }
  function fechaHora(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleDateString('es-AR') + ' ' + d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function fmtId(r) {
    // CTG de 11 dígitos se muestra completo; CP física como sucursal-número
    return r.id;
  }

  // Rutas relativas ("api/…"): funciona igual en la raíz del sitio, en /login y si IIS publica la app en un subdirectorio.
  function api(ruta, opciones) {
    opciones = opciones || {};
    // opciones.archivo: se manda el archivo tal cual, con su nombre en X-Archivo. opciones.descarga: devuelve un Blob.
    var arch = opciones.archivo;
    var cab = { 'Content-Type': arch ? 'application/octet-stream' : 'application/json' };
    if (arch) cab['X-Archivo'] = encodeURIComponent(arch.name);
    if (S.token) cab.Authorization = 'Bearer ' + S.token;
    return fetch(ruta.replace(/^\//, ''), {
      method: opciones.method || 'GET', cache: 'no-store', headers: cab,
      body: arch || (opciones.body === undefined ? undefined : JSON.stringify(opciones.body)),
    }).then(function (r) {
      if (r.ok && opciones.descarga) return r.blob();
      return r.json().catch(function () { return null; }).then(function (j) {
        if (r.status === 401 && S.yo) cerrarSesion('vencida');
        if (!r.ok) { var e = new Error((j && j.error) || ('El servidor respondió ' + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  function toast(msg, error) {
    var t = document.createElement('div');
    t.className = 'cd-toast' + (error ? ' cd-toast--error' : '');
    t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, error ? 6000 : 2500);
  }
  function esSuperadmin() { return !!(S.yo && S.yo.rol === 'superadmin'); }

  function flagCelda(k, v) {
    var f = FLAG[k];
    var txt = v === 'Si' ? 'Sí' : v === 'No' ? 'No' : '—';
    var tono = v === f.malo ? f.tono : 'ok';
    if (k === 'stop' && v === 'No') tono = 'neutro'; // STOP no cubre ferroviarias ni todas las terminales
    if (k === 'ferroviaria') tono = v === 'Si' ? 'info' : 'neutro';
    return '<span class="cd-flag cd-flag--' + tono + '">' + txt + '</span>';
  }

  // ------------------------------------------------------------------ filtrado

  function cumple(r, filtros) {
    for (var k in filtros) {
      var v = filtros[k];
      if (v === '' || v === null || v === undefined) continue;
      if (Array.isArray(v)) { if (v.indexOf(r[k]) < 0) return false; }
      else if (r[k] !== v) return false;
    }
    return true;
  }

  function filtrados() {
    var vista = S.vista ? VISTA[S.vista] : null;
    var q = S.q.trim().toUpperCase().replace(/\s+/g, '');
    var soloMostrar = vista && vista.todas ? false : S.soloMostrar;
    var out = S.registros.filter(function (r) {
      if (soloMostrar && !r.mostrar) return false;
      if (vista && !cumple(r, vista.f)) return false;
      if (!cumple(r, S.filtros)) return false;
      if (S.especie && r.especie !== S.especie) return false;
      if (S.desde && (r.fEnvio || '') < S.desde) return false;
      if (S.hasta && (r.fEnvio || '') > S.hasta) return false;
      if (q) {
        var texto = (r.id + ' ' + (r.comprador || '') + ' ' + (r.planta || '') + ' ' + (r.destino || '')).toUpperCase().replace(/\s+/g, '');
        if (texto.indexOf(q) < 0 && r.id.replace(/\D/g, '').indexOf(q.replace(/\D/g, '') || '§') < 0) return false;
      }
      return true;
    });
    var k = S.orden.k, dir = S.orden.dir;
    out.sort(function (a, b) {
      var x = a[k], y = b[k];
      if (x === y) return a.id < b.id ? -1 : 1;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (x < y ? -1 : 1) * dir;
    });
    return out;
  }

  // ------------------------------------------------------------------ pantallas

  function setTitulo(miga, titulo) {
    $('#miga').innerHTML = miga.map(function (m) { return m.href ? '<a href="' + m.href + '">' + esc(m.t) + '</a>' : '<span>' + esc(m.t) + '</span>'; }).join('<span>/</span>');
    $('#titulo').textContent = titulo;
    document.title = titulo + ' · Control de Descargas';
  }

  function avisosHtml() {
    var e = S.estado;
    if (!e) return '';
    var err = e.error && e.listo ? '<div class="th-alert th-alert--error" role="alert"><svg class="th-icon"><use href="#i-alerta"/></svg><span>' + esc(e.error) + '</span></div>' : '';
    return err + (e.avisos || []).map(function (a) {
      return '<div class="th-alert th-alert--aviso" role="status"><svg class="th-icon"><use href="#i-alerta"/></svg><span>' + esc(a) + (esSuperadmin() ? ' <a href="#/fuentes">Ver fuentes</a>' : '') + '</span></div>';
    }).join('');
  }

  // ---- Resumen (hoja "Control" de QlikView)
  function pantallaResumen() {
    setTitulo([{ t: 'Control de Descargas' }], 'Resumen');
    var R = S.registros;
    function cuenta(fil) { var n = 0, cam = 0, vag = 0; R.forEach(function (r) { if (fil(r)) { n++; if (r.ferroviaria === 'Si') vag++; else cam++; } }); return { n: n, cam: cam, vag: vag }; }
    var base = function (r) { return r.balanzaVirtual === 'No' && r.vueltaAOrigen === 'No'; };
    var bloques = [
      { t: 'Algoritmo sin descarga', d: 'En Algoritmo, sin descarga registrada.', vista: 'pend-algoritmo',
        c: cuenta(function (r) { return base(r) && r.descargada === 'No' && r.algoritmo === 'Si' && r.acondicionadora === 'No'; }) },
      { t: 'Williams sin descarga en Algoritmo', d: 'Williams las descargó y AFIP las confirmó, pero no están en Algoritmo.', vista: 'pend-williams',
        c: cuenta(function (r) { return base(r) && r.algoritmo === 'No' && r.williams === 'Si' && r.descargada === 'No' && r.afipEstado === 'CN'; }) },
      { t: 'AFIP sin Algoritmo', d: 'Confirmadas en AFIP que no están en Algoritmo ni Williams.', vista: 'afip',
        c: cuenta(function (r) { return base(r) && r.afip === 'Si' && r.algoritmo === 'No' && r.acondicionadora === 'No' && r.williams === 'No' && r.retiroProductor === 'No'; }) },
    ];
    var total = S.registros.filter(function (r) { return r.mostrar; }).length;
    var pend = S.registros.filter(function (r) { return r.mostrar && cumple(r, VISTA.pendientes.f); }).length;
    var kilos = S.registros.filter(function (r) { return r.errorPeso === 'Si'; }).length;
    var p = S.estado && S.estado.parametros;

    var html = avisosHtml();
    html += '<div class="th-page-header"><div><h2>Estado de las descargas</h2><p>CPs y CTG enviadas desde el ' + esc(fecha(p && p.desde)) +
      '. Las enviadas antes del ' + esc(fecha(p && p.fechaCorte)) + ' se dan por cerradas en Algoritmo y Williams.</p></div></div>';
    html += '<div class="th-kpis">' +
      kpi('CP/CTG en control', num(total), 'Presentes en Algoritmo, Williams o STOP', '#/general') +
      kpi('Pendientes de descarga', num(pend), 'Sin descarga ni motivo que la explique', '#/vista/pendientes', pend ? 'is-down' : 'is-up') +
      kpi('Diferencias de kilos', num(kilos), 'Williams distinto de Algoritmo', '#/vista/kilos', kilos ? 'is-down' : 'is-up') +
      '</div>';
    html += '<h2 class="th-section-title">Pendientes por fuente</h2><div class="cd-bloques">';
    bloques.forEach(function (b) {
      html += '<a class="th-card cd-bloque" href="#/vista/' + b.vista + '">' +
        '<div class="th-card__header"><div><h3 class="th-card__title">' + esc(b.t) + '</h3><p class="th-card__subtitle">' + esc(b.d) + '</p></div></div>' +
        '<div class="cd-bloque__total">' + num(b.c.n) + '</div>' +
        '<div class="cd-bloque__split"><span><svg class="th-icon"><use href="#i-camion"/></svg> Camión <strong>' + num(b.c.cam) + '</strong></span>' +
        '<span>Vagón <strong>' + num(b.c.vag) + '</strong></span></div>' +
        barra(b.c.cam, b.c.vag) + '</a>';
    });
    html += '</div>';

    // Presencia en cada fuente
    var fuentesCuenta = [
      ['Algoritmo', 'algoritmo'], ['Williams', 'williams'], ['STOP', 'stop'], ['AFIP', 'afip'],
    ].map(function (x) { return { t: x[0], n: S.registros.filter(function (r) { return r.mostrar && r.fuentes[{ algoritmo: 'alg', williams: 'wil', stop: 'stop', afip: 'afip' }[x[1]]] > 0; }).length }; });
    html += '<h2 class="th-section-title">CP/CTG por fuente</h2><section class="th-card"><div class="cd-fuentes-barras">';
    var max = Math.max.apply(null, fuentesCuenta.map(function (f) { return f.n; }).concat([1]));
    fuentesCuenta.forEach(function (f) {
      html += '<div class="cd-hbar"><span class="cd-hbar__t">' + esc(f.t) + '</span><span class="cd-hbar__track"><span class="cd-hbar__fill" style="width:' +
        (100 * f.n / max).toFixed(1) + '%"></span></span><span class="cd-hbar__n">' + num(f.n) + '</span></div>';
    });
    html += '</div></section>';
    $('#contenido').innerHTML = html;
  }

  function kpi(label, valor, sub, href, clase) {
    var tag = href ? 'a' : 'div';
    return '<' + tag + ' class="th-kpi' + (href ? ' cd-kpi" href="' + href : '') + '"><div class="th-kpi__label">' + esc(label) + '</div><div class="th-kpi__value">' + valor +
      '</div><div class="th-kpi__trend ' + (clase || '') + '">' + esc(sub) + '</div></' + tag + '>';
  }
  function barra(a, b) {
    var t = a + b || 1;
    return '<div class="cd-stack" aria-hidden="true"><span style="width:' + (100 * a / t) + '%" class="cd-stack__a"></span><span style="width:' + (100 * b / t) + '%" class="cd-stack__b"></span></div>';
  }

  // ---- Control general / vistas
  function pantallaGeneral(vistaId) {
    var vista = vistaId ? VISTA[vistaId] : null;
    if (S.vista !== (vista ? vista.id : null)) { S.vista = vista ? vista.id : null; S.pagina = 0; }
    setTitulo(vista ? [{ t: 'Controles', href: '#/general' }, { t: vista.t }] : [{ t: 'Control de Descargas', href: '#/resumen' }, { t: 'Control general' }],
      vista ? vista.t : 'Control general');

    var especies = {}; S.registros.forEach(function (r) { if (r.especie) especies[r.especie] = 1; });
    var html = avisosHtml();
    if (vista) {
      html += '<div class="th-alert th-alert--info cd-vista" role="status"><svg class="th-icon"><use href="#i-filtro"/></svg><span><strong>' + esc(vista.t) + '.</strong> ' +
        esc(vista.d) + ' <a href="#/general">Quitar vista</a></span></div>';
    }
    html += '<section class="th-card cd-filtros"><div class="th-toolbar">' +
      '<label class="th-field cd-buscar"><span class="th-label">Buscar CP, CTG, comprador o planta</span><input class="th-input" id="f-q" type="search" placeholder="Ej.: 10236606455 o 0005-12345678" value="' + esc(S.q) + '"></label>' +
      '<label class="th-field"><span class="th-label">Enviada desde</span><input class="th-input" id="f-desde" type="date" value="' + esc(S.desde) + '"></label>' +
      '<label class="th-field"><span class="th-label">Hasta</span><input class="th-input" id="f-hasta" type="date" value="' + esc(S.hasta) + '"></label>' +
      '<label class="th-field"><span class="th-label">Especie</span><select class="th-select" id="f-especie"><option value="">Todas</option>' +
      Object.keys(especies).sort().map(function (e) { return '<option' + (e === S.especie ? ' selected' : '') + '>' + esc(e) + '</option>'; }).join('') + '</select></label>' +
      '<div class="th-toolbar__actions"><button class="th-btn th-btn--secundario" type="button" id="f-limpiar">Limpiar filtros</button>' +
      '<button class="th-btn th-btn--secundario" type="button" id="f-csv"><svg class="th-icon"><use href="#i-descargar"/></svg>Exportar CSV</button></div>' +
      '</div>' +
      '<details class="cd-masfiltros"' + (Object.keys(S.filtros).some(function (k) { return S.filtros[k]; }) ? ' open' : '') + '><summary>Filtrar por indicador</summary><div class="cd-flagfiltros">' +
      FLAGS.map(function (f) {
        var v = S.filtros[f.k] || '';
        return '<label class="th-field"><span class="th-label" title="' + esc(f.largo) + '">' + esc(f.largo) + '</span><select class="th-select" data-flag="' + f.k + '">' +
          '<option value="">Todos</option><option value="Si"' + (v === 'Si' ? ' selected' : '') + '>Sí</option><option value="No"' + (v === 'No' ? ' selected' : '') + '>No</option></select></label>';
      }).join('') +
      '</div><label class="th-check"><input type="checkbox" id="f-mostrar"' + (S.soloMostrar ? ' checked' : '') + (vista && vista.todas ? ' disabled' : '') +
      '> Solo CP/CTG presentes en Algoritmo, Williams o STOP (como el tablero QlikView)</label></details>' +
      '</section>';
    html += '<div id="tabla"></div>';
    $('#contenido').innerHTML = html;

    var tq;
    $('#f-q').addEventListener('input', function (e) { clearTimeout(tq); tq = setTimeout(function () { S.q = e.target.value; S.pagina = 0; dibujarTabla(); }, 200); });
    $('#f-desde').addEventListener('change', function (e) { S.desde = e.target.value; S.pagina = 0; dibujarTabla(); });
    $('#f-hasta').addEventListener('change', function (e) { S.hasta = e.target.value; S.pagina = 0; dibujarTabla(); });
    $('#f-especie').addEventListener('change', function (e) { S.especie = e.target.value; S.pagina = 0; dibujarTabla(); });
    $('#f-mostrar').addEventListener('change', function (e) { S.soloMostrar = e.target.checked; S.pagina = 0; dibujarTabla(); });
    document.querySelectorAll('[data-flag]').forEach(function (s) {
      s.addEventListener('change', function () { S.filtros[s.dataset.flag] = s.value; S.pagina = 0; dibujarTabla(); });
    });
    $('#f-limpiar').addEventListener('click', function () {
      S.filtros = {}; S.q = ''; S.desde = ''; S.hasta = ''; S.especie = ''; S.soloMostrar = true; S.pagina = 0;
      if (S.vista) location.hash = '#/general'; else pantallaGeneral(null);
    });
    $('#f-csv').addEventListener('click', exportarCsv);
    dibujarTabla();
  }

  var COLUMNAS = [
    { k: 'id', t: 'CP / CTG' },
    { k: 'fEnvio', t: 'F. envío', fmt: fecha },
    { k: 'fDescarga', t: 'F. descarga', fmt: fecha },
  ].concat(FLAGS.filter(function (f) { return !f.oculta && f.k !== 'errorPeso'; }).map(function (f) { return { k: f.k, t: f.t, flag: true, title: f.largo }; }))
    .concat([
      { k: 'kgWilliams', t: 'Kg Williams', num: true },
      { k: 'kgAlgoritmo', t: 'Kg Algoritmo', num: true },
      { k: 'errorPeso', t: 'Alg ≠ Wil', flag: true, title: FLAG.errorPeso.largo },
      { k: 'especie', t: 'Especie' },
      { k: 'planta', t: 'Planta' },
      { k: 'comprador', t: 'Comprador / destinatario' },
    ]);

  function dibujarTabla() {
    var datos = filtrados();
    var paginas = Math.max(1, Math.ceil(datos.length / TAM_PAGINA));
    if (S.pagina >= paginas) S.pagina = paginas - 1;
    var ini = S.pagina * TAM_PAGINA;
    var filas = datos.slice(ini, ini + TAM_PAGINA);
    var cont = $('#tabla');
    if (!cont) return;
    if (!datos.length) {
      cont.innerHTML = '<div class="th-empty"><strong>No hay CP/CTG con estos filtros</strong>Probá quitar algún filtro o ampliar las fechas.</div>';
      return;
    }
    var h = '<div class="th-table-wrap cd-tabla"><table class="th-table"><thead><tr>' +
      COLUMNAS.map(function (c) {
        var activo = S.orden.k === c.k;
        return '<th class="' + (c.num ? 'num ' : '') + (c.flag ? 'cd-c ' : '') + '" ' + (c.title ? 'title="' + esc(c.title) + '"' : '') +
          ' aria-sort="' + (activo ? (S.orden.dir > 0 ? 'ascending' : 'descending') : 'none') + '"><button type="button" class="cd-orden" data-orden="' + c.k + '">' +
          esc(c.t) + (activo ? (S.orden.dir > 0 ? ' ▲' : ' ▼') : '') + '</button></th>';
      }).join('') + '</tr></thead><tbody>';
    filas.forEach(function (r) {
      h += '<tr>' + COLUMNAS.map(function (c) {
        var v = r[c.k];
        if (c.k === 'id') return '<td><button type="button" class="th-link cd-id" data-ficha="' + esc(r.id) + '">' + esc(fmtId(r)) + '</button>' +
          (r.observacion ? ' <span class="cd-obs" title="' + esc(r.observacion) + '">obs.</span>' : '') + '</td>';
        if (c.flag) return '<td class="cd-c">' + flagCelda(c.k, v) + '</td>';
        if (c.num) return '<td class="num">' + (v ? num(v) : '<span class="cd-tenue">0</span>') + '</td>';
        return '<td>' + esc(c.fmt ? c.fmt(v) : v) + '</td>';
      }).join('') + '</tr>';
    });
    h += '</tbody></table><div class="th-table__footer">Mostrando ' + num(ini + 1) + '–' + num(ini + filas.length) + ' de ' + num(datos.length) +
      '<div class="th-pager"><button class="th-btn th-btn--secundario th-btn--sm" type="button" data-pag="-1"' + (S.pagina === 0 ? ' disabled' : '') + '>Anterior</button>' +
      '<span class="cd-pagina">Página ' + (S.pagina + 1) + ' de ' + paginas + '</span>' +
      '<button class="th-btn th-btn--secundario th-btn--sm" type="button" data-pag="1"' + (S.pagina >= paginas - 1 ? ' disabled' : '') + '>Siguiente</button></div></div></div>';
    cont.innerHTML = h;
    cont.querySelectorAll('[data-orden]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.dataset.orden;
        S.orden = { k: k, dir: S.orden.k === k ? -S.orden.dir : (k === 'fEnvio' || k === 'fDescarga' || /^kg/.test(k) ? -1 : 1) };
        dibujarTabla();
      });
    });
    cont.querySelectorAll('[data-pag]').forEach(function (b) {
      b.addEventListener('click', function () { S.pagina += Number(b.dataset.pag); dibujarTabla(); cont.scrollIntoView({ block: 'start' }); });
    });
    cont.querySelectorAll('[data-ficha]').forEach(function (b) { b.addEventListener('click', function () { abrirFicha(b.dataset.ficha); }); });
  }

  function exportarCsv() {
    var datos = filtrados();
    var cols = [{ k: 'id', t: 'CP/CTG' }, { k: 'tipo', t: 'Tipo' }, { k: 'fEnvio', t: 'Fecha envío' }, { k: 'fDescarga', t: 'Fecha descarga' }, { k: 'fConfirmacion', t: 'Fecha confirmación AFIP' }]
      .concat(FLAGS.map(function (f) { return { k: f.k, t: f.largo }; }))
      .concat([{ k: 'kgWilliams', t: 'Kg Williams' }, { k: 'kgAlgoritmo', t: 'Kg Algoritmo' }, { k: 'afipEstado', t: 'Estado AFIP' }, { k: 'estadoWilliams', t: 'Estado Williams' },
        { k: 'especie', t: 'Especie' }, { k: 'cosecha', t: 'Cosecha' }, { k: 'planta', t: 'Planta' }, { k: 'destino', t: 'Destino' }, { k: 'comprador', t: 'Comprador / destinatario' }, { k: 'observacion', t: 'Observación' }]);
    var celda = function (v) { v = v === null || v === undefined ? '' : String(v); return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var lineas = [cols.map(function (c) { return celda(c.t); }).join(';')];
    datos.forEach(function (r) {
      lineas.push(cols.map(function (c) {
        var v = r[c.k];
        if (typeof v === 'number') v = String(v).replace('.', ',');
        if (/^f[A-Z]/.test(c.k)) v = fecha(v);
        if (v === 'Si') v = 'Sí';
        return celda(v);
      }).join(';'));
    });
    var blob = new Blob(['﻿' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    bajar(blob, 'control-descargas-' + (S.vista || 'general') + '-' + new Date().toISOString().slice(0, 10) + '.csv');
  }
  function bajar(blob, nombre) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  // ---- Ficha de una CP/CTG
  var SECCIONES = [
    ['algoritmo', 'Algoritmo · carta de porte'], ['egresos', 'Algoritmo · egreso de planta'], ['ingresos', 'Algoritmo · ingreso a planta'],
    ['williams', 'Williams'], ['stop', 'STOP'], ['afip', 'AFIP (WSCPE)'], ['acondicionadoras', 'Acondicionadoras'], ['balanzaVirtual', 'Balanza virtual'],
  ];

  function abrirFicha(id) {
    var dlg = $('#ficha');
    $('#ficha-titulo').textContent = id;
    $('#ficha-tipo').textContent = /^\d+$/.test(id) ? 'CTG' : 'Carta de porte';
    $('#ficha-cuerpo').innerHTML = '<div class="th-empty"><strong>Cargando…</strong></div>';
    if (!dlg.open) dlg.showModal();
    api('api/ficha/' + encodeURIComponent(id)).then(function (f) {
      var r = f.registro;
      var h = '<div class="cd-ficha__flags">' + FLAGS.map(function (fl) {
        return '<div class="cd-ficha__flag"><span class="th-label">' + esc(fl.largo) + '</span>' + flagCelda(fl.k, r[fl.k]) + '</div>';
      }).join('') + '</div>';
      h += '<div class="cd-ficha__datos">' +
        dato('Fecha envío', fecha(r.fEnvio)) + dato('Fecha descarga', fecha(r.fDescarga)) + dato('Confirmación AFIP', fecha(r.fConfirmacion)) +
        dato('Kg Algoritmo', num(r.kgAlgoritmo)) + dato('Kg Williams', num(r.kgWilliams)) + dato('Estado AFIP', r.afipEstado) +
        dato('Estado Williams', r.estadoWilliams) + dato('Especie / cosecha', [r.especie, r.cosecha].filter(Boolean).join(' · ')) +
        (r.observacion ? dato('Observación (planilla de filtro)', r.observacion) : '') + '</div>';
      SECCIONES.forEach(function (s) {
        var filas = f[s[0]] || [];
        h += '<section class="cd-ficha__sec"><h3>' + esc(s[1]) + ' <span class="th-badge">' + (filas.length ? filas.length + (filas.length === 1 ? ' registro' : ' registros') : 'Sin registros') + '</span></h3>';
        if (filas.length) {
          var claves = Object.keys(filas[0]);
          h += '<div class="th-table-wrap"><table class="th-table cd-kv"><tbody>' + claves.map(function (k) {
            return '<tr><th scope="row">' + esc(k) + '</th>' + filas.map(function (x) {
              var v = x[k];
              if (typeof v === 'number' && /^Kg/.test(k)) v = num(v);
              else if (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(v || '')) v = fecha(v) + (v.length > 10 ? ' ' + v.slice(11) : '');
              return '<td>' + esc(v) + '</td>';
            }).join('') + '</tr>';
          }).join('') + '</tbody></table></div>';
        }
        h += '</section>';
      });
      $('#ficha-cuerpo').innerHTML = h;
    }).catch(function (e) {
      $('#ficha-cuerpo').innerHTML = '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>' + esc(e.message) + '</div>';
    });
  }
  function dato(t, v) { return '<div class="th-datarow"><span class="th-datarow__label">' + esc(t) + '</span><span class="th-datarow__value">' + (v ? esc(v) : '—') + '</span></div>'; }

  // ---- Fuentes de datos
  function pantallaFuentes() {
    setTitulo([{ t: 'Sistema' }, { t: 'Fuentes de datos' }], 'Fuentes de datos');
    var e = S.estado;
    if (!e || !e.fuentes) { $('#contenido').innerHTML = '<div class="th-empty"><strong>Todavía no hay un cálculo terminado.</strong></div>'; return; }
    var h = avisosHtml();
    var b = e.bases || {};
    h += '<div class="th-page-header"><div><h2>Bases que alimentan el control</h2><p>Se leen directo de Oracle de Algoritmo' +
      (b.oracle ? ' (' + esc(b.oracle.dsn) + ', esquema ' + esc(b.oracle.esquema) + ')' : '') + ' y del MySQL de logística' +
      (b.mysql ? ' (' + esc(b.mysql.servidor) + ', base ' + esc(b.mysql.base) + ')' : '') + '. El control se recalcula cada ' +
      esc(e.minutosRecalculo) + ' minutos; el último cálculo tardó ' + esc(((e.duracionMs || 0) / 1000).toFixed(0)) + ' s.</p></div></div>';
    h += '<div class="th-table-wrap"><table class="th-table"><thead><tr><th>Fuente</th><th>Dato más nuevo</th><th class="num">Filas leídas</th><th class="num">Tiempo</th><th>Estado</th></tr></thead><tbody>';
    Object.keys(e.fuentes).forEach(function (k) {
      var f = e.fuentes[k];
      var st = f.error ? '<span class="th-status th-status--error">No se pudo leer</span>'
        : f.sinTabla ? '<span class="th-status th-status--neutro">No existe en la base</span>'
        : f.desactualizada ? '<span class="th-status th-status--aviso">Desactualizado</span>' : '<span class="th-status th-status--ok">Al día</span>';
      var ult = f.ultimoDatoIso ? fecha(f.ultimoDatoIso) + ' ' + f.ultimoDatoIso.slice(11, 16) : (f.conFecha ? '—' : 'Maestro');
      h += '<tr><td><strong>' + esc(k) + '</strong><div class="cd-tenue cd-ruta">' + esc(f.origen || '') + '</div></td><td>' + esc(ult) +
        '</td><td class="num">' + num(f.filasUsadas) + '</td><td class="num">' + esc(((f.ms || 0) / 1000).toFixed(1)) + ' s</td><td>' + st + (f.error ? '<div class="cd-tenue">' + esc(f.error) + '</div>' : '') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    var x = e.exclusiones;
    if (x) {
      h += '<h2 class="th-section-title">Planilla de exclusiones</h2><section class="th-card">' +
        dato('Planilla en uso', x.planilla ? x.planilla.archivo + ', cargada el ' + fechaHoraSql(x.planilla.fecha) + (x.planilla.usuario ? ' por ' + x.planilla.usuario : '') : x.total ? 'Filtro de CP.xlsx de la carpeta de red (todavía no se cargó ninguna en la app)' : 'Ninguna') +
        dato('Filas en la planilla', num(x.total)) + dato('Aplicadas', num(x.aplicables)) + dato('Sin aplicar', num(x.descartadas)) +
        (x.ejemplosDescartadas && x.ejemplosDescartadas.length ? '<p class="th-card__subtitle cd-mt">Ejemplos de filas sin aplicar: el CP no tiene el formato sucursal-número ni es un CTG, o la base no es ALG, WILLIAMS, AFIP, AFIP_COMMENT, STOP o TODAS.</p>' +
          '<div class="th-table-wrap"><table class="th-table"><thead><tr><th class="num">Fila</th><th>CP</th><th>Base</th><th>Motivo</th></tr></thead><tbody>' +
          x.ejemplosDescartadas.map(function (d) { return '<tr><td class="num">' + esc(d.fila) + '</td><td>' + esc(d.cp) + '</td><td>' + esc(d.base) + '</td><td>' + esc(d.motivo) + '</td></tr>'; }).join('') +
          '</tbody></table></div>' : '') +
        (esSuperadmin() ? '<p class="cd-mt"><a class="th-btn th-btn--secundario" href="#/exclusiones">Cargar o descargar la planilla</a></p>' : '') + '</section>';
    }
    $('#contenido').innerHTML = h;
  }

  // ------------------------------------------------------------------ navegación

  function marcarMenu(ruta) {
    document.querySelectorAll('.th-nav__link[aria-current]').forEach(function (a) { a.removeAttribute('aria-current'); });
    document.querySelectorAll('.is-parent-active').forEach(function (a) { a.classList.remove('is-parent-active'); });
    var a = document.querySelector('.th-nav a[href="#/' + ruta + '"]');
    if (a) {
      a.setAttribute('aria-current', 'page');
      var g = a.closest('.th-nav__group');
      if (g) g.querySelector(':scope > .th-nav__link').classList.add('is-parent-active');
    }
    var app = document.querySelector('.th-app');
    if (app.dataset.drawer === 'open') { app.dataset.drawer = 'closed'; document.body.style.overflow = ''; }
  }

  // Pantallas de superadmin (con Fuentes de datos): no dependen del cálculo ni se redibujan cuando termina.
  var RUTAS_SUPERADMIN = { exclusiones: pantallaExclusiones, usuarios: pantallaUsuarios, sso: pantallaSso };

  function render() {
    var partes = (location.hash.replace(/^#\/?/, '') || 'resumen').split('/');
    var ruta = partes[0];
    if (!S.yo) return;
    if (RUTAS_SUPERADMIN[ruta] && esSuperadmin()) {
      marcarMenu(ruta);
      RUTAS_SUPERADMIN[ruta]();
      return;
    }
    if (!S.registros.length && S.estado && !S.estado.listo) return; // sigue el mensaje de carga
    if (ruta === 'general') { marcarMenu('general'); pantallaGeneral(null); }
    else if (ruta === 'vista' && VISTA[partes[1]]) { marcarMenu('vista/' + partes[1]); pantallaGeneral(partes[1]); }
    else if (ruta === 'fuentes' && esSuperadmin()) { marcarMenu('fuentes'); pantallaFuentes(); }
    else if (ruta === 'ficha' && partes[1]) { marcarMenu('general'); pantallaGeneral(null); abrirFicha(decodeURIComponent(partes[1])); }
    else { marcarMenu('resumen'); pantallaResumen(); }
  }

  function chipActualizado() {
    var e = S.estado, chip = $('#chip-actualizado');
    if (!e) return;
    chip.classList.toggle('th-chip--aviso', !!(e.avisos && e.avisos.length) || !!e.error);
    chip.innerHTML = e.calculando && !e.listo ? 'Calculando…' : e.generado
      ? 'Actualizado ' + esc(fechaHora(e.generado)) + (e.calculando ? ' <small>(recalculando…)</small>' : '') : 'Sin datos';
    var n = (e.avisos || []).length, b = $('#menu-avisos');
    b.hidden = !n; b.classList.toggle('oculto', !n); b.textContent = n;
  }

  function cargarEstado() {
    return api('api/estado').then(function (e) { S.estado = e; chipActualizado(); return e; });
  }

  function cargarRegistros() {
    return api('api/registros').then(function (d) { S.registros = d.registros; S.generado = d.generado; });
  }

  var sondeo = null;
  function ciclo() {
    cargarEstado().then(function (e) {
      if (e.listo && e.generado !== S.generado) {
        return cargarRegistros().then(function () {
          // No redibujar si el usuario está escribiendo en un filtro
          var r0 = location.hash.replace(/^#\/?/, '').split('/')[0];
          var editando = document.activeElement && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);
          if (!editando && !RUTAS_SUPERADMIN[r0]) render();
        });
      }
      if (!e.listo && !/^#\/(exclusiones|usuarios|sso)/.test(location.hash)) {
        $('#contenido').innerHTML = e.error
          ? '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>No se pudo calcular el control: ' + esc(e.error) + '</div>'
          : '<div class="th-empty"><strong>Calculando el control…</strong>El primer cálculo lee Oracle de Algoritmo y el MySQL de logística; puede tardar un rato.</div>';
      }
    }).catch(function (err) {
      if (err.status === 401) return;
      $('#chip-actualizado').textContent = 'Sin conexión con el servidor';
      console.error(err);
    }).then(function () {
      clearTimeout(sondeo);
      if (!S.yo) return;
      sondeo = setTimeout(ciclo, S.estado && (S.estado.calculando || !S.estado.listo) ? 5000 : 60000);
    });
  }

  // ------------------------------------------------------------------ sesión (estándar SSO THSA, igual que ALG CORE)

  var TOKEN_KEY = 'control-descargas.token';
  function almacen(tipo) {
    return {
      get: function (k) { try { return window[tipo].getItem(k); } catch (e) { return null; } },
      set: function (k, v) { try { if (v == null) window[tipo].removeItem(k); else window[tipo].setItem(k, v); } catch (e) { /* sin storage */ } },
    };
  }
  var LS = almacen('localStorage'), SS = almacen('sessionStorage');

  // La vuelta de Microsoft llega a /login#token=… (o #error=…, #sso=no_disponible): se lee y se limpia la dirección.
  function leerFragmento() {
    var h = location.hash.slice(1), q = {};
    if (/(^|&)(token|error|sso)=/.test(h)) new URLSearchParams(h).forEach(function (v, k) { q[k] = v; });
    var ruta = location.pathname.replace(/\/login\/?$/, '/');
    if (q.token || q.error || q.sso || ruta !== location.pathname) {
      history.replaceState(null, '', ruta + (q.token || q.error || q.sso ? '#/resumen' : location.hash));
    }
    return q;
  }

  var ERR_LOGIN = {
    no_configurado: 'El ingreso con Microsoft no está configurado en este servidor. Entrá con usuario y contraseña o consultá con Sistemas.',
    microsoft: 'Microsoft no pudo completar el ingreso. Probá de nuevo.',
    estado_invalido: 'El intento de ingreso venció o ya se usó. Probá de nuevo.',
    sin_codigo: 'Microsoft no devolvió la autorización. Probá de nuevo.',
    sin_email: 'Tu cuenta de Microsoft no tiene un correo asociado. Consultá con Sistemas.',
    no_habilitado: 'Tu cuenta ({email}) todavía no está habilitada en Control de Descargas. Pedile el alta a Sistemas.',
    desactivado: 'Tu usuario ({email}) está desactivado. Consultá con Sistemas.',
    fallo_validacion: 'No se pudo validar tu ingreso con Microsoft. Probá de nuevo; si sigue pasando, consultá con Sistemas.',
    vencida: 'Tu sesión venció. Volvé a entrar.',
  };

  function errorLogin(msg) { var e = $('#login-error'); e.textContent = msg || ''; e.classList.toggle('oculto', !msg); }

  function pantallaLogin(frag) {
    frag = frag || {};
    var ok = !!(S.sso && S.sso.configurado);
    // Ingreso silencioso (prompt=none) una sola vez por pestaña: si ya hay sesión de Microsoft, entra sin pedir nada.
    if (ok && !frag.error && !frag.sso && !SS.get('sso-omitir')) {
      SS.set('sso-omitir', '1');
      $('#contenido').innerHTML = '<div class="th-empty"><strong>Conectando con Microsoft…</strong></div>';
      irAMicrosoft(true);
      return;
    }
    $('#login').classList.remove('oculto');
    errorLogin(frag.error ? (ERR_LOGIN[frag.error] || 'No se pudo entrar. Probá de nuevo.').replace('{email}', frag.email || 'sin correo') : '');
    var b = $('#btn-ms');
    b.disabled = !ok;
    b.classList.toggle('oculto', !!(S.sso && S.sso.activo === false));
    b.title = ok ? '' : 'El ingreso con Microsoft no está configurado en este servidor';
    $('.login__sep').textContent = b.classList.contains('oculto') ? 'Ingresá con tu usuario y contraseña' : 'o con usuario y contraseña';
    (ok ? b : $('#form-login [name=email]')).focus();
  }

  function irAMicrosoft(silencioso) {
    api('api/auth/entra/inicio' + (silencioso ? '?silencioso=1' : ''))
      .then(function (r) { location.assign(r.url); })
      .catch(function (e) { $('#login').classList.remove('oculto'); errorLogin(e.message); });
  }

  function entrar() {
    $('#login').classList.add('oculto'); errorLogin('');
    var y = S.yo, n = String(y.nombre || y.email || '?').trim();
    $('#u-name').textContent = n; $('#u-ini').textContent = n.charAt(0).toUpperCase();
    $('#u-role').textContent = esSuperadmin() ? 'Superadmin' : 'Usuario';
    $('#salir').classList.remove('oculto');
    document.querySelectorAll('.nav-superadmin').forEach(function (li) { li.classList.toggle('oculto', !esSuperadmin()); });
    if (!S.registros.length) $('#contenido').innerHTML = '<div class="th-empty"><strong>Cargando el control…</strong>El primer cálculo lee Oracle de Algoritmo y el MySQL de logística; puede tardar un rato.</div>';
    render();
    ciclo();
  }

  function cerrarSesion(motivo) {
    clearTimeout(sondeo);
    S.yo = null; S.token = ''; LS.set(TOKEN_KEY, null);
    S.registros = []; S.generado = null; S.estado = null;
    SS.set('sso-omitir', '1'); // que no vuelva a entrar solo con la sesión de Microsoft
    $('#salir').classList.add('oculto');
    document.querySelectorAll('.nav-superadmin').forEach(function (li) { li.classList.add('oculto'); });
    $('#u-name').textContent = 'Sin sesión'; $('#u-ini').textContent = '·'; $('#u-role').textContent = '';
    $('#chip-actualizado').textContent = '';
    if ($('#ficha').open) $('#ficha').close();
    $('#contenido').innerHTML = '';
    pantallaLogin(motivo ? { error: motivo } : {});
  }

  function iniciar() {
    var frag = leerFragmento();
    fetch('api/auth/entra/estado', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      .then(function (sso) {
        S.sso = sso;
        S.token = frag.token || LS.get(TOKEN_KEY) || '';
        return S.token ? api('api/auth/yo').catch(function () { return null; }) : null;
      })
      .then(function (yo) {
        S.yo = yo;
        if (!yo) { S.token = ''; LS.set(TOKEN_KEY, null); pantallaLogin(frag); return; }
        LS.set(TOKEN_KEY, S.token); SS.set('sso-omitir', null);
        entrar();
      });
  }

  // ------------------------------------------------------------------ administración: usuarios

  function fechaHoraSql(s) { return s ? fechaHora(String(s).replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')) : ''; }
  function estado(t, tipo) { return '<span class="th-status th-status--' + tipo + '">' + esc(t) + '</span>'; }
  var ORIGEN = { automatica: 'alta automática', directorio: 'alta desde el directorio', manual: 'alta manual', consola: 'alta por consola' };

  function pantallaUsuarios() {
    setTitulo([{ t: 'Sistema' }], 'Usuarios');
    var cont = $('#contenido');
    cont.innerHTML = '<div class="th-empty"><strong>Cargando usuarios…</strong></div>';
    api('api/usuarios').then(function (U) {
      if (location.hash.indexOf('#/usuarios') !== 0) return;
      var activos = U.filter(function (u) { return u.activo; }).length;
      var admins = U.filter(function (u) { return u.activo && u.rol === 'superadmin'; }).length;
      var filas = U.map(function (u) {
        var via = [u.vinculado_entra ? 'Microsoft' : '', u.tiene_password ? 'Contraseña' : ''].filter(Boolean).join(' · ');
        return '<tr' + (u.activo ? '' : ' class="cd-inactivo"') + '>' +
          '<td><strong>' + esc(u.nombre) + '</strong><div class="cd-tenue">' + esc(u.email) + ' · ' + esc(ORIGEN[u.alta_origen] || '') + '</div></td>' +
          '<td>' + esc(u.departamento || '—') + '</td>' +
          '<td>' + estado(u.rol === 'superadmin' ? 'Superadmin' : 'Usuario', u.rol === 'superadmin' ? 'info' : 'neutro') + '</td>' +
          '<td><select class="th-select" data-u-rol="' + u.id + '" aria-label="Regla de perfil de ' + esc(u.nombre) + '">' +
            '<option value="auto"' + (u.rol_manual ? '' : ' selected') + '>Automático (por departamento)</option>' +
            '<option value="superadmin"' + (u.rol_manual && u.rol === 'superadmin' ? ' selected' : '') + '>Fijo: superadmin</option>' +
            '<option value="usuario"' + (u.rol_manual && u.rol === 'usuario' ? ' selected' : '') + '>Fijo: usuario</option></select></td>' +
          '<td><label class="th-check"><input type="checkbox" data-u-activo="' + u.id + '"' + (u.activo ? ' checked' : '') + '> Activo</label></td>' +
          '<td>' + (via ? esc(via) : '<span class="cd-tenue">Microsoft (al primer ingreso)</span>') + '</td>' +
          '<td class="num">' + (esc(fechaHoraSql(u.ultimo_login_entra)) || '<span class="cd-tenue">—</span>') + '</td></tr>';
      }).join('');
      var ssoOk = S.sso && S.sso.configurado;
      cont.innerHTML =
        '<div class="th-kpis cd-mb">' + kpi('Usuarios activos', num(activos), '', null) + kpi('Superadmin', num(admins), '', null) + '</div>' +
        '<div class="th-alert th-alert--info cd-mb"><svg class="th-icon"><use href="#i-info"/></svg>Con perfil automático, quien es de un departamento o grupo configurado en Microsoft (SSO) entra como superadmin, con acceso completo. El resto entra como usuario: ve todo el control, sin fuentes de datos, exclusiones, usuarios ni configuración. Se recalcula en cada ingreso; un perfil fijo no cambia con el departamento.</div>' +
        '<div class="th-split"><div class="th-table-wrap"><table class="th-table cd-tabla-admin"><thead><tr><th>Persona</th><th>Departamento</th><th>Perfil</th><th>Regla de perfil</th><th>Estado</th><th>Ingresa con</th><th class="num">Último ingreso con Microsoft</th></tr></thead><tbody>' + filas + '</tbody></table></div>' +
        '<aside class="th-stack">' +
          '<section class="th-card"><div class="th-card__header"><h2 class="th-card__title">Agregar desde Microsoft</h2></div>' +
            (ssoOk ? '<label class="th-field"><span class="th-label">Buscar en el directorio</span><input class="th-input" id="dir-q" placeholder="Nombre o correo (mínimo 2 letras)" autocomplete="off"></label><div id="dir-res" class="th-stack cd-mt"></div>'
              : '<p class="cd-tenue">Disponible cuando el ingreso con Microsoft esté configurado y habilitado (Sistema → Microsoft (SSO)).</p>') +
          '</section>' +
          '<section class="th-card"><div class="th-card__header"><div><h2 class="th-card__title">Alta manual</h2><p class="th-card__subtitle">Para quien no está en el directorio o necesita contraseña.</p></div></div>' +
            '<form id="alta-manual" class="cd-form">' +
              '<label class="th-field"><span class="th-label">Correo</span><input class="th-input" name="email" type="email" required></label>' +
              '<label class="th-field"><span class="th-label">Nombre</span><input class="th-input" name="nombre"></label>' +
              '<label class="th-field"><span class="th-label">Perfil</span><select class="th-select" name="rol"><option value="">Automático</option><option value="superadmin">Superadmin</option><option value="usuario">Usuario</option></select></label>' +
              '<label class="th-field"><span class="th-label">Contraseña (opcional, 10 caracteres o más)</span><input class="th-input" name="password" type="password" autocomplete="new-password"></label>' +
              '<button class="th-btn th-btn--primario" type="submit">Agregar usuario</button></form></section>' +
        '</aside></div>';

      cont.querySelectorAll('[data-u-rol]').forEach(function (sel) {
        sel.addEventListener('change', function () { cambiarUsuario(sel.dataset.uRol, { rol: sel.value }); });
      });
      cont.querySelectorAll('[data-u-activo]').forEach(function (chk) {
        chk.addEventListener('change', function () { cambiarUsuario(chk.dataset.uActivo, { activo: chk.checked }); });
      });
      var q = $('#dir-q');
      if (q) q.addEventListener('input', function () { buscarDirectorio(q.value); });
      $('#alta-manual').addEventListener('submit', function (e) {
        e.preventDefault();
        var f = e.target;
        api('api/usuarios', { method: 'POST', body: { email: f.email.value.trim(), nombre: f.nombre.value.trim(), rol: f.rol.value || undefined, password: f.password.value || undefined } })
          .then(function () { toast('Usuario agregado'); pantallaUsuarios(); })
          .catch(function (err) { toast(err.message, true); });
      });
    }).catch(function (e) {
      cont.innerHTML = '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>' + esc(e.message) + '</div>';
    });
  }

  var dirTimer = null, dirRes = [];
  function buscarDirectorio(q) {
    clearTimeout(dirTimer);
    var box = $('#dir-res');
    if (q.trim().length < 2) { box.innerHTML = ''; return; }
    dirTimer = setTimeout(function () {
      box.innerHTML = '<p class="cd-tenue">Buscando…</p>';
      api('api/admin/entra/directorio?buscar=' + encodeURIComponent(q.trim())).then(function (r) {
        dirRes = r.resultados || [];
        box.innerHTML = dirRes.length ? dirRes.map(function (p, i) {
          return '<div class="th-datarow cd-dir"><span><strong>' + esc(p.nombre) + '</strong><br><span class="cd-tenue">' + esc(p.email) + ' · ' + esc(p.departamento || 'sin departamento') + '</span></span>' +
            (p.yaEnApp ? estado('Ya está', 'neutro') : '<button class="th-btn th-btn--secundario th-btn--sm" type="button" data-alta="' + i + '">Agregar (' + (p.rolSugerido === 'superadmin' ? 'superadmin' : 'usuario') + ')</button>') + '</div>';
        }).join('') : '<p class="cd-tenue">No hay coincidencias.</p>';
        box.querySelectorAll('[data-alta]').forEach(function (b) {
          b.addEventListener('click', function () {
            var p = dirRes[Number(b.dataset.alta)];
            b.disabled = true;
            api('api/usuarios', { method: 'POST', body: { email: p.email, nombre: p.nombre, departamento: p.departamento, entra_oid: p.oid } })
              .then(function () { toast(p.nombre + ' agregado'); pantallaUsuarios(); })
              .catch(function (err) { toast(err.message, true); b.disabled = false; });
          });
        });
      }).catch(function (e) { box.innerHTML = '<div class="th-alert th-alert--error">' + esc(e.message) + '</div>'; });
    }, 400);
  }

  function cambiarUsuario(id, body) {
    api('api/usuarios/' + id, { method: 'PUT', body: body })
      .then(function () { toast('Usuario actualizado'); })
      .catch(function (e) { toast(e.message, true); })
      .then(function () {
        if (Number(id) !== S.yo.id) return null;
        return api('api/auth/yo').then(function (y) { S.yo = y; }).catch(function () { /* sesión vencida: ya se mostró el ingreso */ });
      })
      .then(function () { if (S.yo) pantallaUsuarios(); });
  }

  // ------------------------------------------------------------------ administración: planilla de exclusiones

  function pantallaExclusiones() {
    setTitulo([{ t: 'Sistema' }], 'Exclusiones');
    $('#contenido').innerHTML = '<div class="th-empty"><strong>Cargando exclusiones…</strong></div>';
    cargarExclusiones();
  }
  function cargarExclusiones(resultado) {
    return api('api/exclusiones').then(function (d) { if (location.hash.indexOf('#/exclusiones') === 0) dibujarExclusiones(d, resultado); })
      .catch(function (e) { $('#contenido').innerHTML = '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>' + esc(e.message) + '</div>'; });
  }

  function dibujarExclusiones(d, resultado) {
    var cont = $('#contenido');
    var activa = d.cargas.filter(function (c) { return c.activa; })[0];
    var h = resultado ? '<div class="th-alert th-alert--ok cd-mb" role="status">' + esc(resultado) + '</div>' : '';
    if (!activa) h += '<div class="th-alert th-alert--aviso cd-mb"><svg class="th-icon"><use href="#i-alerta"/></svg><span>Todavía no se cargó ninguna planilla en la app. Mientras tanto, el control intenta leer la de la carpeta de red.</span></div>';
    if (activa) h += '<div class="th-kpis cd-mb">' + kpi('Filas en la planilla', num(activa.total), '', null) + kpi('Se aplican', num(activa.aplicables), '', null) + kpi('No se aplican', num(activa.sin_aplicar), activa.sin_aplicar ? 'Detalle al pie de la página' : '', null) + '</div>';
    h += '<section class="th-card cd-mb"><div class="th-card__header"><div><h2 class="th-card__title">Cargar planilla</h2>' +
      '<p class="th-card__subtitle">La planilla que cargues reemplaza completa a la que está en uso y el control se recalcula. Excel .xlsx con los títulos CP, Base y Observaciones en la primera fila (hoja Filtro). Bases válidas: ALG, WILLIAMS, AFIP, AFIP_COMMENT, STOP y TODAS.</p></div></div>' +
      '<form id="form-exclusiones" class="cd-form"><label class="th-field"><span class="th-label">Archivo</span><input class="th-input" type="file" name="archivo" accept=".xlsx" required></label>' +
      '<div class="th-toolbar__actions"><button class="th-btn th-btn--primario" type="submit">Cargar planilla</button>' +
      (activa ? '<button class="th-btn th-btn--secundario" type="button" data-bajar="' + activa.id + '">Descargar la que está en uso</button>' : '') + '</div></form></section>';
    if (d.cargas.length) {
      h += '<h2 class="th-section-title">Planillas cargadas</h2><div class="th-table-wrap"><table class="th-table"><thead><tr><th>Fecha</th><th>Archivo</th><th>Cargada por</th><th class="num">Filas</th><th class="num">Se aplican</th><th>Estado</th><th></th></tr></thead><tbody>' +
        d.cargas.map(function (c) {
          return '<tr><td>' + esc(fechaHoraSql(c.fecha)) + '</td><td>' + esc(c.archivo) + '</td><td>' + esc(c.usuario || '—') + (c.origen === 'consola' ? ' <span class="cd-tenue">(instalación)</span>' : '') +
            '</td><td class="num">' + num(c.total) + '</td><td class="num">' + num(c.aplicables) + '</td><td>' + (c.activa ? estado('En uso', 'ok') : estado('Anterior', 'neutro')) +
            '</td><td><button class="th-btn th-btn--secundario th-btn--sm" type="button" data-bajar="' + c.id + '">Descargar</button>' +
            (c.activa ? '' : ' <button class="th-btn th-btn--secundario th-btn--sm" type="button" data-usar="' + c.id + '">Volver a usar</button>') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    if (d.sinAplicar.length) {
      h += '<h2 class="th-section-title">Filas que no se aplican</h2><p class="cd-tenue cd-mb">El CP tiene que ser sucursal-número o un CTG, y la base, una de las válidas. Para corregirlas: descargá la planilla en uso, arreglá estas filas y volvé a cargarla.</p>' +
        '<div class="th-table-wrap cd-scroll" tabindex="0"><table class="th-table"><thead><tr><th class="num">Fila</th><th>CP</th><th>Base</th><th>Motivo</th></tr></thead><tbody>' +
        d.sinAplicar.map(function (f) { return '<tr><td class="num">' + esc(f.fila) + '</td><td>' + esc(f.cp) + '</td><td>' + esc(f.base) + '</td><td>' + esc(f.motivo) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    cont.innerHTML = h;

    function actualizar(texto) { clearTimeout(sondeo); sondeo = setTimeout(ciclo, 1000); return cargarExclusiones(texto); }
    $('#form-exclusiones').addEventListener('submit', function (e) {
      e.preventDefault();
      var a = e.target.archivo.files[0], b = e.target.querySelector('[type=submit]');
      if (!a) return;
      b.disabled = true; b.textContent = 'Cargando…';
      api('api/exclusiones', { method: 'POST', archivo: a }).then(function (r) {
        return actualizar('Planilla cargada: ' + num(r.total) + ' filas, ' + num(r.aplicables) + ' se aplican. Exclusiones nuevas: ' + num(r.agregadas) + '; quitadas: ' + num(r.quitadas) + '. El control se está recalculando.');
      }).catch(function (err) { toast(err.message, true); b.disabled = false; b.textContent = 'Cargar planilla'; });
    });
    cont.querySelectorAll('[data-bajar]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = d.cargas.filter(function (x) { return String(x.id) === b.dataset.bajar; })[0];
        api('api/exclusiones/' + c.id + '/archivo', { descarga: true }).then(function (blob) { bajar(blob, c.archivo); }).catch(function (err) { toast(err.message, true); });
      });
    });
    cont.querySelectorAll('[data-usar]').forEach(function (b) {
      b.addEventListener('click', function () {
        b.disabled = true;
        api('api/exclusiones/' + b.dataset.usar + '/usar', { method: 'POST' }).then(function () { return actualizar('Se volvió a la planilla elegida. El control se está recalculando.'); })
          .catch(function (err) { toast(err.message, true); b.disabled = false; });
      });
    });
  }

  // ------------------------------------------------------------------ administración: Microsoft (SSO)

  function pantallaSso() {
    setTitulo([{ t: 'Sistema' }], 'Microsoft (SSO)');
    var cont = $('#contenido');
    cont.innerHTML = '<div class="th-empty"><strong>Cargando configuración…</strong></div>';
    api('api/admin/entra-config').then(function (c) { if (location.hash.indexOf('#/sso') === 0) dibujarSso(c); })
      .catch(function (e) { cont.innerHTML = '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>' + esc(e.message) + '</div>'; });
  }

  function dibujarSso(c) {
    var cont = $('#contenido');
    function org(k) {
      return c.origen && c.origen[k] ? '<span class="cd-tenue"> · ' + (c.origen[k] === 'pantalla' ? 'cargado en esta pantalla' : 'tomado del archivo .env del servidor') + '</span>' : '';
    }
    var venc = c.dias_para_vencer == null ? ''
      : c.dias_para_vencer < 0 ? '<div class="th-alert th-alert--error cd-mb"><svg class="th-icon"><use href="#i-alerta"/></svg>El secreto venció el ' + esc(fecha(c.secret_vence)) + '. Nadie puede entrar con Microsoft hasta cargar uno nuevo.</div>'
      : c.dias_para_vencer <= 60 ? '<div class="th-alert th-alert--aviso cd-mb"><svg class="th-icon"><use href="#i-alerta"/></svg>El secreto vence el ' + esc(fecha(c.secret_vence)) + ' (en ' + num(c.dias_para_vencer) + ' días). Pedile a Sistemas uno nuevo y cargalo acá.</div>' : '';
    var est = c.configurado ? estado('Habilitado', 'ok')
      : !c.activo ? estado('Desactivado', 'neutro') + ' <span class="cd-tenue">' + ((c.faltan || []).length ? 'Además falta: ' + esc(c.faltan.join(', ')) : 'Los datos están completos; por ahora se entra solo con contraseña.') + '</span>'
      : estado('Incompleto', 'error') + ' <span class="cd-tenue">Falta: ' + esc((c.faltan || []).join(', ')) + '</span>';
    cont.innerHTML = venc +
      '<div class="th-split"><section class="th-card"><div class="th-card__header"><div><h2 class="th-card__title">Registro de la aplicación en Microsoft Entra ID</h2>' +
        '<p class="th-card__subtitle">Lo que se guarda acá tiene prioridad sobre el archivo .env del servidor. Los cambios rigen desde el próximo ingreso.</p></div></div>' +
      '<form id="form-sso" class="cd-form">' +
        '<label class="th-check"><input type="checkbox" name="entra_activo"' + (c.activo ? ' checked' : '') + '> Ingreso con Microsoft habilitado <span class="cd-tenue">(habilitalo recién cuando la URI de redirección esté registrada en Entra)</span></label>' +
        '<label class="th-field"><span class="th-label">Id. de directorio (inquilino)' + org('tenant_id') + '</span><input class="th-input" name="tenant_id" value="' + esc(c.tenant_id) + '" spellcheck="false"></label>' +
        '<label class="th-field"><span class="th-label">Id. de aplicación (cliente)' + org('client_id') + '</span><input class="th-input" name="client_id" value="' + esc(c.client_id) + '" spellcheck="false"></label>' +
        '<label class="th-field"><span class="th-label">Secreto de cliente' + org('secret') + '</span><input class="th-input" name="client_secret" type="password" autocomplete="new-password" placeholder="' + (c.secret_configurado ? 'Guardado (' + esc(c.secret_masked) + '). Dejalo vacío para no cambiarlo.' : 'Sin cargar') + '"></label>' +
        '<div class="th-grid th-grid--2">' +
          '<label class="th-field"><span class="th-label">Vencimiento del secreto</span><input class="th-input" name="secret_vence" type="date" value="' + esc(c.secret_vence || '') + '"></label>' +
          '<label class="th-field"><span class="th-label">Dirección pública de la app' + org('app_base_url') + '</span><input class="th-input" name="app_base_url" value="' + esc(c.app_base_url) + '" placeholder="https://controldescargas.tomashnos.com.ar"></label></div>' +
        '<label class="th-field"><span class="th-label">Departamentos de Microsoft con perfil superadmin (separados por coma)</span><input class="th-input" name="admin_departamentos" value="' + esc(c.admin_departamentos) + '"></label>' +
        '<label class="th-field"><span class="th-label">Grupos de Azure con perfil superadmin (opcional: Id. de objeto, separados por coma)</span><input class="th-input" name="superadmin_grupos" value="' + esc(c.superadmin_grupos) + '" placeholder="00000000-0000-0000-0000-000000000000" spellcheck="false"></label>' +
        '<label class="th-field"><span class="th-label">Dominios de la empresa (separados por coma)</span><input class="th-input" name="dominios_acceso" value="' + esc(c.dominios_acceso) + '" spellcheck="false"></label>' +
        '<label class="th-check"><input type="checkbox" name="alta_automatica"' + (c.alta_automatica ? ' checked' : '') + '> Dar acceso a todas las personas de esos dominios, sin alta previa <span class="cd-tenue">(los invitados externos necesitan alta en Usuarios)</span></label>' +
        '<div class="th-toolbar__actions"><button class="th-btn th-btn--primario" type="submit">Guardar</button><button class="th-btn th-btn--secundario" type="button" id="sso-probar">Probar conexión con Microsoft</button></div>' +
        '<div id="sso-prueba"></div></form></section>' +
      '<aside class="th-stack"><section class="th-card"><div class="th-card__header"><h2 class="th-card__title">Estado</h2></div>' +
        '<p>' + est + '</p>' +
        '<h3 class="th-label cd-mt">URI de redirección a registrar en Entra (plataforma Web)</h3>' +
        '<code class="cd-code">' + esc(c.redirect_uri || 'Cargá la dirección pública de la app') + '</code>' +
        '<p class="cd-tenue cd-mt">Permisos delegados: openid, profile, email y User.Read (para leer el departamento). Para buscar en el directorio desde Usuarios hace falta además el permiso de aplicación User.ReadBasic.All con consentimiento del administrador.</p>' +
      '</section></aside></div>';

    $('#form-sso').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target, body = {};
      ['tenant_id', 'client_id', 'app_base_url', 'admin_departamentos', 'superadmin_grupos', 'dominios_acceso'].forEach(function (n) {
        if (f[n].value.trim() !== String(c[n] == null ? '' : c[n])) body[n] = f[n].value.trim();
      });
      if (f.secret_vence.value !== (c.secret_vence || '')) body.secret_vence = f.secret_vence.value;
      if (f.client_secret.value.trim()) body.client_secret = f.client_secret.value.trim();
      if (f.alta_automatica.checked !== !!c.alta_automatica) body.alta_automatica = f.alta_automatica.checked;
      if (f.entra_activo.checked !== !!c.activo) body.entra_activo = f.entra_activo.checked;
      if (!Object.keys(body).length) { toast('No hay cambios para guardar.'); return; }
      api('api/admin/entra-config', { method: 'PUT', body: body })
        .then(function (nc) {
          toast('Configuración guardada'); dibujarSso(nc);
          return fetch('api/auth/entra/estado', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (s) { S.sso = s; });
        })
        .catch(function (err) { toast(err.message, true); });
    });
    $('#sso-probar').addEventListener('click', function () {
      var box = $('#sso-prueba');
      box.innerHTML = '<p class="cd-tenue">Probando…</p>';
      api('api/admin/entra-config/probar', { method: 'POST' }).then(function (r) {
        box.innerHTML = '<div class="th-alert th-alert--' + (r.ok ? 'ok' : 'error') + '">' + esc(r.mensaje) + '</div>';
      }).catch(function (e) { box.innerHTML = '<div class="th-alert th-alert--error">' + esc(e.message) + '</div>'; });
    });
  }

  // ------------------------------------------------------------------ arranque

  $('#menu-vistas').innerHTML = VISTAS.map(function (v) {
    return '<li><a class="th-nav__link" href="#/vista/' + v.id + '"><span class="th-nav__label">' + esc(v.t) + '</span></a></li>';
  }).join('');
  $('#ficha').addEventListener('click', function (e) { if (e.target === e.currentTarget || e.target.closest('[data-cerrar]')) $('#ficha').close(); });
  $('#btn-recalcular').addEventListener('click', function () {
    api('api/recalcular', { method: 'POST' })
      .then(function (e) { S.estado = e; chipActualizado(); clearTimeout(sondeo); sondeo = setTimeout(ciclo, 3000); })
      .catch(function (e) { if (e.status !== 401) toast(e.message, true); });
  });
  $('#btn-ms').addEventListener('click', function () { errorLogin(''); irAMicrosoft(false); });
  $('#form-login').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target, b = f.querySelector('button');
    b.disabled = true; errorLogin('');
    api('api/auth/login', { method: 'POST', body: { email: f.email.value.trim(), password: f.password.value } })
      .then(function (r) { S.token = r.token; return api('api/auth/yo'); })
      .then(function (y) { S.yo = y; LS.set(TOKEN_KEY, S.token); SS.set('sso-omitir', null); f.reset(); entrar(); })
      .catch(function (err) { S.token = ''; errorLogin(err.message); })
      .then(function () { b.disabled = false; });
  });
  $('#salir').addEventListener('click', function () { cerrarSesion(); });
  window.addEventListener('hashchange', render);
  iniciar();
})();
