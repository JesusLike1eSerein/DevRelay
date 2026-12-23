@echo off
setlocal
set "NODE_EXE=node"
"%NODE_EXE%" "%~dp0src\server.mjs" --http
endlocal
