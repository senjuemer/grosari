$ErrorActionPreference = 'Stop'

function Test-PrivateIPv4([string] $address) {
  $parts = $address.Split('.')
  if ($parts.Count -ne 4) { return $false }

  foreach ($part in $parts) {
    if ($part -notmatch '^\d{1,3}$' -or [int]$part -gt 255) { return $false }
  }

  $first = [int]$parts[0]
  $second = [int]$parts[1]
  return $first -eq 10 `
    -or ($first -eq 172 -and $second -ge 16 -and $second -le 31) `
    -or ($first -eq 192 -and $second -eq 168)
}

$configurations = Get-NetIPConfiguration |
  Where-Object { $_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway }

$addresses = foreach ($configuration in $configurations) {
  foreach ($address in $configuration.IPv4Address) {
    if ($address.AddressState -eq 'Preferred' -and (Test-PrivateIPv4 $address.IPAddress)) {
      [pscustomobject]@{
        IPAddress = $address.IPAddress
        InterfaceAlias = $configuration.InterfaceAlias
      }
    }
  }
}

$wifiAddress = $addresses | Where-Object { $_.InterfaceAlias -match '(?i)wi-?fi|wlan|wireless' } | Select-Object -First 1
$selectedAddress = if ($wifiAddress) { $wifiAddress } else { $addresses | Select-Object -First 1 }

if (-not $selectedAddress) {
  throw 'No active private IPv4 address was found. Connect the laptop to the same Wi-Fi network as your phone.'
}

Write-Output $selectedAddress.IPAddress
