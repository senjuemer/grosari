$ErrorActionPreference = 'Stop'

$ipAddress = (& (Join-Path $PSScriptRoot 'get-phone-ip.ps1') | Select-Object -Last 1).Trim()
$clientRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$certificateDirectory = Join-Path $clientRoot '.local-https'
$publicDirectory = Join-Path $clientRoot 'public'
$pfxPath = Join-Path $certificateDirectory 'server.pfx'
$ipMarkerPath = Join-Path $certificateDirectory 'server-ip.txt'
$publicCertificatePath = Join-Path $publicDirectory 'local-ca.cer'
$caSubject = 'CN=Grosari POS Local Development CA'
$serverSubject = 'CN=Grosari POS Local HTTPS'

New-Item -ItemType Directory -Force -Path $certificateDirectory, $publicDirectory | Out-Null

$caCertificates = @(
  Get-ChildItem Cert:\CurrentUser\My |
    Where-Object { $_.Subject -eq $caSubject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
    Sort-Object NotAfter -Descending
)

$existingServerCertificate = $null
if (Test-Path $pfxPath) {
  try {
    $existingServerCertificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($pfxPath)
  } catch {
    $existingServerCertificate = $null
  }
}

$caCertificate = $null
if ($existingServerCertificate) {
  $caCertificate = $caCertificates |
    Where-Object { $_.Subject -eq $existingServerCertificate.Issuer } |
    Select-Object -First 1
}
if (-not $caCertificate) {
  $caCertificate = $caCertificates | Select-Object -First 1
}

if (-not $caCertificate) {
  $caCertificate = New-SelfSignedCertificate `
    -Type Custom `
    -Subject $caSubject `
    -FriendlyName 'Grosari POS Local Development CA' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(5) `
    -KeyExportPolicy Exportable `
    -KeyUsage CertSign, CRLSign `
    -TextExtension @(
      '2.5.29.19={critical}{text}ca=1&pathlength=0'
    )
}

$reuseServerCertificate = $false
if ($existingServerCertificate -and $existingServerCertificate.HasPrivateKey) {
  $sanExtension = $existingServerCertificate.Extensions |
    Where-Object { $_.Oid.Value -eq '2.5.29.17' } |
    Select-Object -First 1
  $sanText = if ($sanExtension) { $sanExtension.Format($false) } else { '' }
  $storedIp = if (Test-Path $ipMarkerPath) { (Get-Content -Raw $ipMarkerPath).Trim() } else { '' }
  $reuseServerCertificate = $existingServerCertificate.Issuer -eq $caCertificate.Subject `
    -and $existingServerCertificate.NotAfter -gt (Get-Date) `
    -and $storedIp -eq $ipAddress `
    -and $sanText -match [regex]::Escape($ipAddress) `
    -and $sanText -match 'localhost'
}

if ($reuseServerCertificate) {
  $serverCertificate = $existingServerCertificate
} else {
  if ($existingServerCertificate) {
    $existingServerCertificate.Dispose()
  }

  $serverCertificate = New-SelfSignedCertificate `
    -Type Custom `
    -Subject $serverSubject `
    -FriendlyName 'Grosari POS Local HTTPS' `
    -Signer $caCertificate `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(3) `
    -KeyExportPolicy Exportable `
    -KeyUsage DigitalSignature, KeyEncipherment `
    -TextExtension @(
      "2.5.29.17={text}DNS=localhost&IPAddress=$ipAddress",
      '2.5.29.19={critical}{text}ca=0',
      '2.5.29.37={text}1.3.6.1.5.5.7.3.1'
    )

  [System.IO.File]::WriteAllBytes(
    $pfxPath,
    $serverCertificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx)
  )
  Set-Content -Path $ipMarkerPath -Value $ipAddress -NoNewline
}

Export-Certificate -Cert $caCertificate -FilePath $publicCertificatePath -Type CERT -Force | Out-Null

Get-ChildItem Cert:\CurrentUser\My |
  Where-Object { $_.Subject -eq $serverSubject -and $_.Thumbprint -ne $serverCertificate.Thumbprint } |
  ForEach-Object { Remove-Item -Path $_.PSPath -Force }

Write-Output ''
Write-Output 'Local HTTPS certificate is ready; the existing local CA is reused.'
Write-Output 'Desktop address: http://localhost:5173'
Write-Output "Phone address: https://${ipAddress}:5174"
Write-Output "Active laptop IPv4: ${ipAddress}"
Write-Output "Public CA certificate (transfer this file to the phone): ${publicCertificatePath}"
Write-Output 'Install and trust that CA certificate on the phone, then run npm run dev:https.'
