# 构建 Windows x64 应用，可选运行原生回归测试及生成安装包。Millions 指定性能测试的百万行数。
param(
    [switch]$Tests,
    [switch]$Package,
    [switch]$Offline,
    [switch]$Fast,
    [int]$Millions = 1,
    [string]$OutputDirectory = 'dist'
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force build,build\sdk,dist | Out-Null
if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64' -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $finder = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $finder -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw 'Visual Studio 2022 Desktop development with C++ is required.' }
    & "$vs\Common7\Tools\Launch-VsDevShell.ps1" -SkipAutomaticLocation -Arch amd64 -HostArch amd64
}
& .\scripts\regex.ps1
$sha = 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74'
$zip = 'build\webview2.zip'
if (!(Test-Path $zip) -or (Get-FileHash $zip).Hash -ne $sha) {
    & curl.exe -fsSL --retry 3 https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg -o $zip
    if ($LASTEXITCODE -or (Get-FileHash $zip).Hash -ne $sha) { throw 'WebView2 SDK download or SHA-256 check failed.' }
}
& tar.exe -xf $zip -C build\sdk build/native/include build/native/x64/WebView2LoaderStatic.lib
if ($LASTEXITCODE) { throw 'WebView2 SDK extraction failed.' }

# 脚本按依赖顺序拼接。分号隔开相邻模块，避免下一段立即执行函数被当作前一表达式的调用。
function Write-Bundle($path, $parts, $sep) {
    $text = ($parts | ForEach-Object { [IO.File]::ReadAllText((Resolve-Path -LiteralPath $_).Path) }) -join $sep
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot $path), $text, [Text.UTF8Encoding]::new($false))
}

$renderer = @(
    'localization', 'motion', 'select-popup', 'log-level', 'renderer', 'about', 'splitter', 'workspace', 'reading',
    'annotation-route', 'annotation-layout', 'annotation-floats', 'annotation-sidebar', 'compact-layout',
    'toolbar-enhancements', 'control-icons', 'refined-toolbar', 'cache-manager', 'toolbar-dock', 'search-task',
    'extended-controls', 'process-search', 'responsive-toolbar', 'usage-tips', 'shortcuts', 'preferences', 'experience', 'log-inspect', 'favorite-marks', 'result-review', 'interaction', 'immersive', 'startup'
)
$bridge = @('palette', 'display', 'annotation-style', 'bridge')
Write-Bundle 'build\bridge.js' ($bridge | ForEach-Object { "ui\$_.js" }) "`n;`n"
Write-Bundle 'build\app.bundle.js' ($renderer | ForEach-Object { "ui\$_.js" }) "`n;`n"
Write-Bundle 'build\licenses.txt' @(
    'LICENSE', 'NOTICE', 'third_party\RE2-LICENSE.txt', 'third_party\WebView2-LICENSE.txt',
    'third_party\WebView2-NOTICE.txt', 'third_party\nlohmann\LICENSE.MIT',
    'third_party\unrar\license.txt', 'third_party\NSIS-COPYING.txt'
) "`n`n"
& rc.exe /nologo /I. /fobuild\app.res src\resources.rc
if ($LASTEXITCODE) { throw 'Resource compilation failed.' }

$flags = @(
    '/nologo', '/c', '/MP', '/O2', '/Ob3', '/Gy', '/Gw', '/MT', '/std:c++20', '/EHsc', '/utf-8',
    '/DNOMINMAX', '/DUNICODE', '/D_UNICODE', '/DNDEBUG', '/Ithird_party', '/Isrc', '/Ibuild/re2',
    '/Ibuild/sdk/build/native/include'
)
$link = @('/NOLOGO', '/OPT:REF', '/OPT:ICF', '/INCREMENTAL:NO')
if (!$Fast) { $flags += '/GL'; $link += '/LTCG' }
$mode = if ($Fast) { 'dev' } else { 'release' }
$dir = "build\$mode"
New-Item -ItemType Directory -Force $dir | Out-Null
$src = Get-ChildItem src -File -Filter *.cpp
# 不维护单独的头文件依赖图。任一公共头文件或编译参数改变，都重新编译所有受影响的对象。
$headers = (Get-ChildItem src -Filter *.h | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
$rebuild = @($src | Where-Object {
    $target = Get-Item -LiteralPath "$dir\$($_.BaseName).obj" -ErrorAction SilentlyContinue
    !$target -or
        $target.LastWriteTimeUtc -lt $_.LastWriteTimeUtc -or
        $target.LastWriteTimeUtc -lt $headers -or
        $target.LastWriteTimeUtc -lt (Get-Item $PSCommandPath).LastWriteTimeUtc
} | ForEach-Object { $_.FullName })
if ($rebuild.Count) {
    & cl.exe @flags "/Fo$dir\" @rebuild
    if ($LASTEXITCODE) { throw 'C++ compilation failed.' }
}
$objects = $src | ForEach-Object { "$dir\$($_.BaseName).obj" }
$libs = @(
    'build\re2.lib', 'build\sdk\build\native\x64\WebView2LoaderStatic.lib', 'user32.lib', 'gdi32.lib',
    'ole32.lib', 'oleaut32.lib', 'shell32.lib', 'shlwapi.lib', 'uuid.lib', 'bcrypt.lib', 'psapi.lib',
    'dwmapi.lib', 'version.lib', 'advapi32.lib', 'winhttp.lib', 'runtimeobject.lib', 'userenv.lib',
    'comctl32.lib', 'wintrust.lib', 'crypt32.lib', 'delayimp.lib'
)
# 只有补装运行库时才需要签名校验。常规启动不主动加载这两个库。
$runtimeLink = @('/DELAYLOAD:wintrust.dll', '/DELAYLOAD:crypt32.dll')
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$exe = Join-Path $OutputDirectory 'LogCatchNative-1.18.35-win-x64.exe'
& link.exe @link @runtimeLink /SUBSYSTEM:WINDOWS /MANIFEST:EMBED /DYNAMICBASE /NXCOMPAT /HIGHENTROPYVA "/OUT:$exe" @objects build\app.res @libs
if ($LASTEXITCODE) { throw 'Link failed.' }
Get-Item $exe | Select-Object FullName,Length

# 测试程序链接刚刚构建的生产对象，仅测试入口启用断言。
if ($Tests) {
    $testFlags = $flags | Where-Object { $_ -ne '/DNDEBUG' }
    foreach ($test in 'query', 'devices', 'updates', 'runtime', 'engine') {
        & cl.exe @testFlags /UNDEBUG "/Fo$dir\$test-test.obj" "tests\$test.cpp"
        if ($LASTEXITCODE) { throw "Cannot build test $test" }
        $deps = @("$dir\$test-test.obj", "$dir\$test.obj")
        if ($test -eq 'devices') { $deps += @("$dir\device-export.obj", "$dir\engine.obj", "$dir\query.obj") }
        if ($test -eq 'engine') { $deps += "$dir\query.obj" }
        if ($test -in 'updates', 'runtime') { $deps += "$dir\http.obj" }
        if ($test -eq 'runtime') { $deps += $runtimeLink }
        & link.exe @link /SUBSYSTEM:CONSOLE "/OUT:$dir\$test-test.exe" @deps build\app.res @libs
        if ($LASTEXITCODE) { throw "Cannot link test $test" }
        if ($test -eq 'engine') { & "$dir\$test-test.exe" $Millions }
        else { & "$dir\$test-test.exe" }
        if ($LASTEXITCODE) { throw "Failed test $test" }
    }
}
if ($Package -or $Offline) { & .\scripts\package.ps1 -OutputDirectory $OutputDirectory -Offline:$Offline }
