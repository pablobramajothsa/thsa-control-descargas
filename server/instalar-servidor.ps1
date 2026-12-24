<#
.SYNOPSIS
  Instala o actualiza el servidor de Control de Descargas en un Windows Server (IIS + Node).

.DESCRIPTION
  Ejecutar en PowerShell como administrador, desde una copia del repositorio (por ejemplo, la carpeta copiada al
  servidor o un clon de git): toma app\ y server\ de la carpeta que contiene este script.
  1. Verifica Node.js 20 o superior (si falta, lo instala con winget o con el instalador oficial de nodejs.org).
  2. Copia app\ y server\ a la carpeta de destino. Conserva server\.env, server\data (la base) y server\logs.
  3. Instala las dependencias de producción.
  4. Si no existe server\.env, lo crea desde .env.example con una clave de sesión nueva, pide los usuarios y claves de
     Oracle (ALG) y del MySQL de logística, y deja el ingreso con Microsoft APAGADO (ENTRA_ACTIVO=0).
     Usuarios, claves y secretos quedan cifrados con DPAPI de este equipo (solo se descifran acá).
     Solo administradores, SYSTEM y la cuenta del servicio lo leen.
     Oracle de Algoritmo es 11g: hace falta el Oracle Instant Client 19 de 64 bits (-OracleCliente).
  5. Opcional: crea el primer administrador con contraseña (-AdminEmail). Si la app no tiene una planilla de
     exclusiones, carga la de \\SRV-QV con la cuenta de quien instala; después se cargan desde la app.
  6. Registra una tarea programada que levanta el servidor al iniciar Windows y lo reinicia si se cae.
     Corre como SYSTEM o, con -CuentaServicio, con una cuenta de dominio (la contraseña se pide sin mostrarla y la
     guarda Windows, no este script).
  7. Espera el primer cálculo y avisa si el servidor no pudo leer las bases o la planilla de exclusiones.
  8. Con -UrlPublica https: sitio de IIS para ese nombre que reenvía a Node, enlace https con el certificado
     del servidor que corresponda (por ejemplo *.tomashnos.com.ar) y redirección de http a https.
     Requiere los módulos URL Rewrite y Application Request Routing (ARR) de IIS.
  9. Sin -UrlPublica (sin IIS), Node queda publicado directo en la red, http://IP:puerto, con una regla de firewall.
     Al actualizar sin parámetros se conservan la dirección y el Instant Client de la instalación anterior.
  Se puede volver a correr para actualizar: detiene el servidor, copia lo nuevo y lo vuelve a levantar.

.EXAMPLE
  .\instalar-servidor.ps1 -UrlPublica https://controldescargas.tomashnos.com.ar -CuentaServicio TOMASHNOS\svc-controldescargas -AdminEmail persona@tomashnos.com.ar -AdminNombre "Nombre Apellido"

.EXAMPLE
  .\instalar-servidor.ps1 -UrlPublica https://controldescargas-test.tomashnos.com.ar
#>
[CmdletBinding()]
param(
  # Carpeta donde queda instalada la app.
  [string]$Destino = 'C:\Apps\control-descargas',
  # Puerto interno de Node.
  [int]$Puerto = 3080,
  # Dirección pública (https) con la que entran los usuarios. Arma la URI de redirección de Microsoft.
  [string]$UrlPublica = '',
  # Primer usuario superadmin (entra con contraseña mientras el ingreso con Microsoft esté apagado).
  [string]$AdminEmail = '',
  [string]$AdminNombre = '',
  # Cuenta de dominio con la que corre el servidor (DOMINIO\usuario). Vacío = SYSTEM.
  [string]$CuentaServicio = '',
  # Carpeta del Oracle Instant Client 19 de 64 bits (donde está oci.dll). Oracle de Algoritmo es 11g y el driver
  # de Node solo conecta con 11g a través de ese cliente.
  [string]$OracleCliente = 'C:\oracle\instantclient_19_29',
  # Nombre de la tarea programada.
  [string]$NombreTarea = 'Control de Descargas',
  # Sitio de IIS que reenvía todo a Node. Con -UrlPublica https se arma solo ('Control de Descargas', nombre de la dirección).
  [string]$SitioIIS = '',
  [string]$HostIIS = '',
  # Huella del certificado para el enlace https. Si no se indica, se busca en el almacén del equipo uno vigente
  # para el nombre (o comodín, por ejemplo *.tomashnos.com.ar) y se usa el que vence más tarde.
  [string]$CertThumbprint = '',
  # Publica Node directo en la red (todas las interfaces + firewall). Es lo que pasa sin -UrlPublica; con IIS, para ambos.
  [switch]$AbrirFirewall,
  # Solo copia, instala dependencias y arma el .env: no crea tarea, sitio ni firewall (no requiere administrador).
  [switch]$SinServicio,
  # No pregunta nada (el secreto de Microsoft queda vacío para cargarlo después; requiere no usar -CuentaServicio).
  [switch]$SinPreguntas
)

