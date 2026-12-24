# 从版本头文件推导产物名称，用 NSIS 打包与当前 EXE 同版本的安装程序。
param(
    [switch]$Offline,
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'),
    [string]$MakeNSIS
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $root 'build\installer'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$header = Get-Content -LiteralPath (Join-Path $root 'src\common.h') -Raw
if ($header -notmatch 'char version\[\] = "(\d+\.\d+\.\d+)"') { throw 'Version missing from src/common.h.' }
$version = $Matches[1]
$folder = (Resolve-Path -LiteralPath $OutputDirectory).Path
$app = Join-Path $folder "LogCatchNative-$version-win-x64.exe"
$setup = Join-Path $folder "LogCatchNative-Setup-$version.exe"
if (!(Test-Path -LiteralPath $app)) { throw "Build the application first. Missing $app" }

if (!$MakeNSIS) {
    $MakeNSIS = Get-Command makensis.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1
    if (!$MakeNSIS) {
        $MakeNSIS = Get-ChildItem -Path @(
            "${env:ProgramFiles(x86)}\NSIS\makensis.exe",
            "$env:ProgramFiles\NSIS\makensis.exe",
            "$env:LOCALAPPDATA\electron-builder\Cache\nsis-*\*\Bin\makensis.exe"
        ) -File -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending | Select-Object -ExpandProperty FullName -First 1
    }
}
if (!$MakeNSIS) { throw 'Install NSIS 3.x or supply -MakeNSIS with the path to makensis.exe.' }

# NSIS decodes the license text separately from the .nsi file. Use an explicit Unicode BOM.
$agreementEn = [IO.File]::ReadAllText((Join-Path $root 'INSTALLER-AGREEMENT.en.txt'))
[IO.File]::WriteAllText((Join-Path $work 'agreement-en.txt'), ($agreementEn -replace '\r?\n', "`r`n"), [Text.Encoding]::Unicode)
$license = [IO.File]::ReadAllText((Join-Path $root 'INSTALLER-AGREEMENT.txt'))
[IO.File]::WriteAllText((Join-Path $work 'agreement.txt'), ($license -replace '\r?\n', "`r`n"), [Text.Encoding]::Unicode)

# Keep the original installer icon resources up to 64px without recompressing them.
# The full-resolution ICO stays embedded in the program and is used for its shortcuts.
$ico = [IO.File]::ReadAllBytes((Join-Path $root 'ui\assets\logcatch.ico'))
$entries = @(for ($i = 0; $i -lt [BitConverter]::ToUInt16($ico, 4); $i++) {
    $p = 6 + 16 * $i
    if ($ico[$p] -ge 1 -and $ico[$p] -le 64) { $p }
})
if (!$entries.Count) { throw 'No suitable icon resources in logcatch.ico.' }
$writer = [IO.BinaryWriter]::new([IO.File]::Create((Join-Path $work 'setup.ico')))
try {
    $writer.Write($ico, 0, 4)
    $writer.Write([uint16]$entries.Count)
    $offset = 6 + 16 * $entries.Count
    foreach ($p in $entries) {
        $writer.Write($ico, $p, 12)
        $writer.Write([uint32]$offset)
        $offset += [BitConverter]::ToUInt32($ico, $p+8)
    }
    foreach ($p in $entries) {
        $writer.Write($ico, [BitConverter]::ToInt32($ico, $p+12), [BitConverter]::ToInt32($ico, $p+8))
    }
} finally {
    $writer.Dispose()
}

$defines = @(
    "/DROOT=$root", "/DWORK=$work", "/DVERSION=$version", "/DSETUP=$setup", "/DAPP=$app"
)
& $MakeNSIS /V2 /WX /INPUTCHARSET UTF8 @defines (Join-Path $PSScriptRoot 'installer.nsi')
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $setup)) { throw "NSIS packaging failed ($LASTEXITCODE)." }
Get-Item -LiteralPath $setup | Select-Object FullName, Length

if ($Offline) {
    # 独立安装程序随微软更新，校验签名、发布者和产品信息。只在显式要求离线包时下载。
    $runtime = Join-Path $root 'build\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
    $url = 'https://go.microsoft.com/fwlink/p/?LinkId=2124701'
    & curl.exe -fsSL --proto '=https' --proto-redir '=https' --retry 2 -o "$runtime.part.exe" $url
    if ($LASTEXITCODE) { throw 'WebView2 x64 standalone installer download failed.' }
    $signature = Get-AuthenticodeSignature -FilePath "$runtime.part.exe"
    # 在线引导程序也有相同的签名和产品名，不能误将它装入离线包。
    if ((Get-Item -LiteralPath "$runtime.part.exe").Length -lt 50MB -or
        $signature.Status -ne 'Valid' -or
        $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,' -or
        [Diagnostics.FileVersionInfo]::GetVersionInfo("$runtime.part.exe").OriginalFilename -ne 'MicrosoftEdgeUpdateSetup.exe') {
        throw 'Invalid Microsoft WebView2 installer signature or product.'
    }
    Move-Item -LiteralPath "$runtime.part.exe" -Destination $runtime -Force
    $setup = Join-Path $folder "LogCatchNative-Setup-Offline-$version-x64.exe"
    $argsOffline = @(
        "/DROOT=$root", "/DWORK=$work", "/DVERSION=$version", "/DSETUP=$setup", "/DAPP=$app",
        "/DWEBVIEW_OFFLINE=$runtime"
    )
    & $MakeNSIS /V2 /WX /INPUTCHARSET UTF8 @argsOffline (Join-Path $PSScriptRoot 'installer.nsi')
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $setup)) { throw 'Offline packaging failed.' }
    Get-Item -LiteralPath $setup | Select-Object FullName, Length
}
