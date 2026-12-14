# RE2 2022-06-01 uses no Abseil. Only the static x64 library is linked into the application.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$build = Join-Path $root 'build'
$source = Join-Path $build 're2'
$lib = Join-Path $build 're2.lib'
$archive = Join-Path $build 're2.tar.gz'
$sha = 'F89C61410A072E5CBCF8C27E3A778DA7D6FD2F2B5B1445CD4F4508BEE946AB0F'
$stamp = Join-Path $build 're2.sha256'
if ((Test-Path $lib) -and (Test-Path "$source/re2/re2.h") -and
    (Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $sha) -and
    ((Get-Item $lib).LastWriteTimeUtc -gt (Get-Item $PSCommandPath).LastWriteTimeUtc)) {
    return
}
if ($env:VSCMD_ARG_TGT_ARCH -ne 'x64' -or !(Get-Command cl.exe -ErrorAction SilentlyContinue)) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (!$vs) { throw 'Install Visual Studio 2022 with Desktop development with C++.' }
    & "$vs\Common7\Tools\Launch-VsDevShell.ps1" -SkipAutomaticLocation -Arch amd64 -HostArch amd64
}
New-Item -ItemType Directory -Force -Path $source | Out-Null
if (!(Test-Path $archive) -or (Get-FileHash $archive).Hash -ne $sha) {
    & curl.exe -fsSL --retry 3 https://codeload.github.com/google/re2/tar.gz/refs/tags/2022-06-01 -o $archive
    if ($LASTEXITCODE -or (Get-FileHash $archive).Hash -ne $sha) { throw 'RE2 download or SHA-256 check failed.' }
}
& tar.exe -xf $archive -C $source --strip-components 1
if ($LASTEXITCODE) { throw 'RE2 archive extraction failed.' }
Push-Location $source
try {
    $sources = @(
        're2/bitstate.cc', 're2/compile.cc', 're2/dfa.cc', 're2/filtered_re2.cc',
        're2/mimics_pcre.cc', 're2/nfa.cc', 're2/onepass.cc', 're2/parse.cc',
        're2/perl_groups.cc', 're2/prefilter.cc', 're2/prefilter_tree.cc', 're2/prog.cc',
        're2/re2.cc', 're2/regexp.cc', 're2/set.cc', 're2/simplify.cc', 're2/stringpiece.cc',
        're2/tostring.cc', 're2/unicode_casefold.cc', 're2/unicode_groups.cc',
        'util/rune.cc', 'util/strutil.cc'
    )
    $flags = @(
        '/nologo', '/c', '/MP', '/O2', '/Gy', '/Gw', '/MT', '/std:c++20', '/EHsc', '/utf-8', '/DNDEBUG',
        '/DNOMINMAX', '/DUNICODE', '/D_UNICODE', '/DSTRICT', '/D_CRT_SECURE_NO_WARNINGS',
        '/D_SCL_SECURE_NO_WARNINGS', '/I.'
    )
    & cl.exe @flags @sources
    if ($LASTEXITCODE) { throw 'RE2 compile failed.' }
    $objects = $sources | ForEach-Object { [System.IO.Path]::GetFileNameWithoutExtension($_) + '.obj' }
    & lib.exe /nologo "/OUT:$lib" @objects
    if ($LASTEXITCODE) { throw 'RE2 link failed.' }
    Set-Content -LiteralPath $stamp -Value $sha -Encoding ASCII
} finally {
    Pop-Location
}
