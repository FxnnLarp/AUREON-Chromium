# AUREON Chromium

Experimental native Windows Chromium build. The pinned Chromium version is in
`build/chromium-version.txt`. Run `build\build-windows.cmd C:\chromium-build` on
a Windows build host with the Visual Studio and SDK prerequisites documented
by Chromium and at least 100 GiB free disk.

The initial build applies AUREON product branding. The black/gold UI,
ad blocking, Brave Search selection, Intelligence Mode integration, gallery,
profile import into Chromium, and updater still require native integration.
Website Google sign-in requires validation on the compiled browser.

The GitHub workflow tests the separate encrypted migration utility and attempts
the Windows build when runner disk capacity permits. Standard hosted public
runners are free but may lack the disk and time available for a full build.

Migration creates an encrypted sidecar in a new destination. It is not yet
connected to the Chromium profile importer. Tests use synthetic data.