$ErrorActionPreference = 'Stop'
# Si la instalación se corta después de detener el servidor, se lo vuelve a levantar (con lo que haya quedado):
# un error no puede dejar la app caída.
$tareaDetenida = $false
trap {
  if ($tareaDetenida) {
    try {
      Start-ScheduledTask -TaskName $NombreTarea -ErrorAction Stop
      Write-Host "`n   La instalación se cortó: se volvió a levantar el servidor ('$NombreTarea')." -ForegroundColor Yellow
    } catch { Write-Host "`n   La instalación se cortó y no se pudo volver a levantar el servidor: Start-ScheduledTask '$NombreTarea'" -ForegroundColor Red }
  }
  break
}
$Origen = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Destino 'server'
function Paso([string]$t) { Write-Host "`n== $t" -ForegroundColor Green }
function Aviso([string]$t) { Write-Host "   $t" -ForegroundColor Yellow }
function Info([string]$t) { Write-Host "   $t" }
# Corre un programa externo mostrando su salida; los avisos que escribe en stderr (npm, winget) no cortan el script:
# se decide por el código de salida.
function Invoke-Nativo([string]$exe, [string[]]$argumentos) {
  $previo = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $exe @argumentos 2>&1 | ForEach-Object { Write-Host "   $_" } } finally { $ErrorActionPreference = $previo }
  return $LASTEXITCODE
}
function Texto-Plano([Security.SecureString]$s) {
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
}

$identidad = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
$esAdmin = $identidad.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $SinServicio -and -not $esAdmin) {
  throw 'Abrí PowerShell como administrador (o usá -SinServicio para solo copiar e instalar dependencias).'
}
# Instalación anterior: al actualizar sin parámetros se conservan el Instant Client y la dirección con que se publicó.
$envPrevio = @{}
$envPrevioPath = Join-Path $ServerDir '.env'
if (Test-Path $envPrevioPath) {
  foreach ($l in [IO.File]::ReadAllLines($envPrevioPath)) { if ($l -match '^\s*([A-Z0-9_]+)=(.*)$') { $envPrevio[$Matches[1]] = $Matches[2].Trim() } }
}
if (-not $PSBoundParameters.ContainsKey('OracleCliente')) {
  if ($envPrevio['ORACLE_CLIENTE']) { $OracleCliente = $envPrevio['ORACLE_CLIENTE'] }
  elseif (-not (Test-Path (Join-Path $OracleCliente 'oci.dll'))) {
    # Otro Instant Client 19 ya instalado en C:\oracle (por ejemplo instantclient_19_27): se usa el más nuevo.
    $hallado = Get-ChildItem 'C:\oracle' -Directory -Filter 'instantclient_19_*' -ErrorAction SilentlyContinue |
      Where-Object { Test-Path (Join-Path $_.FullName 'oci.dll') } |
      Sort-Object { [int]($_.Name -replace '^instantclient_19_', '' -replace '\D.*$', '') } -Descending | Select-Object -First 1
    if ($hallado) { $OracleCliente = $hallado.FullName }
  }
}
if (-not $UrlPublica -and $envPrevio['APP_BASE_URL'] -match '^https://' -and $envPrevio['APP_BASE_URL'] -notmatch '//localhost') {
  $UrlPublica = $envPrevio['APP_BASE_URL']
}

if ($CuentaServicio -and $SinPreguntas) { throw '-CuentaServicio necesita pedir la contraseña: no se puede usar con -SinPreguntas.' }
if ($CuentaServicio -and $CuentaServicio -notmatch '^[^\\]+\\[^\\]+$') { throw "La cuenta de servicio tiene que tener la forma DOMINIO\usuario (vino '$CuentaServicio')." }
if ($UrlPublica) {
  $u = $null
  if (-not [Uri]::TryCreate($UrlPublica, [UriKind]::Absolute, [ref]$u)) { throw "La dirección pública '$UrlPublica' no es válida." }
  if ($u.Scheme -ne 'https' -and $u.Host -ne 'localhost') { throw 'La dirección pública tiene que ser https (Microsoft no acepta http salvo en localhost).' }
  $UrlPublica = $UrlPublica.TrimEnd('/')
  # Dirección https real: se publica por IIS con ese nombre.
  if ($u.Scheme -eq 'https' -and $u.Host -ne 'localhost') {
    if (-not $HostIIS) { $HostIIS = $u.Host }
    if (-not $SitioIIS -and -not $SinServicio) { $SitioIIS = 'Control de Descargas' }
  }
}
# Sin sitio de IIS, Node se publica directo en la red (http://IP:puerto, con regla de firewall): si no, nadie podría entrar.
$directo = $AbrirFirewall -or (-not $SitioIIS -and -not $SinServicio)
function Get-IpLocal {
  # IPv4 de la placa activa que tiene puerta de enlace (la de la red de la empresa).
  $ip = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' } |
    ForEach-Object { $_.GetIPProperties() } |
    Where-Object { $_.GatewayAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and $_.Address.ToString() -ne '0.0.0.0' } } |
    ForEach-Object { $_.UnicastAddresses } |
    Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } |
    ForEach-Object { $_.Address.ToString() } | Select-Object -First 1
  if ($ip) { return $ip } else { return $env:COMPUTERNAME }
}

$hayCopia = (Test-Path (Join-Path $Origen 'app\index.html')) -and (Test-Path (Join-Path $Origen 'server\server.js'))
if (-not $hayCopia) {
  throw "No encuentro app\index.html y server\server.js junto a este script ($Origen). Copiá la carpeta completa del proyecto al servidor y corré el script desde su carpeta server\."
}

