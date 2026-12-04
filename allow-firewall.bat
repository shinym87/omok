@echo off
chcp 65001 > nul
rem 관리자 권한으로 실행해야 합니다. (우클릭 - 관리자 권한으로 실행)
set PORT=3000
net session > nul 2> nul
if errorlevel 1 (
  echo 관리자 권한이 필요합니다. 이 파일을 우클릭해서 "관리자 권한으로 실행"을 눌러주세요.
  pause
  exit /b 1
)
netsh advfirewall firewall add rule name="Omok %PORT%" dir=in action=allow protocol=TCP localport=%PORT% profile=domain,private
echo Windows 방화벽에 TCP %PORT% 포트 허용 규칙을 추가했습니다.
pause
