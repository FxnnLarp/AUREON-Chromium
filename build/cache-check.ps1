$ErrorActionPreference = 'Stop'
for ($attempt = 0; $attempt -lt 10; $attempt++) {
    $statsJson = & sccache --show-stats --stats-format=json
    if ($LASTEXITCODE -ne 0) { throw 'Unable to query compiler cache.' }
    $stats = ($statsJson | ConvertFrom-Json).stats
    $hits = 0
    foreach ($property in $stats.cache_hits.counts.PSObject.Properties) {
        $hits += [long]$property.Value
    }
    if ($stats.cache_writes -gt 0 -or $hits -gt 0) {
        Write-Host "Compiler cache test: $($stats.compile_requests) requests, $($stats.cache_writes) writes, $hits hits."
        exit 0
    }
    Start-Sleep -Seconds 2
}
& sccache --show-stats
throw 'The compiler cache did not store or restore the test object.'