# ── 1. Node.js ─────────────────────────────────────────────────────────────────
Paso 'Node.js'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Info 'No está instalado: lo instalo con winget (Node.js LTS).'
    [void](Invoke-Nativo 'winget' @('install', '--id', 'OpenJS.NodeJS.LTS', '--source', 'winget', '--silent', '--accept-package-agreements', '--disable-interactivity'))
  } else {
    # Windows Server no trae winget: instalador oficial de nodejs.org, verificado con su SHA-256 publicado.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    $lts = (Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing) | Where-Object { $_.lts } | Select-Object -First 1
    $msiNombre = "node-$($lts.version)-x64.msi"
    $msi = Join-Path $env:TEMP $msiNombre
    Info "No está instalado: descargo Node.js $($lts.version) LTS de nodejs.org."
    Invoke-WebRequest -Uri "https://nodejs.org/dist/$($lts.version)/$msiNombre" -OutFile $msi -UseBasicParsing
    $sumas = (Invoke-WebRequest -Uri "https://nodejs.org/dist/$($lts.version)/SHASUMS256.txt" -UseBasicParsing).Content
    $esperado = (($sumas -split "`n") | Where-Object { $_ -match [regex]::Escape($msiNombre) + '$' } | Select-Object -First 1) -replace '\s.*$', ''
    if (-not $esperado -or (Get-FileHash $msi -Algorithm SHA256).Hash -ne $esperado.ToUpper()) { Remove-Item $msi -Force; throw 'El instalador de Node.js no coincide con el SHA-256 publicado; no se instala.' }
    $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$msi`"", '/qn', '/norestart') -Wait -PassThru
    Remove-Item $msi -Force -ErrorAction SilentlyContinue
    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "La instalación de Node.js terminó con código $($p.ExitCode)." }
  }
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'No se pudo instalar Node.js. Instalalo a mano desde https://nodejs.org.' }
}
$nodeExe = $node.Source
$version = (& $nodeExe --version).Trim()
if ([int]($version.TrimStart('v').Split('.')[0]) -lt 20) { throw "Hace falta Node.js 20 o superior; este servidor tiene $version." }
$npm = Join-Path (Split-Path $nodeExe) 'npm.cmd'
Info "Node $version en $nodeExe"

# Oracle Instant Client (64 bits): sin él no se puede leer Oracle 11g.
Paso 'Oracle Instant Client'
$oci = Join-Path $OracleCliente 'oci.dll'
if (-not (Test-Path $oci)) {
  throw ("No encuentro $oci. Descargá 'Instant Client Basic Light' 19 para Windows x64 de " +
    'https://www.oracle.com/database/technologies/instant-client/winx64-64-downloads.html, descomprimilo en ' +
    "$OracleCliente (o indicá la carpeta con -OracleCliente) y volvé a correr el script. También necesita el " +
    'Visual C++ Redistributable 2017 o posterior (x64).')
}
$bytesOci = [IO.File]::ReadAllBytes($oci)
$pe = [BitConverter]::ToInt32($bytesOci, 0x3c)
if ([BitConverter]::ToUInt16($bytesOci, $pe + 4) -ne 0x8664) { throw "$oci es de 32 bits: Node necesita el Instant Client de 64 bits." }
$bytesOci = $null
Info "Cliente de 64 bits en $OracleCliente."

# Contraseña de la cuenta de servicio: se pide al principio para no cortar la instalación a la mitad.
$passServicio = $null
if ($CuentaServicio -and -not $SinServicio) {
  Paso "Cuenta de servicio $CuentaServicio"
  $passServicio = Read-Host -AsSecureString "Contraseña de $CuentaServicio (la guarda el Programador de tareas de Windows)"
  if ($passServicio.Length -eq 0) { throw 'Sin la contraseña de la cuenta de servicio no se puede registrar la tarea.' }
}

# ── 2. Detener el servidor si ya estaba instalado ─────────────────────────────
if (-not $SinServicio) {
  $tarea = Get-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue
  if ($tarea) {
    Paso 'Deteniendo la versión instalada'
    Stop-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
    $tareaDetenida = $true
  }
}

# ── 3. Copia de archivos ──────────────────────────────────────────────────────
Paso "Copiando la app a $Destino"
New-Item -ItemType Directory -Force -Path $Destino | Out-Null
# /MIR deja el destino igual al origen. En server\ se excluyen la base (data), los logs, las dependencias y el .env,
# que no se tocan.
$comunes = @('/MIR', '/R:2', '/W:2', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
robocopy (Join-Path $Origen 'app') (Join-Path $Destino 'app') @comunes | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Falló la copia de app (robocopy devolvió $LASTEXITCODE)." }
robocopy (Join-Path $Origen 'server') $ServerDir @comunes /XD node_modules data logs /XF .env | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Falló la copia de server (robocopy devolvió $LASTEXITCODE)." }
$global:LASTEXITCODE = 0
foreach ($d in 'data', 'logs') { New-Item -ItemType Directory -Force -Path (Join-Path $ServerDir $d) | Out-Null }
Info 'Archivos copiados.'

# ── 4. Dependencias ───────────────────────────────────────────────────────────
Paso 'Instalando dependencias (requiere salida a internet hacia registry.npmjs.org)'
Push-Location $ServerDir
try {
  if ((Invoke-Nativo $npm @('ci', '--omit=dev', '--no-fund', '--no-audit')) -ne 0) { throw 'npm ci falló. Revisá la salida de arriba (proxy, permisos o conexión).' }
  if ((Invoke-Nativo $nodeExe @('-e', "const D=require('better-sqlite3'); new D(':memory:').close(); console.log('Base SQLite lista.')")) -ne 0) { throw 'better-sqlite3 no cargó. Puede faltar su binario: corré "npm rebuild better-sqlite3" en ' + $ServerDir }
} finally { Pop-Location }

# ── 5. Configuración (.env) ───────────────────────────────────────────────────
Paso 'Configuración'
$envPath = Join-Path $ServerDir '.env'
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Set-Clave([string[]]$lineas, [string]$clave, [string]$valor) {
  $hecho = $false
  $salida = foreach ($l in $lineas) {
    if ($l -match "^\s*#?\s*$clave=") { $hecho = $true; "$clave=$valor" } else { $l }
  }
  if (-not $hecho) { $salida = @($salida) + "$clave=$valor" }
  return , @($salida)
}
$hostNode = '127.0.0.1'
if ($directo) { $hostNode = '0.0.0.0' }
if (-not (Test-Path $envPath)) {
  $lineas = [IO.File]::ReadAllLines((Join-Path $ServerDir '.env.example'), $utf8)
  $bytes = New-Object byte[] 48
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $jwt = -join ($bytes | ForEach-Object { '{0:x2}' -f $_ })
  $base = $UrlPublica
  if (-not $base) { $base = if ($directo) { "http://$(Get-IpLocal):$Puerto" } else { "http://localhost:$Puerto" } }
  $lineas = Set-Clave $lineas 'PUERTO' "$Puerto"
  $lineas = Set-Clave $lineas 'HOST' $hostNode
  $lineas = Set-Clave $lineas 'NODE_ENV' 'production'
  $lineas = Set-Clave $lineas 'JWT_SECRET' $jwt
  $lineas = Set-Clave $lineas 'APP_BASE_URL' $base
  $lineas = Set-Clave $lineas 'ENTRA_ACTIVO' '0'
  $lineas = Set-Clave $lineas 'LOG_FILE' 'logs/servidor.log'
  $lineas = Set-Clave $lineas 'ORACLE_CLIENTE' $OracleCliente
  if (-not $SinPreguntas) {
    # Usuarios de solo lectura de las bases. Las claves no se muestran ni quedan en el historial.
    $u = Read-Host 'Usuario de Oracle (ALG, solo lectura sobre SYSADMIN)'
    if ($u) { $lineas = Set-Clave $lineas 'ORACLE_USUARIO' $u.Trim() }
    $plano = Texto-Plano (Read-Host -AsSecureString 'Clave de Oracle')
    if ($plano) { $lineas = Set-Clave $lineas 'ORACLE_CLAVE' $plano }
    $u = Read-Host 'Usuario del MySQL de logística (solo lectura sobre la base logistica)'
    if ($u) { $lineas = Set-Clave $lineas 'MYSQL_USUARIO' $u.Trim() }
    $plano = Texto-Plano (Read-Host -AsSecureString 'Clave de MySQL')
    if ($plano) { $lineas = Set-Clave $lineas 'MYSQL_CLAVE' $plano }
    $sec = Read-Host -AsSecureString 'Secreto de cliente de Microsoft (Enter para cargarlo después desde la app)'
    $plano = Texto-Plano $sec
    if ($plano) { $lineas = Set-Clave $lineas 'ENTRA_CLIENT_SECRET' $plano }
    $plano = $null
  }
  [IO.File]::WriteAllLines($envPath, $lineas, $utf8)
  Info "Creado $envPath con una clave de sesión nueva. Ingreso con Microsoft: apagado (ENTRA_ACTIVO=0)."
} else {
  $lineas = [IO.File]::ReadAllLines($envPath, $utf8)
  if ($UrlPublica) { $lineas = Set-Clave $lineas 'APP_BASE_URL' $UrlPublica; Info "APP_BASE_URL actualizada a $UrlPublica." }
  if ($lineas -match '^\s*ADMIN_DEPARTAMENTOS=\s*Sistemas\s*$') {
    # .env de las primeras versiones: solo Sistemas administraba y no había alta automática. Al cambiar el valor,
    # esto corre una sola vez: lo que se configure después se respeta.
    $lineas = Set-Clave $lineas 'ADMIN_DEPARTAMENTOS' 'Sistemas, Tecnología'
    $lineas = Set-Clave $lineas 'ALTA_AUTOMATICA' '1'
    Info 'Perfiles: Sistemas y Tecnología entran como superadmin; el resto de Tomás Hnos., como usuario.'
  }
  if (-not ($lineas -match '^\s*LOG_FILE=')) { $lineas = Set-Clave $lineas 'LOG_FILE' 'logs/servidor.log' }
  if (-not ($lineas -match "^\s*PUERTO=$Puerto\s*$")) { $lineas = Set-Clave $lineas 'PUERTO' "$Puerto" }
  if ($PSBoundParameters.ContainsKey('OracleCliente') -or -not ($lineas -match '^\s*ORACLE_CLIENTE=.+')) { $lineas = Set-Clave $lineas 'ORACLE_CLIENTE' $OracleCliente }
  foreach ($k in 'ORACLE_USUARIO', 'ORACLE_CLAVE', 'MYSQL_USUARIO', 'MYSQL_CLAVE') {
    if (-not ($lineas -match "^\s*$k=.+")) { Aviso "Falta $k en el .env: completalo y reiniciá la tarea '$NombreTarea'." }
  }
  if ($directo) {
    $lineas = Set-Clave $lineas 'HOST' $hostNode
    if (-not $UrlPublica -and ($lineas -match '^\s*APP_BASE_URL=http://(localhost|127\.0\.0\.1)')) {
      $lineas = Set-Clave $lineas 'APP_BASE_URL' "http://$(Get-IpLocal):$Puerto"
    }
  } elseif ($SitioIIS -and -not ($lineas -match '^\s*HOST=127\.0\.0\.1\s*$')) {
    # Pasa de publicarse por IP a publicarse por IIS: Node vuelve a escuchar solo en este equipo.
    $lineas = Set-Clave $lineas 'HOST' '127.0.0.1'
    Info 'Node escucha solo en este equipo: se entra por IIS.'
  }
  [IO.File]::WriteAllLines($envPath, $lineas, $utf8)
  Info 'Se conserva el .env existente.'
}
# Usuarios, claves y secretos quedan cifrados con DPAPI de este equipo ("dpapi:…"): una copia del .env no sirve en otro.
# Los valores que ya estaban cifrados no se tocan; si alguien cargó uno en texto plano, se cifra ahora.
Push-Location $ServerDir
try {
  if ((Invoke-Nativo $nodeExe @('scripts/cifrarEnv.js')) -ne 0) { throw 'No se pudieron cifrar las credenciales del .env (scripts\cifrarEnv.js).' }
} finally { Pop-Location }
if ($esAdmin) {
  # El .env tiene el secreto de Microsoft y la clave de sesión: solo administradores, SYSTEM y la cuenta del servicio.
  $permisos = @($envPath, '/inheritance:r', '/grant:r', '*S-1-5-32-544:F', '*S-1-5-18:F')
  if ($CuentaServicio) { $permisos += "${CuentaServicio}:R" }
  if ((Invoke-Nativo 'icacls' $permisos) -ne 0) { throw 'No se pudieron restringir los permisos del .env.' }
  Info ".env protegido: solo lo leen administradores, SYSTEM$(if ($CuentaServicio) { " y $CuentaServicio" })."
  if ($CuentaServicio) {
    # La cuenta del servicio escribe la base y el log.
    foreach ($d in 'data', 'logs') {
      if ((Invoke-Nativo 'icacls' @((Join-Path $ServerDir $d), '/grant', "${CuentaServicio}:(OI)(CI)M")) -ne 0) { throw "No se pudo dar permiso de escritura en server\$d a $CuentaServicio." }
    }
    Info "$CuentaServicio puede escribir en server\data y server\logs."
  }
} else {
  Aviso 'Sin permisos de administrador no se restringió el acceso al .env.'
}

# Conexión de red con las bases (desde este equipo).
$valores = @{}
foreach ($l in [IO.File]::ReadAllLines($envPath, $utf8)) { if ($l -match '^\s*([A-Z0-9_]+)=(.*)$') { $valores[$Matches[1]] = $Matches[2].Trim() } }
$destinos = @()
$dsn = if ($valores['ORACLE_DSN']) { $valores['ORACLE_DSN'] } else { '192.168.16.4:1521/BASE' }
if ($dsn -match '^(?://)?([\w.-]+)(?::(\d+))?[/:]') { $destinos += , @('Oracle ALG', $Matches[1], $(if ($Matches[2]) { [int]$Matches[2] } else { 1521 })) }
$mh = if ($valores['MYSQL_HOST']) { $valores['MYSQL_HOST'] } else { '192.168.16.14' }
$mp = if ($valores['MYSQL_PUERTO']) { [int]$valores['MYSQL_PUERTO'] } else { 3306 }
$destinos += , @('MySQL logística', $mh, $mp)
foreach ($d in $destinos) {
  $c = New-Object Net.Sockets.TcpClient
  try { $ok = $c.ConnectAsync($d[1], $d[2]).Wait(5000) } catch { $ok = $false } finally { $c.Close() }
  if ($ok) { Info "$($d[0]) responde en $($d[1]):$($d[2])." } else { Aviso "$($d[0]) no responde en $($d[1]):$($d[2]) desde este servidor (firewall o red)." }
}

# ── 6. Primer administrador ───────────────────────────────────────────────────
if (-not $AdminEmail -and -not $SinPreguntas) {
  # Sin ningún usuario no se puede entrar (Microsoft está apagado): se pide el primer administrador.
  $dirDatos = if ($valores['DATA_DIR']) { $valores['DATA_DIR'] } else { 'data' }
  Push-Location $ServerDir
  try { $cantidad = [int](& $nodeExe 'scripts/contarUsuarios.js' $dirDatos | Select-Object -Last 1) } catch { $cantidad = 0 } finally { Pop-Location }
  if ($cantidad -eq 0) {
    Paso 'Primer administrador'
    Info 'Todavía no hay usuarios: creá el administrador que va a entrar con usuario y contraseña.'
    $AdminEmail = (Read-Host 'Correo del administrador (Enter para omitir)').Trim()
    if ($AdminEmail) { $AdminNombre = (Read-Host 'Nombre y apellido').Trim() }
  }
}
if ($AdminEmail) {
  Paso "Administrador $AdminEmail"
  if (-not $AdminNombre) { $AdminNombre = $AdminEmail }
  # Se vuelve a pedir hasta que sea válida y coincida: un error acá no tiene que cortar la instalación.
  $clave = $null
  for ($intento = 1; $intento -le 3 -and -not $clave; $intento++) {
    $c1 = Texto-Plano (Read-Host -AsSecureString 'Contraseña (10 caracteres o más)')
    if ($c1.Length -lt 10) { Aviso "Tiene $($c1.Length) caracteres: tiene que tener 10 o más."; continue }
    $c2 = Texto-Plano (Read-Host -AsSecureString 'Repetí la contraseña')
    if ($c1 -ne $c2) { Aviso 'Las contraseñas no coinciden.'; continue }
    $clave = $c1
  }
  $c1 = $null; $c2 = $null
  if (-not $clave) {
    Aviso "No se creó el administrador. Después: cd `"$ServerDir`"; npm run crear-usuario -- $AdminEmail `"$AdminNombre`" superadmin"
  } else {
    $env:CD_PASSWORD = $clave; $clave = $null
    Push-Location $ServerDir
    try {
      if ((Invoke-Nativo $nodeExe @('scripts/crearUsuario.js', $AdminEmail, $AdminNombre, 'superadmin')) -ne 0) {
        Aviso "No se pudo crear el administrador. Después: cd `"$ServerDir`"; npm run crear-usuario -- $AdminEmail `"$AdminNombre`" superadmin"
      }
    } finally { Pop-Location; Remove-Item Env:CD_PASSWORD -ErrorAction SilentlyContinue }
  }
}

