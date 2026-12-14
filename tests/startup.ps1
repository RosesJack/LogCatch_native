# Measure until the page acknowledges ready, without a debugger or device.
param([int]$Runs = 3)
$ErrorActionPreference = 'Stop'
$artifact = (Get-Item "$PSScriptRoot\..\dist\LogCatchNative-1.18.14-win-x64.exe").FullName
$profile = Join-Path (Resolve-Path "$PSScriptRoot\..\build").Path ("startup-" + [guid]::NewGuid())
# 等页面登记窗口后发送 WM_CLOSE，让测试实例走正常退出和保存流程。
Add-Type -Name Window -Namespace NativeBench -MemberDefinition @'
[DllImport("user32.dll")]
public static extern bool PostMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);
'@
$env:LOGCATCH_STARTUP_TRACE = '1'
for ($i = 0; $i -lt $Runs; $i++) {
    $time = [Diagnostics.Stopwatch]::StartNew()
    $proc = Start-Process -FilePath $artifact -ArgumentList "--user-data-dir=""$profile""" -PassThru -WindowStyle Hidden
    do {
        Start-Sleep -Milliseconds 10
        $file = Get-ChildItem -Path "$profile\projects\*\project.json" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($file) { $data = Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json }
        if ($proc.HasExited -or $time.Elapsed.TotalSeconds -gt 20) { throw "Window failed to initialize" }
    } until ($data.pid -eq $proc.Id -and $data.window)
    Write-Output "Run $i UI ready at $($time.ElapsedMilliseconds) ms"
    [NativeBench.Window]::PostMessage([IntPtr]$data.window, 16, 0, 0) | Out-Null
    if (!$proc.WaitForExit(15000)) { throw "Window did not exit" }
    if ($i -lt $Runs - 1) { Start-Sleep -Milliseconds 1000 }
}
Get-Content -LiteralPath (Join-Path $profile 'startup.log')
$env:LOGCATCH_STARTUP_TRACE = $null
for ($i = 0; $i -lt 100; $i++) {
    if (!(Test-Path (Join-Path $profile 'WebView2*\EBWebView\lockfile'))) { break }
    Start-Sleep -Milliseconds 120
}
$target = (Resolve-Path -LiteralPath $profile).Path
if ((Split-Path $target) -eq (Resolve-Path "$PSScriptRoot\..\build").Path -and (Split-Path $target -Leaf) -like 'startup-*') {
    Remove-Item -LiteralPath $target -Recurse -Force
}
