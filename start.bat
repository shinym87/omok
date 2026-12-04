@echo off
chcp 65001 > nul
rem 이 파일은 실행 중에 내용이 바뀌면 Windows가 이상하게 동작할 수 있어서 되도록 고치지 않는다.
rem 포트 등 설정은 .env 파일에서 바꾼다. (.env.example 참고)
cd /d "%~dp0"
title 사내 오목 서버
where node > nul 2> nul
if errorlevel 1 (
  echo Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)
:run
node run.js
if errorlevel 3 if not errorlevel 4 goto run
pause
