@echo off
cd /d "%~dp0"
node Launch-TechnoAI.mjs
if errorlevel 1 pause