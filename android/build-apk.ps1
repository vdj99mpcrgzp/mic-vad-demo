# Build ConstantMic.apk with JDK + Android SDK build-tools (no Gradle).
$ErrorActionPreference = 'Stop'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Sdk = "$env:LOCALAPPDATA\Android\Sdk"
$Bt = "$Sdk\build-tools\34.0.0"
$Jar = "$Sdk\platforms\android-28\android.jar"
$JavaHome = (Get-ChildItem "C:\Program Files\Eclipse Adoptium" -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
$env:JAVA_HOME = $JavaHome
$env:PATH = "$JavaHome\bin;$Bt;$env:PATH"
$Build = Join-Path $Here 'build'
New-Item -ItemType Directory -Force (Join-Path $Build 'classes'), (Join-Path $Build 'dex') | Out-Null

$Keystore = Join-Path $Here 'debug.keystore'
if (-not (Test-Path $Keystore)) {
    keytool -genkeypair -keystore $Keystore -storepass android -keypass android `
        -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 `
        -dname "CN=Android Debug,O=Harness,C=US"
}

& "$Bt\aapt2.exe" link -o (Join-Path $Build 'app-unsigned.apk') -I $Jar `
    --manifest (Join-Path $Here 'AndroidManifest.xml') --min-sdk-version 24 --target-sdk-version 28
if ($LASTEXITCODE) { throw "aapt2 link failed $LASTEXITCODE" }

$sources = Get-ChildItem (Join-Path $Here 'src') -Recurse -Filter *.java | ForEach-Object FullName
javac -source 8 -target 8 -nowarn -cp $Jar -d (Join-Path $Build 'classes') $sources
if ($LASTEXITCODE) { throw "javac failed $LASTEXITCODE" }

& "$Bt\d8.bat" --release --output (Join-Path $Build 'dex') (Get-ChildItem (Join-Path $Build 'classes') -Recurse -Filter *.class | ForEach-Object FullName)
if ($LASTEXITCODE) { throw "d8 failed $LASTEXITCODE" }

Push-Location (Join-Path $Build 'dex')
& "$Bt\aapt.exe" add (Join-Path $Build 'app-unsigned.apk') classes.dex
Pop-Location
if ($LASTEXITCODE) { throw "aapt add failed $LASTEXITCODE" }

$Aligned = Join-Path $Build 'app-aligned.apk'
$Out = Join-Path $Here 'ConstantMic.apk'
& "$Bt\zipalign.exe" -f -p 4 (Join-Path $Build 'app-unsigned.apk') $Aligned
if ($LASTEXITCODE) { throw "zipalign failed $LASTEXITCODE" }
& "$Bt\apksigner.bat" sign --ks $Keystore --ks-pass pass:android --key-pass pass:android `
    --v1-signing-enabled true --v2-signing-enabled true --out $Out $Aligned
if ($LASTEXITCODE) { throw "apksigner failed $LASTEXITCODE" }
& "$Bt\apksigner.bat" verify --verbose $Out
if ($LASTEXITCODE) { throw "apksigner verify failed $LASTEXITCODE" }
Write-Host "BUILT $Out ($((Get-Item $Out).Length) bytes)"
