@echo off
setlocal
set "DEPOT_TOOLS_WIN_TOOLCHAIN=0"
set "CHROMIUM_ROOT=%~1"
set "AUREON_ROOT=%~dp0.."
set /p CHROMIUM_VERSION=<"%~dp0chromium-version.txt"
if not exist "%CHROMIUM_ROOT%" mkdir "%CHROMIUM_ROOT%"
cd /d "%CHROMIUM_ROOT%" || exit /b 1
if not exist depot_tools git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git depot_tools || exit /b 1
set "PATH=%CHROMIUM_ROOT%\depot_tools;%PATH%"
if not exist .gclient call gclient config --unmanaged https://chromium.googlesource.com/chromium/src.git || exit /b 1
call gclient sync --no-history --revision src@refs/tags/%CHROMIUM_VERSION% || exit /b 1
powershell -NoProfile -File "%~dp0brand.ps1" -Source "%CHROMIUM_ROOT%\src" || exit /b 1
cd src || exit /b 1
if not exist out\Aureon mkdir out\Aureon
(
echo is_debug = false
echo is_component_build = false
echo symbol_level = 0
echo blink_symbol_level = 0
echo v8_symbol_level = 0
echo is_official_build = true
echo chrome_pgo_phase = 0
if defined AUREON_USE_SCCACHE echo cc_wrapper = "sccache"
if defined AUREON_USE_SCCACHE echo use_thin_lto = false
if defined AUREON_USE_SCCACHE echo use_clang_modules = false
echo is_chrome_branded = false
echo target_cpu = "x64"
) > out\Aureon\args.gn
call gn gen out\Aureon || exit /b 1
if defined AUREON_USE_SCCACHE (
  call autoninja -C out\Aureon obj/base/base/user_action.obj || exit /b 1
  powershell -NoProfile -File "%~dp0cache-check.ps1" || exit /b 1
)
call autoninja -C out\Aureon chrome mini_installer || exit /b 1
