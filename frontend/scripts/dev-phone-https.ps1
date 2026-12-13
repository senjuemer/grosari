$ErrorActionPreference = 'Stop'

$clientRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pfxPath = Join-Path $clientRoot '.local-https\server.pfx'
$ipMarkerPath = Join-Path $clientRoot '.local-https\server-ip.txt'
if (-not (Test-Path $pfxPath) -or -not (Test-Path $ipMarkerPath)) {
  throw 'Local HTTPS certificate not found. Run "npm run setup:phone-https" first.'
}

$ipAddress = (& (Join-Path $PSScriptRoot 'get-phone-ip.ps1') | Select-Object -Last 1).Trim()
$storedIp = (Get-Content -Raw $ipMarkerPath).Trim()
if ($storedIp -ne $ipAddress) {
  throw 'The laptop Wi-Fi IP changed since certificate setup. Run "npm run setup:phone-https" to refresh the certificate SAN.'
}

$serverCertificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($pfxPath)
$sanExtension = $serverCertificate.Extensions |
  Where-Object { $_.Oid.Value -eq '2.5.29.17' } |
  Select-Object -First 1
$sanText = if ($sanExtension) { $sanExtension.Format($false) } else { '' }
if (-not $serverCertificate.HasPrivateKey -or $serverCertificate.NotAfter -le (Get-Date) -or $sanText -notmatch [regex]::Escape($ipAddress)) {
  $serverCertificate.Dispose()
  throw 'The local HTTPS certificate is expired or does not match the Wi-Fi IP. Run "npm run setup:phone-https".'
}
$serverCertificate.Dispose()

$env:SARI_POS_PHONE_HOST = $ipAddress
$env:SARI_POS_HTTPS = '1'
Write-Output "Mobile URL: https://${ipAddress}:5174"
npm run dev -- --host $ipAddress --port 5174 --strictPort
exit $LASTEXITCODE
