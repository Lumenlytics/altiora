' Starts the Altiora app with no window. The logon task runs this, since a
' task that runs node directly opens a console window that stays on screen.
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = repo
shell.Run "node """ & repo & "\app\server.js""", 0, False
