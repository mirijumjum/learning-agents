<#
.SYNOPSIS
  One entry point to prepare, test, build and try everything in this repository.

.DESCRIPTION
  check     Shows which tools this PC has and what each one is for. Installs nothing.
  setup     Installs the dependencies of each piece inside this folder (server\.venv, node_modules, NuGet).
  test      Runs the automated tests of the three pieces.
  build     Builds both extensions and leaves the installers in dist\.
  install   Installs the VS Code extension built before (dist\devfactory-vscode.vsix).
  serve     Starts the server on this PC: with server\.env if it exists, or with the simulated model.
  pdf       Regenerates the PDF of every manual from its Markdown.

  A piece whose tool is missing (Python, Node.js, .NET or Visual Studio) is skipped with a warning.

.EXAMPLE
  .\dev.ps1 check
.EXAMPLE
  .\dev.ps1 test server
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet("check", "setup", "test", "build", "install", "serve", "pdf")]
    [string]$Command,

    [Parameter(Position = 1)]
    [ValidateSet("all", "server", "vscode", "visual-studio")]
    [string]$Piece = "all"
)
$ErrorActionPreference = "Stop"

$server = Join-Path $PSScriptRoot "server"
$vscode = Join-Path $PSScriptRoot "extensions\vscode"
$visualStudio = Join-Path $PSScriptRoot "extensions\visual-studio"
$extension = Join-Path $visualStudio "src\DevFactory.VisualStudio\DevFactory.VisualStudio.csproj"
$coreTests = Join-Path $visualStudio "tests\DevFactory.Core.Tests\DevFactory.Core.Tests.csproj"
$dist = Join-Path $PSScriptRoot "dist"
$venvPython = Join-Path $server ".venv\Scripts\python.exe"
$script:skipped = @()

function Test-Tool([string]$Name) { [bool](Get-Command $Name -ErrorAction SilentlyContinue) }

function Get-PythonVersion {
    if (-not (Test-Tool "python")) { return $null }
    $text = & python -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $text) { return $null } # the Microsoft Store placeholder
    [version]$text
}

function Test-Python { $version = Get-PythonVersion; $version -and $version -ge [version]"3.10" }
function Test-Node { (Test-Tool "node") -and [int](((& node --version) -replace "^v", "") -split "\.")[0] -ge 20 }
function Test-DotNet { (Test-Tool "dotnet") -and [bool](& dotnet --list-sdks | Where-Object { [int]($_ -split "\.")[0] -ge 8 }) }

# Visual Studio's MSBuild (or the one of its Build Tools): "dotnet build" cannot make this installer.
function Get-MSBuild {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if (-not (Test-Path $vswhere)) { return $null }
    & $vswhere -latest -products * -version "[17.9,19.0)" -find "MSBuild\Current\Bin\MSBuild.exe" | Select-Object -First 1
}

# Builds the Visual Studio extension. Without the .NET workload, Visual Studio does not find the .NET SDK by
# itself: it is told where the installed one is, only while it builds.
function Invoke-VsixBuild {
    $msbuild = Get-MSBuild
    $before = $env:MSBuildSDKsPath, $env:MSBuildEnableWorkloadResolver
    try {
        if (-not (Test-Path (Join-Path (Split-Path $msbuild) "SdkResolvers\Microsoft.DotNet.MSBuildSdkResolver"))) {
            $sdk = & dotnet --list-sdks | Where-Object { $_ -match "^8\." } | Select-Object -Last 1
            if (-not $sdk) { throw "Install the .NET 8 SDK, or the '.NET desktop development' workload of Visual Studio." }
            $env:MSBuildSDKsPath = Join-Path ($sdk -replace "^.*\[(.+)\]$", '$1') "$(($sdk -split ' ')[0])\Sdks"
            $env:MSBuildEnableWorkloadResolver = "false"
        }
        Invoke-In $visualStudio $msbuild @($extension, "-restore", "-p:Configuration=Release", "-v:minimal", "-nologo")
    }
    finally { $env:MSBuildSDKsPath, $env:MSBuildEnableWorkloadResolver = $before }
}

# Runs a program in a folder and stops the script if it fails.
function Invoke-In([string]$Folder, [string]$Program, [string[]]$Arguments) {
    Push-Location $Folder
    try {
        & $Program @Arguments
        if ($LASTEXITCODE -ne 0) { throw "'$Program $($Arguments -join ' ')' failed with code $LASTEXITCODE." }
    }
    finally { Pop-Location }
}

# Runs $Action for a piece if it was asked for and its tool is installed.
function Step([string]$Name, [bool]$Ready, [string]$Needs, [scriptblock]$Action) {
    if ($Piece -ne "all" -and $Piece -ne $Name) { return }
    if (-not $Ready) {
        Write-Warning "$Name skipped: it needs $Needs."
        $script:skipped += $Name
        return
    }
    Write-Host "`n== $Command $Name ==" -ForegroundColor Cyan
    & $Action
}