# ── 6b. Carga inicial de la planilla de exclusiones ──────────────────────────
# Se lee de la carpeta de red con la cuenta de quien instala, que puede tener acceso aunque la del servicio no lo tenga.
# Si ya hay una cargada en la app, se conserva.
Paso 'Planilla de exclusiones'
Push-Location $ServerDir
try {
  if ((Invoke-Nativo $nodeExe @('scripts/importarExclusiones.js', '--si-vacia')) -ne 0) {
    Aviso "No se hizo la carga inicial. Cargala desde la app: Sistema > Exclusiones (con un usuario superadmin)."
  }
} finally { Pop-Location }

if ($SinServicio) {
  Paso 'Listo (sin servicio)'
  Info "Para probarlo: cd `"$ServerDir`"; node server.js"
  return
}

# ── 7. Tarea programada (arranca con Windows, se reinicia si se cae) ──────────
Paso "Tarea programada '$NombreTarea'"
$accion = New-ScheduledTaskAction -Execute $nodeExe -Argument 'server.js' -WorkingDirectory $ServerDir
$disparador = New-ScheduledTaskTrigger -AtStartup
$ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$descripcion = 'Servidor de Control de Descargas (Tomás Hnos.). Lee Oracle de Algoritmo y el MySQL de logística y publica la app.'
if (Get-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $NombreTarea -Confirm:$false }
if ($CuentaServicio) {
  # Windows guarda la contraseña cifrada en el Programador de tareas. La cuenta necesita el derecho
  # "Iniciar sesión como proceso por lotes" (lo da el registro de la tarea salvo que una directiva lo impida).
  $plano = Texto-Plano $passServicio
  try {
    Register-ScheduledTask -TaskName $NombreTarea -Action $accion -Trigger $disparador -Settings $ajustes `
      -User $CuentaServicio -Password $plano -RunLevel Limited -Description $descripcion | Out-Null
  } finally { $plano = $null; $passServicio = $null }
  Info "Corre como $CuentaServicio."
} else {
  $cuenta = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $NombreTarea -Action $accion -Trigger $disparador -Settings $ajustes -Principal $cuenta `
    -Description $descripcion | Out-Null
  Info "Corre como SYSTEM (en la red se presenta como la cuenta del equipo, $env:COMPUTERNAME`$)."
}
Start-ScheduledTask -TaskName $NombreTarea
$tareaDetenida = $false

