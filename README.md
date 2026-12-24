# Control de Descargas

Reemplazo web del tablero QlikView **Control de Descargas** de Tomás Hnos. Uso interno.

Cruza cada carta de porte (CP física `SSSS-NNNNNNNN`) o CTG (CP electrónica, 11 dígitos) de los últimos 100 días contra
cuatro fuentes y marca qué falta:

| Fuente | De dónde sale | Qué aporta |
|---|---|---|
| **Algoritmo** | Oracle ALG (`SYSADMIN`): `CARTAS_DE_PORTE`, `EGRESOS_PLANTAS`, `INGRESOS_PLANTAS`, `ENTIDADES`, `PLANTAS` | CP de venta, descarga y kilos netos; vagón; ingresos a planta propia |
| **Williams** | MySQL `logistica`: `williamsDischarge_v9` | Descarga informada por Williams Entregas y kilos netos finales |
| **STOP** | MySQL `logistica`: `stop` + `stop_history` | Turnos descargados |
| **AFIP** | MySQL `logistica`: `cpe` (WSCPE) y `species` | Estado de la CPE (confirmada, vuelta a origen, CUIT y especie/cosecha) |

Lee directo de las bases (solo lectura), sin pasar por los QVD de QlikView: el control queda al día con cada recálculo.

## Contenido

| Ruta | Qué es |
|---|---|
| `Control de Descargas-PRJ/` | Exportación del tablero QlikView original (script de carga, hojas, objetos y marcadores). Es la especificación. |
| `server/` | Servidor Node (Express): lee Oracle y MySQL, calcula el control cada 15 minutos y sirve la API y la app con sesión. |
| `server/lib/bases.js` | Conexiones de solo lectura a Oracle (ALG) y MySQL (logística); normaliza los valores como QlikView. |
| `server/lib/fuentes.js` | Consultas de cada fuente (mismos campos y filtros que el script de QlikView). |
| `server/lib/secretos.js`, `server/scripts/cifrarEnv.js` | Cifrado de usuarios, claves y secretos del `.env` con DPAPI de Windows. |
| `server/lib/control.js` | Lógica del control: traducción del `LoadScript.txt` de QlikView. |
| `server/lib/xlsx.js` | Lector mínimo de xlsx para la planilla de exclusiones. |
| `server/services/exclusiones.js`, `server/routes/exclusiones.js`, `server/scripts/importarExclusiones.js` | Carga, historial y descarga de la planilla de exclusiones. |
| `server/routes/`, `server/services/`, `server/middleware/`, `server/db.js` | Ingreso con Microsoft o contraseña, usuarios y roles: estándar SSO THSA, el mismo código que ALG CORE. |
| `server/instalar-servidor.ps1` | Instalador para Windows Server: Node, tarea programada, sitio de IIS con https. |
| `server/instalar-desde-git.ps1` | Instalador para correr en el servidor: descarga la última versión de GitHub e instala. |
| `server/scripts/empaquetar.ps1` | Arma `dist/instalar-control-descargas.ps1`: el instalador en un solo archivo, con la app adentro. |
| `app/` | App web con la estructura front-end TH (menú lateral, paleta y tipografía de la marca). |

## Cómo correrlo

Requiere Node 20 o superior, Windows, acceso de red a Oracle (`192.168.16.4:1521`) y MySQL (`192.168.16.14:3306`).
Oracle de Algoritmo es 11g: el driver necesita el **Oracle Instant
Client de 64 bits** (el 19 es el último que conecta con 11.2; también sirve un cliente completo 12.1 de 64 bits) en
`ORACLE_CLIENTE`.

```powershell
cd server; npm install
```

Copiá `.env.example` como `.env`, completá usuarios y claves de Oracle y MySQL, y cifralos:

```powershell
npm run cifrar-env
```

```powershell
npm run crear-usuario -- persona@tomashnos.com.ar "Nombre Apellido" superadmin
```

(La contraseña se toma de la variable `CD_PASSWORD` o del cuarto argumento; 10 caracteres o más.)

```powershell
node server.js
```

Abrí <http://localhost:3080> y entrá con ese usuario. Cada cálculo tarda unos 5 segundos.

