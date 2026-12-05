' Starts the subtitle helper on Windows with no window.
' To start it at every login: press Win+R, type shell:startup, and put a
' shortcut to this file in the folder that opens.
' Needs Node.js 22+ and helper.env next to this file (see helper.env.example).
Option Explicit
Dim shell, fso, here
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = here
shell.Run "cmd /c node --env-file=helper.env embedded-helper.mjs >> helper.log 2>&1", 0, False