# En un equipo cargado el arranque puede tardar varios minutos: se espera hasta 6.
$salud = $null
$inicio = Get-Date
$proximoAviso = 30
while (-not $salud) {
  $van = [int]((Get-Date) - $inicio).TotalSeconds
  if ($van -ge 360) { break }
  if ($van -ge $proximoAviso) { Info "Esperando que arranque el servidor ($van s)..."; $proximoAviso = $van + 30 }
  Start-Sleep -Seconds 1
  try { $salud = Invoke-RestMethod -Uri "http://localhost:$Puerto/api/salud" -TimeoutSec 5 } catch { $salud = $null }
}
if (-not $salud) { throw "El servidor no respondió en http://localhost:$Puerto después de 6 minutos. La tarea '$NombreTarea' lo sigue intentando; revisá $ServerDir\logs\servidor.log" }
Info "Servidor $($salud.version) respondiendo en http://localhost:$Puerto."

# ── 8. Primer cálculo: ¿el servicio lee las bases y la planilla? ─────────────
Paso 'Primer cálculo del control (lee Oracle y MySQL; puede tardar un par de minutos)'
for ($i = 0; $i -lt 60 -and -not $salud.listo; $i++) {
  Start-Sleep -Seconds 5
  try { $salud = Invoke-RestMethod -Uri "http://localhost:$Puerto/api/salud" -TimeoutSec 5 } catch { }
}
if (-not $salud.listo) {
  Aviso "El primer cálculo no terminó en 5 minutos. Seguí el avance en $ServerDir\logs\servidor.log"
} else {
  if ($salud.fuentesConError -gt 0) {
    Aviso "El servidor no pudo leer $($salud.fuentesConError) tabla(s) de Oracle o MySQL: revisá usuarios y claves en el .env y el detalle en $ServerDir\logs\servidor.log."
  } else { Info 'Lee todas las tablas de Oracle y MySQL.' }
  if (-not $salud.exclusionesLeidas) {
    Aviso 'El control se calcula sin exclusiones: cargá la planilla desde la app, en Sistema > Exclusiones.'
  }
}

