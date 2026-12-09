<#
.SYNOPSIS
  Descarga Control de Descargas desde git (GitHub) y lo instala o actualiza en este servidor.

.DESCRIPTION
  Es el único archivo que hace falta en el servidor. Ejecutar en PowerShell como administrador:
  1. Verifica git (si falta, lo instala con winget).
  2. Clona la rama indicada del repositorio en una carpeta temporal (solo la última versión).
     Si el repositorio es privado, git abre el ingreso a GitHub la primera vez (Git Credential Manager) y lo recuerda;
     con -PedirToken se usa en cambio un token de acceso de GitHub (de solo lectura), que no se guarda.
  3. Corre server\instalar-servidor.ps1 de esa versión con los parámetros de instalación que se pasen acá
     (los mismos: -UrlPublica, -CuentaServicio, -AdminEmail, -OracleCliente, …).
  4. Deja en <Destino>\origen-git.txt qué versión (commit) quedó instalada y borra la carpeta temporal.
  Para actualizar: volver a correrlo. Conserva server\.env, la base y los logs.

.EXAMPLE
  .\instalar-desde-git.ps1 -UrlPublica https://controldescargas.tomashnos.com.ar -CuentaServicio TOMASHNOS\svc-controldescargas -AdminEmail persona@tomashnos.com.ar -AdminNombre "Nombre Apellido"

.EXAMPLE
  .\instalar-desde-git.ps1
  Actualiza a la última versión de la rama main, con la configuración que ya tiene el servidor.
#>
[CmdletBinding()]
param(
  # ── Origen ──
  # Repositorio de git (https). Puede ser también una carpeta o file:///… para pruebas.
  [string]$Repositorio = 'https://github.com/pablobramajothsa/thsa-control-descargas.git',
  # Rama (o etiqueta) a instalar.
  [string]$Rama = 'main',
  # Pide un token de acceso de GitHub (de solo lectura sobre el repositorio) en lugar del ingreso con el navegador.
  [switch]$PedirToken,

  # ── Instalación: los mismos parámetros que server\instalar-servidor.ps1 ──
  [string]$Destino = 'C:\Apps\control-descargas',
  [int]$Puerto = 3080,
  [string]$UrlPublica = '',
  [string]$AdminEmail = '',
  [string]$AdminNombre = '',
  [string]$CuentaServicio = '',
  [string]$OracleCliente = 'C:\oracle\instantclient_19_29',
  [string]$NombreTarea = 'Control de Descargas',
  [string]$SitioIIS = '',
  [string]$HostIIS = '',
  [string]$CertThumbprint = '',
  [switch]$AbrirFirewall,
  [switch]$SinServicio,
  [switch]$SinPreguntas
)

$ErrorActionPreference = 'Stop'
function Paso([string]$t) { Write-Host "`n== $t" -ForegroundColor Green }
function Info([string]$t) { Write-Host "   $t" }
# Corre git mostrando su salida; los avisos que escribe en stderr no cortan el script (se decide por el código de salida).
function Invoke-Git([string[]]$argumentos) {
  $previo = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & git -c core.longpaths=true @argumentos 2>&1 | ForEach-Object { Write-Host "   $_" } } finally { $ErrorActionPreference = $previo }
  return $LASTEXITCODE
}

$identidad = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $SinServicio -and -not $identidad.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Abrí PowerShell como administrador (o usá -SinServicio para solo copiar e instalar dependencias).'
}

# ── git ──────────────────────────────────────────────────────────────────────
Paso 'git'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw 'git no está instalado y este equipo no tiene winget. Instalá Git for Windows (https://git-scm.com/download/win) y volvé a correr el script.'
  }
  Info 'No está instalado: lo instalo con winget (Git for Windows).'
  $previo = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & winget install --id Git.Git --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity 2>&1 | ForEach-Object { Write-Host "   $_" } } finally { $ErrorActionPreference = $previo }
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    foreach ($c in "$env:ProgramFiles\Git\cmd", "${env:ProgramFiles(x86)}\Git\cmd") { if (Test-Path "$c\git.exe") { $env:Path += ";$c" } }
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'No se pudo instalar git. Instalá Git for Windows a mano y volvé a correr el script.' }
}
Info ((& git --version) + ' en ' + (Get-Command git).Source)

# ── Descarga ─────────────────────────────────────────────────────────────────
Paso "Descargando $Repositorio ($Rama)"
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('control-descargas-git-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$variablesGit = 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_TERMINAL_PROMPT'
try {
  if ($PedirToken) {
    # El token viaja en una variable de entorno de este proceso (no en la línea de comandos) y no se guarda.
    $sec = Read-Host -AsSecureString 'Token de acceso de GitHub (solo lectura del repositorio)'
    $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) }
    if (-not $token) { throw 'No se ingresó el token.' }
    $basico = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$token"))
    $token = $null
    $env:GIT_CONFIG_COUNT = '1'
    $env:GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader'
    $env:GIT_CONFIG_VALUE_0 = "AUTHORIZATION: basic $basico"
    $env:GIT_TERMINAL_PROMPT = '0'
  }
  $codigo = Invoke-Git @('clone', '--depth', '1', '--branch', $Rama, '--single-branch', '--no-tags', $Repositorio, $tmp)
  foreach ($v in $variablesGit) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  if ($codigo -ne 0) {
    throw "No se pudo descargar $Repositorio (rama $Rama). Si el repositorio es privado, entrá con una cuenta de GitHub que tenga acceso o usá -PedirToken."
  }
  $commit = (& git -C $tmp log -1 --format='%h %cd %s' --date=format:'%Y-%m-%d %H:%M').Trim()
  Info "Versión: $commit"
  $instalador = Join-Path $tmp 'server\instalar-servidor.ps1'
  if (-not (Test-Path $instalador)) { throw "La rama $Rama no tiene server\instalar-servidor.ps1." }

  # ── Instalación ────────────────────────────────────────────────────────────
  $propios = 'Repositorio', 'Rama', 'PedirToken'
  $pasar = @{}
  foreach ($k in $PSBoundParameters.Keys) { if ($propios -notcontains $k) { $pasar[$k] = $PSBoundParameters[$k] } }
  & $instalador @pasar

  if (Test-Path $Destino) {
    $origen = @(
      "Repositorio: $Repositorio", "Rama: $Rama", "Commit: $commit", "Instalado: $(Get-Date -Format 'yyyy-MM-dd HH:mm') por $env:USERDOMAIN\$env:USERNAME"
    )
    [IO.File]::WriteAllLines((Join-Path $Destino 'origen-git.txt'), $origen, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "`nInstalada la versión $commit." -ForegroundColor Green
  }
} finally {
  foreach ($v in $variablesGit) { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
  # Si la instalación se cortó (error o Ctrl+C) con el servidor detenido, se lo vuelve a levantar.
  if (-not $SinServicio) {
    $tarea = Get-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue
    if ($tarea -and $tarea.State -ne 'Running') {
      try {
        Start-ScheduledTask -TaskName $NombreTarea -ErrorAction Stop
        Write-Host "   El servidor ('$NombreTarea') estaba detenido: se volvió a levantar." -ForegroundColor Yellow
      } catch { Write-Host "   No se pudo levantar el servidor: Start-ScheduledTask '$NombreTarea'" -ForegroundColor Red }
    }
  }
  if (Test-Path $tmp) {
    # Los objetos de git quedan de solo lectura: se les quita el atributo antes de borrar.
    Get-ChildItem $tmp -Recurse -Force -File -ErrorAction SilentlyContinue | ForEach-Object { $_.Attributes = 'Normal' }
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
