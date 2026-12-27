@echo off
rem Starts L1oid and opens it in your browser (Windows).
rem   start.bat          only this computer
rem   start.bat --lan    also reachable from phones/PCs on your network
rem   start.bat --help   every option
cd /d "%~dp0"
where py >nul 2>nul && (py -3 server.py %* & goto :eof)
where python >nul 2>nul && (python server.py %* & goto :eof)
echo L1oid needs Python 3.8 or newer (https://www.python.org/downloads/).
pause
exit /b 1
