# 仅给测试子进程设置无效的 WebView2 路径来模拟缺失，不修改注册表，也不真正安装运行库。
param([Parameter(Mandatory)][string]$Application)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Application).Path
$profile = Join-Path $PSScriptRoot ("..\build\missing-runtime-" + [guid]::NewGuid())
$missing = @{ WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $profile }

# 全程只使用只读检查入口和取消按钮。切勿在缺失模拟下调用在线静默安装入口。
$proc = Start-Process -FilePath $exe -Environment $missing -ArgumentList '--webview-check --quiet' -PassThru -WindowStyle Hidden -Wait
if ($proc.ExitCode -ne 126) { throw "Expected missing runtime, got $($proc.ExitCode)" }

Add-Type -Name RuntimePrompt -Namespace LogCatchTest -MemberDefinition @"
[DllImport("user32.dll")] private static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder name, int length);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);
private delegate bool EnumProc(IntPtr window, IntPtr arg);
[DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr arg);
[DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
public static IntPtr FindDialog(int id) {
    IntPtr result = IntPtr.Zero;
    EnumWindows((window, arg) => {
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (pid != id) return true;
        var name = new System.Text.StringBuilder(64);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() != "#32770") return true;
        result = window;
        return false;
    }, IntPtr.Zero);
    return result;
}
"@
$proc = Start-Process -FilePath $exe -Environment $missing -ArgumentList "--user-data-dir=""$profile""" -PassThru -WindowStyle Hidden
for ($i = 0; $i -lt 100; $i++) {
    $window = [LogCatchTest.RuntimePrompt]::FindDialog($proc.Id)
    if ($proc.HasExited -or $window -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 80
}
if ($window -eq [IntPtr]::Zero) { throw 'Missing WebView2 confirmation dialog' }
# TaskDialog 的按钮嵌套在 DirectUI 中，通过 TDM_CLICK_BUTTON 发送 IDCANCEL。
[LogCatchTest.RuntimePrompt]::PostMessage($window, 0x0466, 2, 0) | Out-Null
if (!$proc.WaitForExit(5000) -or $proc.ExitCode -ne 1223) { throw "Expected cancellation, got $($proc.ExitCode)" }
if (Test-Path -LiteralPath $profile) { throw 'Cancellation created project data' }
Write-Output 'PASS missing WebView2 prompt and cancellation without project changes'
