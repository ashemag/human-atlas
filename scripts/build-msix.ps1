$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sdkBin = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin'
$makeAppx = Get-ChildItem -Path "$sdkBin\*\x64\MakeAppx.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
    Select-Object -First 1
if (-not $makeAppx) { throw 'Install the Windows SDK with MakeAppx.exe.' }

$version = (Get-Content -Raw "$root\package.json" | ConvertFrom-Json).version
if ($version -notmatch '^[1-9]\d*\.\d+\.\d+$' -or
    ($version.Split('.') | Where-Object { [long]$_ -gt 65535 })) {
    throw "Unsupported Microsoft Store package version: $version"
}

$target = Join-Path $root 'src-tauri\target\store'
$output = Join-Path $target "Anatolume_$($version)_x64.msix"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("anatolume-msix-" + [guid]::NewGuid())
$oldTarget = $env:CARGO_TARGET_DIR
$oldStore = $env:VITE_MICROSOFT_STORE
Push-Location $root
try {
    $env:CARGO_TARGET_DIR = $target
    $env:VITE_MICROSOFT_STORE = 'true'
    npm.cmd run tauri -- build --target x86_64-pc-windows-msvc --no-bundle --features microsoft-store -- --locked
    if ($LASTEXITCODE -ne 0) { throw "Tauri build failed ($LASTEXITCODE)." }

    New-Item -ItemType Directory -Path "$stage\Assets" -Force | Out-Null
    Copy-Item -LiteralPath "$target\x86_64-pc-windows-msvc\release\anatolume.exe" -Destination $stage
    Copy-Item -LiteralPath "$root\LICENSE", "$root\public\ATTRIBUTION.md" -Destination $stage
    foreach ($icon in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
        Copy-Item -LiteralPath "$root\src-tauri\icons\$icon" -Destination "$stage\Assets"
    }
    $manifest = New-Object System.Xml.XmlDocument
    $manifest.Load("$PSScriptRoot\msix\AppxManifest.xml")
    $manifest.DocumentElement['Identity'].SetAttribute('Version', "$version.0")
    $manifest.Save("$stage\AppxManifest.xml")

    & $makeAppx.FullName pack /o /d $stage /p $output
    if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed ($LASTEXITCODE)." }
    Write-Host "Microsoft Store package: $output"
} finally {
    Pop-Location
    $env:CARGO_TARGET_DIR = $oldTarget
    $env:VITE_MICROSOFT_STORE = $oldStore
    if ((Test-Path -LiteralPath $stage) -and
        (Resolve-Path -LiteralPath $stage).Path -eq [IO.Path]::GetFullPath($stage)) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
