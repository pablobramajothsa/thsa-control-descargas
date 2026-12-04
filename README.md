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
| `server/` | Servidor Node (Express): lee los QVD, calcula el control cada 15 minutos y sirve la API y la app con sesión. |
| `server/lib/qvd.js` | Lector de archivos QVD (lee solo los campos pedidos y filtra mientras decodifica). |
| `server/lib/control.js` | Lógica del control: traducción del `LoadScript.txt` de QlikView. |
| `server/lib/xlsx.js` | Lector mínimo de xlsx para la planilla de exclusiones `Filtro de CP.xlsx`. |
| `server/routes/`, `server/services/`, `server/middleware/`, `server/db.js` | Ingreso con Microsoft o contraseña, usuarios y roles: estándar SSO THSA, el mismo código que ALG CORE. |
| `server/instalar-servidor.ps1` | Instalador para Windows Server: Node, tarea programada, sitio de IIS con https. |
| `app/` | App web con la estructura front-end TH (menú lateral, paleta y tipografía de la marca). |

## Cómo correrlo

Requiere Node 20 o superior y acceso de lectura a `\\SRV-QV\D-QV\QLIKVIEW\APPS\`.

```powershell
cd server; npm install
```

```powershell
npm run crear-usuario -- persona@tomashnos.com.ar "Nombre Apellido" admin
```

(La contraseña se toma de la variable `CD_PASSWORD` o del cuarto argumento; 10 caracteres o más.)

```powershell
node server.js
```

Abrí <http://localhost:3080> y entrá con ese usuario. El primer cálculo tarda cerca de un minuto (lee ~650 MB de QVD
por la red); los siguientes solo vuelven a leer los archivos que cambiaron.

Configuración en `server/.env` (no se versiona; ver `server/.env.example`):

| Variable | Por defecto | Qué es |
|---|---|---|
| `PUERTO` / `HOST` | `3080` / `127.0.0.1` | Dónde escucha. Detrás de IIS queda en `127.0.0.1`; para entrar directo, `HOST=0.0.0.0`. |
| `JWT_SECRET` | efímero en desarrollo | Clave de las sesiones. **Obligatoria** con `NODE_ENV=production` (el instalador la genera). |
| `ENTRA_*`, `APP_BASE_URL` | apagado | Ingreso con Microsoft. Se puede cargar desde la app (*Sistema → Microsoft (SSO)*), que tiene prioridad. |
| `ADMIN_DEPARTAMENTOS` / `ADMIN_EMAILS` | `Sistemas` | Quién es administrador. |
| `ALTA_AUTOMATICA` | `0` | `1` = cualquiera de la organización que entre con Microsoft queda como usuario. |
| `LOG_FILE` / `DATA_DIR` | — / `server/data` | Log a archivo (para la tarea programada) y carpeta de la base SQLite. |
| `RUTA_QVD_BASE` | `//SRV-QV/D-QV/QLIKVIEW/APPS/COMMON/DATA/_BASE/` | QVD del ERP |
| `RUTA_QVD_LOGISTICA` | `…/_BASE/MYSQL/LOGISTICA/` | QVD de STOP, Williams y AFIP |
| `RUTA_EXCLUSIONES` | `…/INTERFACES/CONTROL DE DESCARGAS/Filtro de CP.xlsx` | Planilla de CPs excluidas |
| `DIAS_ATRAS` | `100` | Ventana de CPs (`vDaysBack`) |
| `DIAS_GRACIA` | `10` | CPs enviadas antes de *inicio + 10 días* se dan por cerradas (`vDateF`) |
| `MINUTOS_RECALCULO` | `15` | Frecuencia de recálculo |

## Ingreso y usuarios

Sigue el **estándar SSO THSA**, con el mismo código que el servidor de ALG CORE:

- **Microsoft (Entra ID)**: código de autorización + PKCE con cliente confidencial; el secreto queda en el servidor.
  Si ya hay sesión de Microsoft en el navegador, entra sin pedir nada (una vez por pestaña).
- **Usuario y contraseña**: convive con Microsoft; sirve para el primer administrador y para quien no está en el directorio.
- Sesión propia de la app (JWT de 24 h). En cada pedido se relee el usuario: desactivarlo o cambiarle el rol rige enseguida.
- **Roles**: *administrador* (departamento Sistemas o `ADMIN_EMAILS`) y *usuario*. Los dos ven todo el control; el
  administrador además gestiona usuarios y la configuración de Microsoft, y puede recalcular sin la espera de 2 minutos.