Configuración en `server/.env` (no se versiona; ver `server/.env.example`). Usuarios, claves y secretos van cifrados:
`npm run cifrar-env` reemplaza los que estén en texto plano por `dpapi:…` (DPAPI de Windows, alcance equipo), que el
servidor descifra al arrancar. Solo se descifran en el equipo donde se cifraron: hay que cifrarlos en el servidor, y una
copia del `.env` no sirve en otra máquina. Para cambiar uno, poner el valor nuevo en texto plano y volver a cifrar.
(El secreto de Microsoft que se carga desde la app, en *Sistema → Microsoft (SSO)*, se guarda en la base SQLite, no en el `.env`.)

| Variable | Por defecto | Qué es |
|---|---|---|
| `PUERTO` / `HOST` | `3080` / `127.0.0.1` | Dónde escucha. Detrás de IIS queda en `127.0.0.1`; para entrar directo, `HOST=0.0.0.0`. |
| `JWT_SECRET` | efímero en desarrollo | Clave de las sesiones. **Obligatoria** con `NODE_ENV=production` (el instalador la genera). |
| `ENTRA_*`, `APP_BASE_URL` | apagado | Ingreso con Microsoft. Se puede cargar desde la app (*Sistema → Microsoft (SSO)*), que tiene prioridad. |
| `ADMIN_DEPARTAMENTOS` / `ADMIN_EMAILS` | `Sistemas, Tecnología` | Quién tiene el perfil superadmin (departamento de Entra, sin importar acentos ni mayúsculas). |
| `SUPERADMIN_GRUPOS` | — | Grupos de Azure (Id. de objeto) cuyos miembros también son superadmin |
| `DOMINIOS_ACCESO` | `tomashnos.com.ar` | Dominios de correo de la empresa |
| `ALTA_AUTOMATICA` | `1` | `1` = toda persona de `DOMINIOS_ACCESO` que entra con Microsoft queda como usuario (no los invitados externos). `0` = alta a cargo de un superadmin. |
| `LOG_FILE` / `DATA_DIR` | — / `server/data` | Log a archivo (para la tarea programada) y carpeta de la base SQLite. |
| `ORACLE_DSN` / `ORACLE_ESQUEMA` | `192.168.16.4:1521/BASE` / `SYSADMIN` | Oracle de Algoritmo |
| `ORACLE_USUARIO` / `ORACLE_CLAVE` | — | Usuario de solo lectura (cifrado) |
| `ORACLE_CLIENTE` | — | Carpeta del Oracle Instant Client de 64 bits (donde está `oci.dll`) |
| `MYSQL_HOST` / `MYSQL_PUERTO` / `MYSQL_BASE` | `192.168.16.14` / `3306` / `logistica` | MySQL de logística |
| `MYSQL_USUARIO` / `MYSQL_CLAVE` | — | Usuario de solo lectura (cifrado) |
| `MYSQL_TABLA_*` | `williamsDischarge_v9`, `stop`, … | Nombres de tabla, por si cambian |
| `RUTA_EXCLUSIONES` | `…/INTERFACES/CONTROL DE DESCARGAS/Filtro de CP.xlsx` | Planilla de la carga inicial; se usa mientras no haya ninguna cargada en la app |
| `DIAS_ATRAS` | `100` | Ventana de CPs (`vDaysBack`) |
| `DIAS_GRACIA` | `10` | CPs enviadas antes de *inicio + 10 días* se dan por cerradas (`vDateF`) |
| `MINUTOS_RECALCULO` | `15` | Frecuencia de recálculo |

## Ingreso y usuarios

Sigue el **estándar SSO THSA**, con el mismo código que el servidor de ALG CORE:

- **Microsoft (Entra ID)**: código de autorización + PKCE con cliente confidencial; el secreto queda en el servidor.
  Si ya hay sesión de Microsoft en el navegador, entra sin pedir nada (una vez por pestaña).