function Show-Tool([string]$Name, [bool]$Found, [string]$Purpose) {
    $mark = "missing"; $color = "Yellow"
    if ($Found) { $mark = "ok"; $color = "Green" }
    Write-Host ("  {0,-8}" -f $mark) -ForegroundColor $color -NoNewline
    Write-Host ("{0,-24}{1}" -f $Name, $Purpose)
}

$node = "Node.js 20 or later"
$dotnet = "the .NET 8 SDK or later"

switch ($Command) {
    "check" {
        Write-Host "Tools on this PC:"
        Show-Tool "Git" (Test-Tool "git") "everything"
        Show-Tool "Python 3.10+" (Test-Python) "server"
        Show-Tool "Node.js 20+" (Test-Node) "extensions/vscode"
        Show-Tool "VS Code (code)" (Test-Tool "code") "extensions/vscode: install and test"
        Show-Tool ".NET SDK 8+" (Test-DotNet) "extensions/visual-studio"
        Show-Tool "Visual Studio 17.9+" ([bool](Get-MSBuild)) "extensions/visual-studio: build and use"
        Show-Tool "Docker" (Test-Tool "docker") "only on the machine that hosts the server"
    }
    "setup" {
        Step "server" (Test-Python) "Python 3.10 or later" {
            if (-not (Test-Path $venvPython)) { Invoke-In $server "python" @("-m", "venv", ".venv") }
            Invoke-In $server $venvPython @("-m", "pip", "install", "-e", ".[anthropic,dev]")
        }
        Step "vscode" (Test-Node) $node { Invoke-In $vscode "npm" @("ci") }
        Step "visual-studio" (Test-DotNet) $dotnet { Invoke-In $visualStudio "dotnet" @("restore", $coreTests) }
    }
    "test" {
        Step "server" (Test-Path $venvPython) "'.\dev.ps1 setup server' first" { Invoke-In $server $venvPython @("-m", "pytest", "-q") }
        Step "vscode" (Test-Path (Join-Path $vscode "node_modules")) "'.\dev.ps1 setup vscode' first" { Invoke-In $vscode "npm" @("test") }
        Step "visual-studio" (Test-DotNet) $dotnet { Invoke-In $visualStudio "dotnet" @("test", $coreTests, "-c", "Release") }
    }
    "build" {
        New-Item -ItemType Directory -Force $dist | Out-Null
        Step "vscode" (Test-Path (Join-Path $vscode "node_modules")) "'.\dev.ps1 setup vscode' first" {
            Invoke-In $vscode "npm" @("run", "package")
            Copy-Item (Join-Path $vscode "devfactory.vsix") (Join-Path $dist "devfactory-vscode.vsix") -Force
        }
        Step "visual-studio" ((Test-DotNet) -and (Get-MSBuild)) "$dotnet and Visual Studio 2022 17.9 or later" {
            Invoke-VsixBuild
            $built = Join-Path $visualStudio "src\DevFactory.VisualStudio\bin\Release\net472\DevFactory.VisualStudio.vsix"
            Copy-Item $built (Join-Path $dist "devfactory-visual-studio.vsix") -Force
        }
        Write-Host "`nInstallers in ${dist}:"
        Get-ChildItem $dist -Filter *.vsix | ForEach-Object { Write-Host "  $($_.Name)  ($([math]::Round($_.Length / 1KB)) KB)" }
    }
    "install" {
        $vsix = Join-Path $dist "devfactory-vscode.vsix"
        if (-not (Test-Path $vsix)) { throw "Run '.\dev.ps1 build vscode' first." }
        if (-not (Test-Tool "code")) { throw "The 'code' command is missing: in VS Code, install the .vsix from the Extensions view." }
        Invoke-In $PSScriptRoot "code" @("--install-extension", $vsix, "--force")
        Write-Host "Reload VS Code. For Visual Studio, close it and double-click dist\devfactory-visual-studio.vsix."
    }
    "serve" {
        if (-not (Test-Path $venvPython)) { throw "Run '.\dev.ps1 setup server' first." }
        $settings = Join-Path $server ".env"
        if (Test-Path $settings) {
            Write-Host "Using server\.env. Stop with Ctrl+C."
            Invoke-In $server $venvPython @("-m", "devfactory", "--env-file", ".env", "serve")
        }
        else {
            Write-Host "No server\.env: simulated model, nothing leaves this PC. http://localhost:8080 - stop with Ctrl+C."
            $env:DEVFACTORY_PROVIDER = "mock"
            Invoke-In $server $venvPython @("-m", "devfactory", "serve")
        }
    }
    "pdf" { Invoke-In $PSScriptRoot "python" @("docs\pdf\build.py") }
}

if ($script:skipped) { Write-Warning "Skipped: $($script:skipped -join ', '). See '.\dev.ps1 check'." }
