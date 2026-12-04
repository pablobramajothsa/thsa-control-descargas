<#
.SYNOPSIS
  Arma un único instalador, dist\instalar-control-descargas.ps1, que lleva adentro app\ y server\.

.DESCRIPTION
  Se corre en la PC de desarrollo (npm run empaquetar, desde server\). El archivo generado se copia solo al servidor y
  se ejecuta ahí con los mismos parámetros que instalar-servidor.ps1: descomprime la app en una carpeta temporal,
  verifica que el contenido no esté dañado, corre el instalador y borra la carpeta temporal.

  Lleva los archivos versionados o nuevos (no ignorados por git) de app\ y server\, tal como están en la carpeta:
  nunca el .env, la base, los logs ni node_modules.
#>
$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$utf8 = New-Object System.Text.UTF8Encoding($false)
$utf8Bom = New-Object System.Text.UTF8Encoding($true)

$version = (Get-Content (Join-Path $raiz 'server\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$instalador = Join-Path $raiz 'server\instalar-servidor.ps1'

# Archivos a llevar: los que git conoce o no ignora (así nunca entran el .env, la base ni node_modules).
Push-Location $raiz
try {
  $archivos = git -c core.quotepath=off ls-files --cached --others --exclude-standard -- app server
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo listar los archivos con git.' }
} finally { Pop-Location }
$archivos = @($archivos | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $raiz $_) -PathType Leaf) })
foreach ($prohibido in '(^|/)\.env$', '(^|/)node_modules/', '^server/(data|logs)/', '\.db$') {
  $malos = @($archivos | Where-Object { $_ -match $prohibido })
  if ($malos) { throw "El paquete no puede llevar $($malos -join ', ')." }
}
if (-not ($archivos -contains 'server/server.js') -or -not ($archivos -contains 'app/index.html')) { throw 'Faltan server/server.js o app/index.html.' }

# Zip en memoria con rutas relativas a la raíz (app/…, server/…).
Add-Type -AssemblyName System.IO.Compression
$memoria = New-Object IO.MemoryStream
$zip = New-Object IO.Compression.ZipArchive($memoria, [IO.Compression.ZipArchiveMode]::Create, $true)
foreach ($a in $archivos) {
  $entrada = $zip.CreateEntry($a, [IO.Compression.CompressionLevel]::Optimal)
  $destino = $entrada.Open()
  try { $b = [IO.File]::ReadAllBytes((Join-Path $raiz $a)); $destino.Write($b, 0, $b.Length) } finally { $destino.Dispose() }
}
$zip.Dispose()
$bytes = $memoria.ToArray()
$hash = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))) -replace '-', ''
$b64 = [Convert]::ToBase64String($bytes)
$lineasB64 = for ($i = 0; $i -lt $b64.Length; $i += 120) { $b64.Substring($i, [Math]::Min(120, $b64.Length - $i)) }

# Ayuda y parámetros: los mismos de instalar-servidor.ps1 (todo hasta el cierre del bloque param).
$texto = [IO.File]::ReadAllText($instalador, $utf8)
$m = [regex]::Match($texto, '(?s)\A﻿?(.*?\r?\nparam\(.*?\r?\n\))\r?\n')
if (-not $m.Success) { throw 'No encontré el bloque param(...) de instalar-servidor.ps1.' }
$cabecera = $m.Groups[1].Value -replace '\.\\instalar-servidor\.ps1', '.\instalar-control-descargas.ps1'
$cabecera = $cabecera -replace '(?m)^(\s*Ejecutar en PowerShell como administrador), desde una copia del repositorio.*\r?\n.*\r?\n', "`$1. Este archivo lleva la app adentro: no hace falta copiar nada más.`r`n"

$cuerpo = @"

# ── Paquete Control de Descargas $version ($($archivos.Count) archivos, armado el $(Get-Date -Format 'yyyy-MM-dd HH:mm')) ──
`$ErrorActionPreference = 'Stop'
`$version = '$version'
`$hashEsperado = '$hash'
`$datos = @'
$($lineasB64 -join "`r`n")
'@

Write-Host "Control de Descargas `$version" -ForegroundColor Green
`$bytes = [Convert]::FromBase64String((`$datos -replace '\s', ''))
`$hash = ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash(`$bytes))) -replace '-', ''
if (`$hash -ne `$hashEsperado) { throw 'El instalador está dañado (no coincide la verificación del contenido). Volvé a copiarlo.' }
`$tmp = Join-Path ([IO.Path]::GetTempPath()) ('control-descargas-' + `$version + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path `$tmp | Out-Null
try {
  Add-Type -AssemblyName System.IO.Compression
  `$zip = New-Object IO.Compression.ZipArchive((New-Object IO.MemoryStream(, `$bytes)), [IO.Compression.ZipArchiveMode]::Read)
  try {
    foreach (`$e in `$zip.Entries) {
      if (-not `$e.Name) { continue }
      `$ruta = Join-Path `$tmp (`$e.FullName -replace '/', '\')
      [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent `$ruta))
      `$in = `$e.Open(); `$out = [IO.File]::Create(`$ruta)
      try { `$in.CopyTo(`$out) } finally { `$out.Dispose(); `$in.Dispose() }
    }
  } finally { `$zip.Dispose() }
  & (Join-Path `$tmp 'server\instalar-servidor.ps1') @PSBoundParameters
} finally {
  Remove-Item -LiteralPath `$tmp -Recurse -Force -ErrorAction SilentlyContinue
}
"@

$salida = Join-Path $raiz 'dist\instalar-control-descargas.ps1'
[void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $salida))
# UTF-8 con BOM y CRLF: Windows PowerShell 5.1 lee bien los acentos.
[IO.File]::WriteAllText($salida, (($cabecera + "`r`n" + $cuerpo) -replace '(?<!\r)\n', "`r`n"), $utf8Bom)

$errores = $null
[void][Management.Automation.Language.Parser]::ParseFile($salida, [ref]$null, [ref]$errores)
if ($errores) { throw "El instalador generado no es válido: $($errores[0].Message) (línea $($errores[0].Extent.StartLineNumber))." }
$kb = [Math]::Round((Get-Item $salida).Length / 1KB)
Write-Host "Listo: $salida ($kb KB, versión $version, $($archivos.Count) archivos)." -ForegroundColor Green
