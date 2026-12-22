param([Parameter(Mandatory = $true)][string]$TokenFile)
# Сохраняет токен Telegram-бота (от @BotFather) в локальный файл. Файл не попадает в репозиторий.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Host ''
Write-Host 'Вставьте токен бота от @BotFather (правый клик мышью = вставить) и нажмите Enter:'
$t = (Read-Host).Trim()
if ($t -notmatch '^\d+:[A-Za-z0-9_-]{30,}$') {
  Write-Host 'Это не похоже на токен. Он выглядит так: 1234567890:AAH...(длинная строка). Попробуйте ещё раз.' -ForegroundColor Red
  exit 1
}
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $r = Invoke-RestMethod -Uri "https://api.telegram.org/bot$t/getMe" -TimeoutSec 20
} catch {
  Write-Host 'Telegram не принял этот токен (или нет интернета). Проверьте и попробуйте ещё раз.' -ForegroundColor Red
  exit 1
}
Set-Content -Path $TokenFile -Value $t -Encoding ascii
Write-Host ''
Write-Host "Готово! Бот @$($r.result.username) подключён." -ForegroundColor Green
Write-Host 'Закройте окна программы Expo Cargo AST и запустите start-expo-cargo.cmd заново.'
