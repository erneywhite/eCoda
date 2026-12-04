<#
.SYNOPSIS
  Dev tool: logs every new visible top-level window for a while.

.DESCRIPTION
  Polls the top-level windows every -IntervalMs milliseconds for -Seconds
  seconds. Each window that becomes visible and was not visible on the
  previous poll is written to -Out as one tab-separated line: time, hwnd,
  process name, pid, window class, title, rect (left,top,right,bottom and
  size). A window that disappears gets a "gone" line, so short-lived ones
  show how long they lived. Windows already visible at the start are listed
  once with the "start" tag. No network.

  Used to find out who owns the black rectangle that flashes during an
  eCoda update: start it, then run the update.

.EXAMPLE
  pwsh -NoProfile -File scripts/poll-windows.ps1 -Seconds 120 -Out $env:TEMP\windows.log
#>
param(
  [int]$Seconds = 60,
  [int]$IntervalMs = 50,
  [string]$Out = (Join-Path ([IO.Path]::GetTempPath()) 'ecoda-windows.log')
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WinPoll {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);

  public class Info {
    public long Hwnd; public uint Pid; public string Cls; public string Title; public RECT Rect;
  }

  public static List<Info> Visible() {
    var list = new List<Info>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var i = new Info { Hwnd = h.ToInt64() };
      GetWindowThreadProcessId(h, out i.Pid);
      var sb = new StringBuilder(256);
      GetClassName(h, sb, sb.Capacity); i.Cls = sb.ToString();
      sb.Clear(); sb.EnsureCapacity(512);
      GetWindowText(h, sb, 512); i.Title = sb.ToString();
      GetWindowRect(h, out i.Rect);
      list.Add(i);
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@

$procNames = @{}
function Get-ProcName([uint32]$procId) {
  if (-not $procNames.ContainsKey($procId)) {
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    $procNames[$procId] = if ($p) { $p.ProcessName } else { '?' }
  }
  $procNames[$procId]
}

function Format-Line([string]$tag, $w) {
  $r = $w.Rect
  $size = '{0}x{1}' -f ($r.Right - $r.Left), ($r.Bottom - $r.Top)
  $time = (Get-Date).ToString('HH:mm:ss.fff')
  "$time`t$tag`t0x{0:X}`t{1}`t{2}`t{3}`t{4}`t{5},{6},{7},{8}`t{9}" -f `
    $w.Hwnd, (Get-ProcName $w.Pid), $w.Pid, $w.Cls, $w.Title, $r.Left, $r.Top, $r.Right, $r.Bottom, $size
}

$writer = [IO.StreamWriter]::new($Out, $false, [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
try {
  $writer.WriteLine("time`ttag`thwnd`tprocess`tpid`tclass`ttitle`trect`tsize")
  $seen = @{}
  foreach ($w in [WinPoll]::Visible()) {
    $seen[$w.Hwnd] = $w
    $writer.WriteLine((Format-Line 'start' $w))
  }
  Write-Host "Polling for $Seconds s every $IntervalMs ms, log: $Out"
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds $IntervalMs
    $now = @{}
    foreach ($w in [WinPoll]::Visible()) {
      $now[$w.Hwnd] = $w
      if (-not $seen.ContainsKey($w.Hwnd)) { $writer.WriteLine((Format-Line 'new' $w)) }
    }
    foreach ($h in @($seen.Keys)) {
      if (-not $now.ContainsKey($h)) { $writer.WriteLine((Format-Line 'gone' $seen[$h])) }
    }
    $seen = $now
  }
} finally {
  $writer.Dispose()
}
Write-Host "Done: $Out"
