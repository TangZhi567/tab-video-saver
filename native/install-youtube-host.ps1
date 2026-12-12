param(
    [ValidatePattern('^[a-p]{32}$')]
    [string] $ExtensionId
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.tab_video_saver.youtube'
$extensionRoot = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
if (-not $ExtensionId) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $hash.ComputeHash([Text.Encoding]::Unicode.GetBytes($extensionRoot))
        $hex = [BitConverter]::ToString($bytes).Replace('-', '').Substring(0, 32)
        $ExtensionId = -join ($hex.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32([string]$_, 16)) })
    } finally {
        $hash.Dispose()
    }
}

$python = (Get-Command python.exe -CommandType Application).Source
$downloader = (Get-Command yt-dlp.exe -CommandType Application).Source
$ffmpeg = (Get-Command ffmpeg.exe -CommandType Application).Source
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
$destination = Join-Path $env:LOCALAPPDATA 'TabVideoSaver/native-host'
$manifestFile = Join-Path $destination "$hostName.json"
$launcher = Join-Path $destination 'youtube-host.cmd'

New-Item -ItemType Directory -Path $destination -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'youtube-host.py') -Destination $destination -Force
$encoding = [Text.UTF8Encoding]::new($false)
$paths = @{ ytDlp = $downloader; ffmpeg = $ffmpeg; node = $node.Source } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $destination 'paths.json'), $paths, $encoding)
$start = @(
    '@echo off'
    'setlocal DisableDelayedExpansion'
    'chcp 65001 >nul'
    ('"{0}" -I -u "%~dp0youtube-host.py"' -f $python.Replace('%', '%%'))
) -join "`r`n"
[IO.File]::WriteAllText($launcher, $start + "`r`n", $encoding)
$manifest = @{
    name = $hostName
    description = 'Tab Video Saver YouTube downloader'
    path = $launcher
    type = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifestFile, $manifest, $encoding)

$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Google\Chrome\NativeMessagingHosts\$hostName")
try {
    $key.SetValue('', $manifestFile, [Microsoft.Win32.RegistryValueKind]::String)
} finally {
    $key.Dispose()
}
Write-Output "Registered $hostName for Chrome extension $ExtensionId"
