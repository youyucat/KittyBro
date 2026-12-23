Add-Type -AssemblyName System.Drawing
$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

function New-RoundedRect([int]$x, [int]$y, [int]$w, [int]$h, [int]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

$rect = New-Object System.Drawing.Rectangle 8, 8, 240, 240
$bg = New-RoundedRect 8 8 240 240 54
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 12, 122, 245))
$g.FillPath($brush, $bg)
$glow = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(36, 255, 255, 255))
$g.FillEllipse($glow, 10, -40, 236, 170)

# 芯片外框
$chip = New-RoundedRect 78 78 100 100 20
$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(235, 255, 255, 255), 9)
$g.DrawPath($pen, $chip)

# 引脚
foreach ($off in @(104, 128, 152)) {
  $g.DrawLine($pen, $off, 56, $off, 76)
  $g.DrawLine($pen, $off, 180, $off, 200)
  $g.DrawLine($pen, 56, $off, 76, $off)
  $g.DrawLine($pen, 180, $off, 200, $off)
}

# 内部波形（嵌入式/示波器意象）
$wavePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, 10)
$wavePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$wavePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawLines($wavePen, @(
  (New-Object System.Drawing.PointF 94, 132),
  (New-Object System.Drawing.PointF 112, 132),
  (New-Object System.Drawing.PointF 122, 108),
  (New-Object System.Drawing.PointF 136, 152),
  (New-Object System.Drawing.PointF 148, 120),
  (New-Object System.Drawing.PointF 158, 132),
  (New-Object System.Drawing.PointF 164, 132)
))

$bmp.Save("$PSScriptRoot\icon.png", [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "icon.png saved"
