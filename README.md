# AUREON Chromium

Experimental native Windows Chromium build. The pinned Chromium version is in
`build/chromium-version.txt`. Run `build\build-windows.cmd C:\chromium-build` on
a Windows build host with the Visual Studio and SDK prerequisites documented
by Chromium and at least 100 GiB free disk.

The build patches Chromium's default WebUI new tab page and native toolbar
and tab colors. The page offers Brave Search, Google and DuckDuckGo, and a
local image viewer. Search choice is local to the page and does not change
the address bar search provider. The viewer reads selected images in memory.
No extension is required. Custom themes and accessibility settings can override colors.

Ad blocking, Intelligence Mode integration, persistent gallery management,
profile import into Chromium and the updater still require native integration.
Website Google sign-in requires validation on the compiled browser.

The GitHub workflow tests the separate encrypted migration utility and attempts
the Windows build when runner disk capacity permits. Standard hosted public
runners are free but may lack the disk and time available for a full build.

Migration creates an encrypted sidecar in a new destination. It is not yet
connected to the Chromium profile importer. Tests use synthetic data.