- **Alta de usuarios**: por defecto un administrador agrega a cada persona desde *Sistema → Usuarios* (búsqueda en el
  directorio de Microsoft o alta manual). Con *alta automática* entra cualquiera de la organización como usuario.
- Base `server/data/control-descargas.db`: usuarios, configuración y auditoría (quién entró, quién cambió qué).

Para habilitar Microsoft hay que registrar en Entra (plataforma Web) la URI `{APP_BASE_URL}/api/auth/entra/callback` y
cargar el Id. de aplicación y el secreto. La pantalla *Microsoft (SSO)* muestra la URI exacta, prueba el secreto y avisa
60 días antes de que venza. Permisos: `openid profile email User.Read` delegados; para buscar en el directorio, además
`User.ReadBasic.All` de aplicación con consentimiento del administrador.

## Instalación en el servidor (IIS)

En el servidor, con una copia de esta carpeta y PowerShell como administrador:

```powershell
.\server\instalar-servidor.ps1 -UrlPublica https://controldescargas.tomashnos.com.ar -CuentaServicio DOMINIO\cuenta -AdminEmail persona@tomashnos.com.ar -AdminNombre "Nombre Apellido"
```

- Instala Node si falta, copia la app a `C:\Apps\control-descargas`, instala dependencias y crea el `.env` con una clave
  de sesión nueva y Microsoft apagado. El `.env` queda legible solo por administradores, SYSTEM y la cuenta del servicio.
- Registra la tarea programada **Control de Descargas** (arranca con Windows y se reinicia si se cae).
- **Acceso a los QVD**: la tarea corre como `-CuentaServicio` (la contraseña se pide sin mostrarla y la guarda Windows) o,
  sin ese parámetro, como SYSTEM, que en la red es la cuenta del equipo (`SERVIDOR$`). Esa cuenta necesita lectura sobre
  `\SRV-QV\D-QV\QLIKVIEW\APPS\`. El instalador espera el primer cálculo y avisa si no pudo leer los QVD.
- Con `-UrlPublica https://…` arma el sitio de IIS **Control de Descargas** como proxy inverso (requiere URL Rewrite y
  ARR), enlaza el certificado del servidor (por ejemplo `*.tomashnos.com.ar`) y redirige http a https.
- Para actualizar, volver a correrlo: conserva `.env`, la base y los logs. Log en `C:\Apps\control-descargas\server\logs\servidor.log`.
- `-SinServicio` solo copia e instala (no requiere administrador); `-AbrirFirewall` publica Node directo, sin IIS.

## Pantallas

| App | Equivale en QlikView a |
|---|---|
| Resumen | Hoja *Control* (Algoritmo s/ descarga, Williams s/ descarga Algoritmo, AFIP ≠ Algoritmo, camión/vagón) |
| Control general | Hoja *Control General* (gráfico "Universo de CPs") con filtros, búsqueda y exportación CSV |
| Controles › … | Marcadores BM01–BM07: pendientes de descarga, pendientes en Algoritmo, pendientes de Williams, kilos, AFIP, CUIT, especie/cosecha |
| Ficha de CP/CTG | Hojas *Algoritmo*, *Stop*, *AFIP*, *Williams*, *Ingresos/Balanza virtual*: todas las filas de cada fuente para esa CP |
| Fuentes de datos | Hoja *Info* + estado de cada QVD y de la planilla de exclusiones |
| Sistema › Usuarios, Microsoft (SSO) | Solo administradores (no existía en QlikView) |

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
- Pedir a Sistemas el registro de la aplicación en Entra (o reutilizar el provisorio), el nombre DNS y la cuenta de servicio
  con lectura sobre `\SRV-QV`, e instalar en el servidor.
- Pantallas por fuente que hoy solo están en la ficha: aplicaciones y contratos (hoja *Algoritmo*), acondicionadoras.
- Mantener las exclusiones desde la app en lugar de la planilla.
- Leer directo de Oracle/MySQL en lugar de los QVD, para no depender de las recargas de QlikView.
