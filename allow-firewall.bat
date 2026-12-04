@echo off
chcp 65001 > nul
rem 관리자 권한으로 실행해야 합니다. (우클릭 - 관리자 권한으로 실행)
rem 포트는 .env의 PORT 값을 쓰고, 없으면 7777을 쓴다.
cd /d "%~dp0"
set PORT=7777
if exist .env (
  for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do (
    if /i "%%a"=="PORT" set PORT=%%b
  )
)
net session > nul 2> nul
if errorlevel 1 (
  echo 관리자 권한이 필요합니다. 이 파일을 우클릭해서 "관리자 권한으로 실행"을 눌러주세요.
  pause
  exit /b 1
)
netsh advfirewall firewall add rule name="Omok %PORT%" dir=in action=allow protocol=TCP localport=%PORT% profile=domain,private
echo Windows 방화벽에 TCP %PORT% 포트 허용 규칙을 추가했습니다.
pause