- **Usuario y contraseña**: convive con Microsoft; sirve para el primer superadmin y para quien no está en el directorio.
- Sesión propia de la app (JWT de 24 h). En cada pedido se relee el usuario: desactivarlo o cambiarle el rol rige enseguida.
- **Perfiles** (`server/services/roles.js`):

  | | superadmin | usuario |
  |---|---|---|
  | Quién | Departamentos Tecnología y Sistemas, `SUPERADMIN_GRUPOS` o `ADMIN_EMAILS` | El resto |
  | Resumen, control general, controles, fichas y exportar | Sí | Sí |
  | Recalcular | Sin espera | Cada 2 minutos |
  | Fuentes de datos (bases, tablas, errores) | Sí | No |
  | Exclusiones, usuarios y Microsoft (SSO) | Sí | No |

  El límite está en la API, no solo en el menú: al perfil *usuario* no le llegan servidores, tablas ni detalles de error.
  Hasta la versión 0.4 *superadmin* se llamaba *administrador*; la base se actualiza sola al arrancar y, por única vez,
  enciende el alta automática y suma Tecnología si la instalación venía sin eso.
- **Alta de usuarios (excepción al estándar)**: el estándar SSO THSA pide que no haya alta automática. En esta app, por
  decisión de Tecnología, está encendida: toda persona con cuenta `@tomashnos.com.ar` que entra con
  Microsoft queda como *usuario*, y como *superadmin* si su departamento en Entra es Sistemas o Tecnología. Los invitados externos
  del inquilino no entran solos: un superadmin los da de alta en *Sistema → Usuarios*. Se apaga desde
  *Sistema → Microsoft (SSO)* y ahí rige el estándar.
- Base `server/data/control-descargas.db`: usuarios, configuración y auditoría (quién entró, quién cambió qué).

Para habilitar Microsoft hay que registrar en Entra (plataforma Web) la URI `{APP_BASE_URL}/api/auth/entra/callback` y
cargar el Id. de aplicación y el secreto. La pantalla *Microsoft (SSO)* muestra la URI exacta, prueba el secreto y avisa
60 días antes de que venza. Permisos: `openid profile email User.Read` delegados; para buscar en el directorio, además
`User.ReadBasic.All` de aplicación con consentimiento del administrador.

## Instalación en el servidor (IIS)

Se instala con **un solo archivo**, de dos maneras. Las dos terminan corriendo `server\instalar-servidor.ps1` con los
mismos parámetros (también se puede correr ese directamente desde una copia de la carpeta del proyecto).

**Desde GitHub** (recomendado). Copiar al servidor `server\instalar-desde-git.ps1` y, en PowerShell como administrador:

```powershell
powershell -ExecutionPolicy Bypass -File .\instalar-desde-git.ps1 -UrlPublica https://controldescargas.tomashnos.com.ar -CuentaServicio DOMINIO\cuenta -AdminEmail persona@tomashnos.com.ar -AdminNombre "Nombre Apellido"
```

Instala git si falta (winget), clona la rama `main` de `github.com/pablobramajothsa/thsa-control-descargas` en una
carpeta temporal, instala y la borra; en `C:\Apps\control-descargas\origen-git.txt` queda qué commit se instaló. Como el
repositorio es privado, la primera vez git abre el ingreso a GitHub en el navegador y lo recuerda; con `-PedirToken` se
usa un token de GitHub de solo lectura, que no se guarda. `-Repositorio` y `-Rama` cambian el origen. Para actualizar,
volver a correrlo sin parámetros.

