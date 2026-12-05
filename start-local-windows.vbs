' Everything on this computer, no server elsewhere: starts the addon server
' (on 127.0.0.1:7860, reachable from this computer only) and the subtitle
' helper, both with no window.
' To start them at every login: press Win+R, type shell:startup, and put a
' shortcut to this file in the folder that opens.
'
' Needs Node.js 22+ and a .env file next to this file (copy .env.example):
' at least ADDON_SECRET and GEMINI_API_KEY. In Stremio for Windows, install
'   http://127.0.0.1:7860/<ADDON_SECRET>/manifest.json
' See README, "Everything on one computer".
'
' Values set here win over .env (node --env-file does not override them).
Option Explicit
Dim shell, fso, here
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
If Not fso.FolderExists(here & "\logs") Then fso.CreateFolder(here & "\logs")
shell.Run "cmd /c set HOST=127.0.0.1&& set PORT=7860&& node --env-file=.env src\server.js >> logs\server.log 2>&1", 0, False
' The helper reads the English track of what Stremio plays here and sends it to that server.
shell.Run "cmd /c set SERVER_URL=http://127.0.0.1:7860&& set HELPER_LAN=off&& node --env-file=.env helper\embedded-helper.mjs >> logs\helper.log 2>&1", 0, False
