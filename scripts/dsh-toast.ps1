# ============================================================================
# dsh-toast.ps1 - dsh-notify Windows native toast bridge
#
# Portable design (all Windows 10 / 11, compatible with security software):
#   * Uses only built-in Windows PowerShell 5.1 (powershell.exe) + .NET Framework
#   * Uses the built-in WinRT API (Windows.UI.Notifications) for ToastNotification
#   * Unpackaged apps need an AppUserModelID (AUMID) to show toasts:
#        - Register DisplayName/IconUri under HKCU\Software\Classes\AppUserModelId\<AUMID>
#        - Does NOT create any .lnk shortcut (avoids antivirus blocking/deletion)
#   * Notification only (title + body): NO buttons, NO protocol activation,
#     NO wscript/VBS, NO click-to-activate. This keeps antivirus software quiet.
#   * Sound: the selected / imported WAV is played with Windows MCI (winmm.dll,
#     mciSendString) right after the toast is shown. WinRT toast <audio src="file:///...">
#     is unreliable for unpackaged apps (AUMID only), so we do not rely on it.
#     payload.sound=false keeps the toast silent. Default Windows chime is used
#     when sound=true but no playable sound file is supplied / MCI fails.
#     NOTE: Keep every comment in this file ASCII-only. PowerShell 5.1 reads a
#     BOM-less UTF-8 file as ANSI (GBK here), where a Chinese comment can
#     swallow the newline and corrupt the script.
#
# Usage:
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden \
#       -File dsh-toast.ps1 -Show  <payload.json>
# ============================================================================
param(
  [string]$Show
)
$ErrorActionPreference = 'Stop'
$Aumid = 'DSH.Notify'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$PowerShellExe = (Get-Command powershell.exe).Source
$IconPath = Join-Path (Split-Path -Parent $ScriptDir) 'assets\dsh-notify.ico'
if (-not (Test-Path $IconPath)) { $IconPath = "$PowerShellExe,0" }

# ---------------------------------------------------------------------------
# Registry: AUMID (toast identity) only. No custom protocol, no .lnk.
# ---------------------------------------------------------------------------
function Ensure-Aumid {
  $aumidBase = 'HKCU:\Software\Classes\AppUserModelId\' + $Aumid
  try {
    New-Item -Path $aumidBase -Force | Out-Null
    New-ItemProperty -Path $aumidBase -Name 'DisplayName' -Value 'DSH Notify' -PropertyType String -Force | Out-Null
    New-ItemProperty -Path $aumidBase -Name 'IconUri' -Value $IconPath -PropertyType String -Force | Out-Null
  } catch {
    Write-Warning ('dsh-toast: AUMID registration failed: ' + $_.Exception.Message)
  }
}

function Xml-Escape([string]$Value) {
  if ([string]::IsNullOrEmpty($Value)) { return '' }
  return [System.Security.SecurityElement]::Escape($Value)
}

# ---------------------------------------------------------------------------
# Sound playback via MCI (winmm.dll). Works for WAV/MP3/WMA/M4A on Windows
# 10/11 without extra dependencies. Returns $true when playback completed.
# ---------------------------------------------------------------------------
$MciSource = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DshNotifyMci {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string command, StringBuilder returnValue, int returnLength, IntPtr winHandle);
  public static int Send(string command) {
    StringBuilder sb = new StringBuilder(256);
    return mciSendString(command, sb, sb.Capacity, IntPtr.Zero);
  }
}
'@

function Play-MciSound([string]$FilePath) {
  try {
    if (-not ('DshNotifyMci' -as [type])) {
      Add-Type -TypeDefinition $MciSource -Language CSharp
    }
    if (-not (Test-Path -LiteralPath $FilePath)) { return $false }
    $full = [System.IO.Path]::GetFullPath($FilePath)
    $alias = 'dshntoastsound'
    [void][DshNotifyMci]::Send("close $alias")
    if ([DshNotifyMci]::Send('open "' + $full + '" alias ' + $alias) -ne 0) { return $false }
    $playResult = [DshNotifyMci]::Send("play $alias wait")
    [void][DshNotifyMci]::Send("close $alias")
    return ($playResult -eq 0)
  } catch {
    return $false
  }
}

# ---------------------------------------------------------------------------
# Show toast (notification only, no actions)
# ---------------------------------------------------------------------------
function Show-NativeToast([string]$PayloadPath) {
  if (-not (Test-Path $PayloadPath)) { throw ('payload not found: ' + $PayloadPath) }
  $p = Get-Content $PayloadPath -Raw -Encoding UTF8 | ConvertFrom-Json
  Ensure-Aumid

  $title = Xml-Escape ([string]$p.title)
  if ([string]::IsNullOrWhiteSpace($title)) { $title = 'DSH-DeepSeek Harness' }
  $body = Xml-Escape ([string]$p.body)
  $tag = [string]$p.tag
  if ([string]::IsNullOrWhiteSpace($tag)) { $tag = 'dsh-notify' }

  # Sound: when a soundFile is supplied the toast itself is silent and the audio
  # is played by MCI right after Show() (reliable for unpackaged apps).
  # Otherwise fall back to the platform notification chime.
  $sound = $true
  if ($null -ne $p.PSObject.Properties['sound']) { $sound = [bool]$p.sound }
  $soundFile = ''
  if ($null -ne $p.PSObject.Properties['soundFile']) { $soundFile = [string]$p.soundFile }
  $useFileSound = $false
  if ($sound -and -not [string]::IsNullOrWhiteSpace($soundFile) -and (Test-Path -LiteralPath $soundFile)) {
    $useFileSound = $true
    $audio = '<audio silent="true"/>'
  } elseif ($sound) {
    $audio = '<audio src="ms-winsoundevent:Notification.Default" loop="false"/>'
  } else {
    $audio = '<audio silent="true"/>'
  }

  $xml = '<?xml version="1.0" encoding="utf-8"?><toast><visual><binding template="ToastGeneric"><text>' + $title + '</text><text>' + $body + '</text></binding></visual>' + $audio + '</toast>'

  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  $doc = New-Object Windows.Data.Xml.Dom.XmlDocument
  $doc.LoadXml($xml)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $doc
  $toast.Tag = $tag
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($Aumid)
  try { $notifier.RemoveGroupAndTagByTag($tag) | Out-Null } catch { }
  $notifier.Show($toast)

  if ($useFileSound) {
    if (-not (Play-MciSound $soundFile)) {
      # MCI failed (unsupported codec / locked file): play the default system sound instead.
      try {
        [System.Media.SystemSounds]::Asterisk.Play()
        Start-Sleep -Milliseconds 800
      } catch { }
    }
  }
}

if ($Show) { Show-NativeToast $Show; exit 0 }
Write-Error 'dsh-toast.ps1: need -Show <payload.json>'
exit 1