# ── 9. IIS como proxy inverso ─────────────────────────────────────────────────
if ($SitioIIS) {
  Paso "Sitio de IIS '$SitioIIS'$(if ($HostIIS) { " para $HostIIS" })"
  $appcmd = "$env:windir\System32\inetsrv\appcmd.exe"
  if (-not (Test-Path $appcmd)) { throw 'IIS no está instalado en este servidor.' }
  if (-not (Test-Path "$env:windir\System32\inetsrv\rewrite.dll")) { throw 'Falta el módulo URL Rewrite de IIS (https://www.iis.net/downloads/microsoft/url-rewrite). Instalalo y volvé a correr el script.' }
  if (-not (Test-Path "$env:ProgramFiles\IIS\Application Request Routing")) { throw 'Falta Application Request Routing (ARR) de IIS (https://www.iis.net/downloads/microsoft/application-request-routing). Instalalo y volvé a correr el script.' }
  Import-Module WebAdministration
  # Habilita el proxy de ARR (es la única opción global que se toca; no cambia otros sitios del servidor).
  [void](Invoke-Nativo $appcmd @('set', 'config', '-section:system.webServer/proxy', '/enabled:True', '/commit:apphost'))
  # Permite que el sitio avise a Node que la conexión original fue https (si ya estaba, appcmd avisa y sigue).
  [void](Invoke-Nativo $appcmd @('set', 'config', '-section:system.webServer/rewrite/allowedServerVariables', "/+[name='HTTP_X_FORWARDED_PROTO']", '/commit:apphost'))

  # Certificado para https
  $cert = $null
  if ($HostIIS) {
    if ($CertThumbprint) {
      $cert = Get-Item ("Cert:\LocalMachine\My\" + ($CertThumbprint -replace '\s', '')) -ErrorAction SilentlyContinue
      if (-not $cert) { throw "No encuentro el certificado $CertThumbprint en Equipo local → Personal." }
    } else {
      $comodin = '*.' + (($HostIIS -split '\.', 2)[1])
      $cert = Get-ChildItem Cert:\LocalMachine\My | Where-Object {
        $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) -and
        (@($_.DnsNameList | ForEach-Object { $_.Unicode }) | Where-Object { $_ -eq $HostIIS -or $_ -eq $comodin })
      } | Sort-Object NotAfter -Descending | Select-Object -First 1
    }
    if ($cert) {
      Info "Certificado: $($cert.Subject) · vence $($cert.NotAfter.ToString('dd/MM/yyyy'))"
      $dias = [int]($cert.NotAfter - (Get-Date)).TotalDays
      if ($dias -le 60) { Aviso "El certificado vence en $dias días: cuando se renueve, volvé a correr el script para enlazar el nuevo." }
    } else {
      Aviso "No hay un certificado vigente para $HostIIS en Equipo local → Personal: el sitio queda solo con http."
    }
  }

  # web.config: con https, primero redirige http → https; después reenvía todo a Node.
  $iisDir = Join-Path $Destino 'iis'
  New-Item -ItemType Directory -Force -Path $iisDir | Out-Null
  $reglaHttps = ''
  if ($cert) {
    $reglaHttps = @"
        <rule name="Control de Descargas http a https" stopProcessing="true">
          <match url="(.*)" />
          <conditions><add input="{HTTPS}" pattern="off" /></conditions>
          <action type="Redirect" url="https://{HTTP_HOST}/{R:1}" redirectType="Permanent" />
        </rule>
"@
  }
  $proto = 'http'
  if ($cert) { $proto = 'https' }
  $webConfig = @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <system.webServer>
    <rewrite>
      <rules>
$reglaHttps        <rule name="Control de Descargas a Node" stopProcessing="true">
          <match url="(.*)" />
          <serverVariables>
            <set name="HTTP_X_FORWARDED_PROTO" value="$proto" />
          </serverVariables>
          <action type="Rewrite" url="http://localhost:$Puerto/{R:1}" />
        </rule>
      </rules>
    </rewrite>
    <security><requestFiltering><requestLimits maxAllowedContentLength="1048576" /></requestFiltering></security>
  </system.webServer>
</configuration>
"@
  [IO.File]::WriteAllText((Join-Path $iisDir 'web.config'), $webConfig, $utf8)

  # Sitio y enlaces
  if (-not (Get-Website -Name $SitioIIS -ErrorAction SilentlyContinue)) {
    if ($HostIIS) { New-Website -Name $SitioIIS -PhysicalPath $iisDir -HostHeader $HostIIS -Port 80 | Out-Null }
    else { New-Website -Name $SitioIIS -PhysicalPath $iisDir -Port 80 | Out-Null }
    Info 'Sitio creado.'
  } else {
    Set-ItemProperty "IIS:\Sites\$SitioIIS" -Name physicalPath -Value $iisDir
    if ($HostIIS -and -not (Get-WebBinding -Name $SitioIIS -Protocol http -Port 80 -HostHeader $HostIIS)) {
      New-WebBinding -Name $SitioIIS -Protocol http -Port 80 -HostHeader $HostIIS | Out-Null
    }
    Info 'Sitio existente actualizado.'
  }
  if ($cert) {
    $enlace = Get-WebBinding -Name $SitioIIS -Protocol https -Port 443 -HostHeader $HostIIS
    if (-not $enlace) {
      New-WebBinding -Name $SitioIIS -Protocol https -Port 443 -HostHeader $HostIIS -SslFlags 1 | Out-Null   # 1 = SNI
      $enlace = Get-WebBinding -Name $SitioIIS -Protocol https -Port 443 -HostHeader $HostIIS
    }
    # Al volver a correr el script el enlace ya tiene certificado: se reemplaza solo si cambió (renovación).
    if ($enlace.certificateHash -ne $cert.Thumbprint) {
      if ($enlace.certificateHash) { $enlace.RemoveSslCertificate() }
      $enlace.AddSslCertificate($cert.Thumbprint, 'My')
    }
    Info "Enlace https://$HostIIS con el certificado $($cert.Thumbprint)."
  }
  if ((Get-Website -Name $SitioIIS).State -ne 'Started') { Start-Website -Name $SitioIIS }

  # Prueba a través de IIS (este servidor resuelve el nombre por DNS o por su archivo hosts)
  if ($HostIIS) {
    $urlPrueba = "${proto}://$HostIIS/api/salud"
    try { $r = Invoke-RestMethod -Uri $urlPrueba -TimeoutSec 10; if ($r.ok) { Info "IIS responde: $urlPrueba" } }
    catch { Aviso "No pude probar $urlPrueba desde el servidor ($($_.Exception.Message)). Probalo desde un navegador." }
  }
}

