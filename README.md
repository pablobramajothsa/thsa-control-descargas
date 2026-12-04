# Control de Descargas

Reemplazo web del tablero QlikView **Control de Descargas** de Tomás Hnos. Uso interno.

Cruza cada carta de porte (CP física `SSSS-NNNNNNNN`) o CTG (CP electrónica, 11 dígitos) de los últimos 100 días contra
cuatro fuentes y marca qué falta:

| Fuente | De dónde sale | Qué aporta |
|---|---|---|
| **Algoritmo** | `CARTAS_DE_PORTE`, `EGRESOS_PLANTAS`, `INGRESOS_PLANTAS` (QVD del ERP) | CP de venta, descarga y kilos netos; vagón; ingresos a planta propia |
| **Williams** | `WILLIAMSDISCHARGE_V9` | Descarga informada por Williams Entregas y kilos netos finales |
| **STOP** | `STOP` + `STOP_HISTORY` | Turnos descargados |
| **AFIP** | `CPE` (WSCPE) | Estado de la CPE (confirmada, vuelta a origen, CUIT y especie/cosecha) |

## Contenido

| Ruta | Qué es |
|---|---|
| `Control de Descargas-PRJ/` | Exportación del tablero QlikView original (script de carga, hojas, objetos y marcadores). Es la especificación. |
| `server/` | Servidor Node sin dependencias: lee los QVD, calcula el control cada 15 minutos y sirve la API y la app. |
| `server/lib/qvd.js` | Lector de archivos QVD (lee solo los campos pedidos y filtra mientras decodifica). |
| `server/lib/control.js` | Lógica del control: traducción del `LoadScript.txt` de QlikView. |
| `server/lib/xlsx.js` | Lector mínimo de xlsx para la planilla de exclusiones `Filtro de CP.xlsx`. |
| `app/` | App web con la estructura front-end TH (menú lateral, paleta y tipografía de la marca). |

## Cómo correrlo

Requiere Node 20 o superior y acceso de lectura a `\\SRV-QV\D-QV\QLIKVIEW\APPS\`.

```powershell
node server/server.js
```

Abrí <http://localhost:3080>. El primer cálculo tarda cerca de un minuto (lee ~650 MB de QVD por la red); los siguientes
solo vuelven a leer los archivos que cambiaron.

Configuración opcional en `server/.env` (no se versiona):

| Variable | Por defecto | Qué es |
|---|---|---|
| `PUERTO` / `HOST` | `3080` / `127.0.0.1` | Dónde escucha. Para publicarlo en la red usar `HOST=0.0.0.0`. |
| `RUTA_QVD_BASE` | `//SRV-QV/D-QV/QLIKVIEW/APPS/COMMON/DATA/_BASE/` | QVD del ERP |
| `RUTA_QVD_LOGISTICA` | `…/_BASE/MYSQL/LOGISTICA/` | QVD de STOP, Williams y AFIP |
| `RUTA_EXCLUSIONES` | `…/INTERFACES/CONTROL DE DESCARGAS/Filtro de CP.xlsx` | Planilla de CPs excluidas |
| `DIAS_ATRAS` | `100` | Ventana de CPs (`vDaysBack`) |
| `DIAS_GRACIA` | `10` | CPs enviadas antes de *inicio + 10 días* se dan por cerradas (`vDateF`) |
| `MINUTOS_RECALCULO` | `15` | Frecuencia de recálculo |

## Pantallas

| App | Equivale en QlikView a |
|---|---|
| Resumen | Hoja *Control* (Algoritmo s/ descarga, Williams s/ descarga Algoritmo, AFIP ≠ Algoritmo, camión/vagón) |
| Control general | Hoja *Control General* (gráfico "Universo de CPs") con filtros, búsqueda y exportación CSV |
| Controles › … | Marcadores BM01–BM07: pendientes de descarga, pendientes en Algoritmo, pendientes de Williams, kilos, AFIP, CUIT, especie/cosecha |
| Ficha de CP/CTG | Hojas *Algoritmo*, *Stop*, *AFIP*, *Williams*, *Ingresos/Balanza virtual*: todas las filas de cada fuente para esa CP |
| Fuentes de datos | Hoja *Info* + estado de cada QVD y de la planilla de exclusiones |

## Diferencias con QlikView (a propósito)

Marcadas con `DIF:` en `server/lib/control.js`.

1. **Planilla de exclusiones más tolerante.** QlikView compara la columna *Base* tal cual: `AFIP ` (con espacio) o
   `ALGORITMO` no se aplican. Acá se quitan espacios, se ignoran mayúsculas y `ALGORITMO` vale como `ALG`.
2. **Egresos acotados a la ventana.** QlikView lee los ~600 mil egresos históricos; acá solo los de la ventana más 60 días,
   que son los únicos que pueden cruzar con CPs del período.
3. **Sin productos cartesianos.** QlikView une las fuentes por ID y agrega con `SUM(...) = SUM(COUNT)`; acá cada indicador se
   evalúa por fuente ("todas las filas de la fuente lo cumplen"), que da lo mismo en el caso normal de una fila por fuente
   y evita kilos multiplicados cuando hay varias.

## Hallazgos en los datos (4/12/2026)

- **AFIP no se actualiza desde el 3/7/2026.** `CPE.QVD` no se regenera desde esa fecha, así que hoy no hay datos de AFIP
  para la ventana: las columnas AFIP, CUIT, especie/cosecha y vuelta a origen salen vacías, y los controles
  "Williams sin descarga en Algoritmo" y "AFIP sin Algoritmo" dan 0. Pasa lo mismo en el tablero QlikView.
  `CTG.QVD` y `CTG_HISTORY.QVD` sí se actualizan, pero no tienen el estado de AFIP (`CN`).
- **STOP casi no aporta.** El historial de STOP no tiene turnos en estado 3 (*Descargado*) después de junio de 2026;
  solo cuentan los 243 de la tabla actual. Hay que confirmar si STOP dejó de marcar las descargas o si ahora usa otro estado.
- **739 de 3.698 filas de la planilla de exclusiones no se aplican**: CPs cargadas sin sucursal (por ejemplo `454352`)
  o bases mal escritas (`WLLIAMS`). Se listan en *Fuentes de datos*.
- La columna **Acond.** de QlikView marca las CPs que *ingresaron a planta propia sin egreso de Algoritmo* y **no** son de
  acondicionadora (las de acondicionadora quedan en "No"). Se mantuvo igual; conviene revisar el nombre con los usuarios.

## Próximos pasos

- Definir con Logística de dónde sale hoy el estado AFIP de las CPE (reemplazo de `CPE.QVD`).
- Ingreso con la cuenta de Microsoft (estándar SSO THSA, como el servidor de ALG CORE) e instalación como servicio en IIS.
- Pantallas por fuente que hoy solo están en la ficha: aplicaciones y contratos (hoja *Algoritmo*), acondicionadoras.
- Mantener las exclusiones desde la app en lugar de la planilla.
- Leer directo de Oracle/MySQL en lugar de los QVD, para no depender de las recargas de QlikView.
