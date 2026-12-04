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
    estado: null, registros: [], generado: null,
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

  function api(ruta, opciones) {
    return fetch(ruta, opciones).then(function (r) {
      return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; });
    });
  }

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
    if (!e || !e.avisos || !e.avisos.length) return '';
    return e.avisos.map(function (a) {
      return '<div class="th-alert th-alert--aviso" role="status"><svg class="th-icon"><use href="#i-alerta"/></svg><span>' + esc(a) + ' <a href="#/fuentes">Ver fuentes</a></span></div>';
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
    return '<a class="th-kpi cd-kpi" href="' + href + '"><div class="th-kpi__label">' + esc(label) + '</div><div class="th-kpi__value">' + valor +
      '</div><div class="th-kpi__trend ' + (clase || '') + '">' + esc(sub) + '</div></a>';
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
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'control-descargas-' + (S.vista || 'general') + '-' + new Date().toISOString().slice(0, 10) + '.csv';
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
    api('/api/ficha/' + encodeURIComponent(id)).then(function (f) {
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
    h += '<div class="th-page-header"><div><h2>Archivos que alimentan el control</h2><p>Se leen los QVD que genera QlikView en SRV-QV. El control se recalcula cada ' +
      esc(e.minutosRecalculo) + ' minutos; el último cálculo tardó ' + esc(((e.duracionMs || 0) / 1000).toFixed(0)) + ' s.</p></div></div>';
    h += '<div class="th-table-wrap"><table class="th-table"><thead><tr><th>Fuente</th><th>Generado</th><th class="num">Filas en el archivo</th><th class="num">Filas usadas</th><th>Estado</th></tr></thead><tbody>';
    Object.keys(e.fuentes).forEach(function (k) {
      var f = e.fuentes[k];
      var st = f.error ? '<span class="th-status th-status--error">No se pudo leer</span>'
        : f.desactualizada ? '<span class="th-status th-status--aviso">Desactualizado</span>' : '<span class="th-status th-status--ok">Al día</span>';
      h += '<tr><td><strong>' + esc(k) + '</strong><div class="cd-tenue cd-ruta">' + esc(f.archivo) + '</div></td><td>' + esc(f.creado ? fechaHora(f.creado) : '—') +
        '</td><td class="num">' + num(f.filasArchivo) + '</td><td class="num">' + num(f.filasUsadas) + '</td><td>' + st + (f.error ? '<div class="cd-tenue">' + esc(f.error) + '</div>' : '') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    var x = e.exclusiones;
    if (x) {
      h += '<h2 class="th-section-title">Planilla de exclusiones (Filtro de CP.xlsx)</h2><section class="th-card">' +
        dato('Filas en la planilla', num(x.total)) + dato('Aplicadas', num(x.aplicables)) + dato('Sin aplicar', num(x.descartadas)) +
        (x.ejemplosDescartadas && x.ejemplosDescartadas.length ? '<p class="th-card__subtitle cd-mt">Ejemplos de filas sin aplicar: el CP no tiene el formato sucursal-número ni es un CTG, o la base no es ALG, WILLIAMS, AFIP, AFIP_COMMENT, STOP o TODAS.</p>' +
          '<div class="th-table-wrap"><table class="th-table"><thead><tr><th>CP</th><th>Base</th><th>Motivo</th></tr></thead><tbody>' +
          x.ejemplosDescartadas.map(function (d) { return '<tr><td>' + esc(d.cp) + '</td><td>' + esc(d.base) + '</td><td>' + esc(d.motivo) + '</td></tr>'; }).join('') +
          '</tbody></table></div>' : '') + '</section>';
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

  function render() {
    var partes = (location.hash.replace(/^#\/?/, '') || 'resumen').split('/');
    var ruta = partes[0];
    if (!S.registros.length && S.estado && !S.estado.listo) return; // sigue el mensaje de carga
    if (ruta === 'general') { marcarMenu('general'); pantallaGeneral(null); }
    else if (ruta === 'vista' && VISTA[partes[1]]) { marcarMenu('vista/' + partes[1]); pantallaGeneral(partes[1]); }
    else if (ruta === 'fuentes') { marcarMenu('fuentes'); pantallaFuentes(); }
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
    b.hidden = !n; b.textContent = n;
  }

  function cargarEstado() {
    return api('/api/estado').then(function (e) { S.estado = e; chipActualizado(); return e; });
  }

  function cargarRegistros() {
    return api('/api/registros').then(function (d) { S.registros = d.registros; S.generado = d.generado; });
  }

  var sondeo = null;
  function ciclo() {
    cargarEstado().then(function (e) {
      if (e.listo && e.generado !== S.generado) {
        return cargarRegistros().then(function () {
          // No redibujar si el usuario está escribiendo en un filtro
          if (!document.activeElement || !/^(INPUT|SELECT)$/.test(document.activeElement.tagName)) render();
        });
      }
      if (!e.listo) {
        $('#contenido').innerHTML = e.error
          ? '<div class="th-alert th-alert--error"><svg class="th-icon"><use href="#i-alerta"/></svg>No se pudo calcular el control: ' + esc(e.error) + '</div>'
          : '<div class="th-empty"><strong>Calculando el control…</strong>El primer cálculo lee los QVD de QlikView y puede tardar cerca de un minuto.</div>';
      }
    }).catch(function (err) {
      $('#chip-actualizado').textContent = 'Sin conexión con el servidor';
      console.error(err);
    }).then(function () {
      clearTimeout(sondeo);
      sondeo = setTimeout(ciclo, S.estado && (S.estado.calculando || !S.estado.listo) ? 5000 : 60000);
    });
  }

  // ------------------------------------------------------------------ arranque

  $('#menu-vistas').innerHTML = VISTAS.map(function (v) {
    return '<li><a class="th-nav__link" href="#/vista/' + v.id + '"><span class="th-nav__label">' + esc(v.t) + '</span></a></li>';
  }).join('');
  $('#ficha').addEventListener('click', function (e) { if (e.target === e.currentTarget || e.target.closest('[data-cerrar]')) $('#ficha').close(); });
  $('#btn-recalcular').addEventListener('click', function () {
    api('/api/recalcular', { method: 'POST' }).then(function (e) { S.estado = e; chipActualizado(); clearTimeout(sondeo); sondeo = setTimeout(ciclo, 3000); });
  });
  window.addEventListener('hashchange', render);
  ciclo();
})();
