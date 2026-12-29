# Builds the program in the project folder. Only needed again after changing a .cs file: the pages in public/ are shown as they are.
# Another -Name is for trying out a version beside others: NAME.exe then shows the pages in the folder NAME next to it.
param([string]$Name = 'm8-array', [string]$To = (Split-Path $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$app = $PSScriptRoot; $lib = Join-Path $app 'webview2'; $out = Join-Path $To "$Name.exe"; $trial = @(); if ($Name -ne 'm8-array') { $trial += '/define:TRIAL' }
$csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo @trial /target:winexe /platform:x64 /optimize+ "/out:$out" "/win32icon:$app\icon.ico" "/win32manifest:$app\app.manifest" `
  "/r:$lib\Microsoft.Web.WebView2.Core.dll" "/r:$lib\Microsoft.Web.WebView2.WinForms.dll" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.dll /r:System.Core.dll /r:System.Management.dll /r:Microsoft.VisualBasic.dll `
  "$app\window.cs" "$app\server.cs" "$app\library.cs" "$app\link.cs" "$app\json.cs"
if ($LASTEXITCODE) { throw 'Build failed.' }
"Built $out"
