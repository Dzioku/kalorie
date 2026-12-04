# Prosty serwer do testów na komputerze: http://localhost:8765
param([int]$Port = 8765)
$root = $PSScriptRoot
$types = @{ '.html'='text/html; charset=utf-8'; '.js'='text/javascript; charset=utf-8'; '.css'='text/css; charset=utf-8'; '.webmanifest'='application/manifest+json'; '.png'='image/png' }
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "Aplikacja: http://localhost:$Port  (Ctrl+C konczy)"
try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $name = $ctx.Request.Url.AbsolutePath.TrimStart('/')
    if ($name -eq '') { $name = 'index.html' }
    $file = Join-Path $root $name
    $ext = [IO.Path]::GetExtension($name)
    # tylko pliki aplikacji z tego folderu (bez podkatalogow)
    if ($name -notmatch '[\\/]' -and $types.ContainsKey($ext) -and (Test-Path -LiteralPath $file -PathType Leaf)) {
      $bytes = [IO.File]::ReadAllBytes($file)
      $ctx.Response.ContentType = $types[$ext]
      $ctx.Response.ContentLength64 = $bytes.Length
      # przerwane polaczenie nie moze zatrzymac serwera
      try { if ($ctx.Request.HttpMethod -ne 'HEAD') { $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length) } } catch {}
    } else {
      $ctx.Response.StatusCode = 404
    }
    try { $ctx.Response.Close() } catch {}
  }
} finally { $listener.Stop() }