# ── 10. Firewall (cuando Node se publica directo, sin IIS) ────────────────────
if ($directo) {
  Paso "Firewall: puerto $Puerto"
  $nombreRegla = "Control de Descargas $Puerto"
  if (-not (Get-NetFirewallRule -DisplayName $nombreRegla -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $nombreRegla -Direction Inbound -Protocol TCP -LocalPort $Puerto -Action Allow | Out-Null
    Info 'Regla creada.'
  } else { Info 'La regla ya existía.' }
} elseif ($SitioIIS) {
  # Publicado por IIS: el puerto de Node no tiene que quedar abierto a la red.
  $nombreRegla = "Control de Descargas $Puerto"
  if (Get-NetFirewallRule -DisplayName $nombreRegla -ErrorAction SilentlyContinue) {
    Remove-NetFirewallRule -DisplayName $nombreRegla
    Info "Se quitó la regla de firewall '$nombreRegla': ahora se entra por IIS."
  }
}

# ── Resumen ───────────────────────────────────────────────────────────────────
$baseFinal = (([IO.File]::ReadAllLines($envPath, $utf8) | Where-Object { $_ -match '^\s*APP_BASE_URL=' }) -replace '^\s*APP_BASE_URL=', '' | Select-Object -First 1)
Paso 'Listo'
Info "App:            $baseFinal"
Info "Instalada en:   $Destino"
Info "Log:            $ServerDir\logs\servidor.log"
Info "Base de datos:  $ServerDir\data\control-descargas.db (usuarios y configuración: hacé copia de seguridad de esta carpeta)"
Write-Host ''
if ($baseFinal -match '^https://') {
  Aviso 'Para habilitar el ingreso con Microsoft:'
  Aviso "  1. En Entra (registro de la app → Autenticación → plataforma Web) registrá: $baseFinal/api/auth/entra/callback"
  Aviso '  2. Entrá como superadmin → Sistema → Microsoft (SSO): cargá el Id. de aplicación y el secreto si faltan,'
  Aviso '     marcá "Ingreso con Microsoft habilitado" → Guardar.'
} else {
  Aviso 'Se entra con usuario y contraseña. El ingreso con Microsoft necesita https: cuando haya un nombre DNS,'
  Aviso 'volvé a correr el instalador con -UrlPublica https://… para publicarlo por IIS.'
}