**Sin acceso a GitHub desde el servidor.** En la PC de desarrollo, desde `server\`, `npm run empaquetar` genera
`dist\instalar-control-descargas.ps1` (unos 530 KB), que lleva adentro `app\` y `server\` (nunca el `.env`, la base ni
`node_modules`). Se copia ese archivo y se corre igual que el anterior; verifica que el contenido no esté dañado.

- Antes: instalar el **Oracle Instant Client 19 de 64 bits** (Basic) en `C:\oracle\instantclient_19_29` (u otra carpeta
  con `-OracleCliente`) y el Visual C++ 2017+ x64 que pide. El instalador verifica que esté y que sea de 64 bits.
- Instala Node si falta, copia la app a `C:\Apps\control-descargas`, instala dependencias y crea el `.env` con una clave
  de sesión nueva y Microsoft apagado; pide los usuarios y claves de Oracle y MySQL (las claves sin mostrarlas) y los
  **cifra con DPAPI del servidor**. El `.env` queda legible solo por administradores, SYSTEM y la cuenta del servicio.
- Prueba la conexión de red con Oracle y MySQL.
- Registra la tarea programada **Control de Descargas** (arranca con Windows y se reinicia si se cae).
- La tarea corre como `-CuentaServicio` (la contraseña se pide sin mostrarla y la guarda Windows) o, sin ese parámetro,
  como SYSTEM. El instalador espera el primer cálculo y avisa si no pudo leer alguna tabla.
- **Carga inicial de exclusiones**: si la app no tiene ninguna planilla, el instalador copia `Filtro de CP.xlsx` de
  `\\SRV-QV` con la cuenta de quien instala. Si no tiene acceso, se carga desde *Sistema › Exclusiones*.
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
| Fuentes de datos | Hoja *Info* + estado de cada tabla (dato más nuevo, filas, tiempo) y de la planilla de exclusiones. Solo superadmin |
| Sistema › Exclusiones | Planilla `Filtro de CP.xlsx`: cargarla, descargarla, volver a una anterior y ver las filas que no se aplican. Solo superadmin |
| Sistema › Usuarios, Microsoft (SSO) | Solo superadmin (no existía en QlikView) |

## Diferencias con QlikView (a propósito)

Marcadas con `DIF:` en `server/lib/control.js`.

1. **Planilla de exclusiones más tolerante.** QlikView compara la columna *Base* tal cual: `AFIP ` (con espacio) o
   `ALGORITMO` no se aplican. Acá se quitan espacios, se ignoran mayúsculas y `ALGORITMO` vale como `ALG`.
2. **Lecturas acotadas a la ventana.** QlikView lee los ~600 mil egresos históricos y las tablas completas; acá cada
   consulta trae solo la ventana (egresos: la ventana más 60 días), que es lo único que puede cruzar con CPs del período.
3. **Sin productos cartesianos.** QlikView une las fuentes por ID y agrega con `SUM(...) = SUM(COUNT)`; acá cada indicador se
   evalúa por fuente ("todas las filas de la fuente lo cumplen"), que da lo mismo en el caso normal de una fila por fuente
   y evita kilos multiplicados cuando hay varias.

## Planilla de exclusiones

Se carga en *Sistema › Exclusiones* y queda en la base de la app, con el archivo original de cada carga. Desde la primera
carga **la app ya no lee la de `\\SRV-QV`**: un cambio hecho ahí (la que usa QlikView) hay que cargarlo también en la app.
Cada carga reemplaza completa a la anterior y recalcula el control. Desde la consola:
`npm run importar-exclusiones -- [--si-vacia] [ruta]`. La planilla no va al repositorio.

## Hallazgos en los datos (4/12/2026)

- **El QVD de AFIP estaba congelado.** `CPE.QVD` no se regeneraba desde el 3/7/2026, así que el tablero QlikView no
  mostraba AFIP para la ventana. Leyendo `logistica.cpe` directo, AFIP está al día: aparecen ~100 CTG que solo están en
  AFIP y ~120 CPs que ahora toman la fecha de envío de AFIP (antes vacía).
- **STOP tiene un hueco del 18/6/2026 al 26/11/2026** (revisado el 22/12/2026). `stop_history` no tiene ningún turno, en
  ningún estado, entre esas fechas; desde el 26/11 se carga de nuevo. Las CPs de ese período salen sin descarga en STOP.
- **739 de 3.698 filas de la planilla de exclusiones no se aplican**: CPs cargadas sin sucursal (por ejemplo `454352`)
  o bases mal escritas (`WLLIAMS`). Se listan en *Sistema › Exclusiones*.
- La columna **Acond.** de QlikView marca las CPs que *ingresaron a planta propia sin egreso de Algoritmo* y **no** son de
  acondicionadora (las de acondicionadora quedan en "No"). Se mantuvo igual; conviene revisar el nombre con los usuarios.

## Próximos pasos

- Pedir a Sistemas el registro de la aplicación en Entra (o reutilizar el provisorio), el nombre DNS, usuarios de solo
  lectura para Oracle y MySQL y la cuenta de servicio con lectura sobre `\\SRV-QV`; instalar el Instant Client 19 x64 e
  instalar en el servidor.
- Pantallas por fuente que hoy solo están en la ficha: aplicaciones y contratos (hoja *Algoritmo*), acondicionadoras.
- Editar las exclusiones una por una en la app (hoy se carga la planilla completa).
