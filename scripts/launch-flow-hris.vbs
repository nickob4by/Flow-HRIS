' Instant zero-PowerShell launcher for FLOW HRIS
Option Explicit

Dim fso, shell, scriptDir, appDir, serverJs, healthUrl, appUrl, serverOnly
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = fso.GetParentFolderName(scriptDir)
serverJs = appDir & "\dist-server\index.mjs"
healthUrl = "http://127.0.0.1:3001/api/kiosk/employees"
appUrl = "http://localhost:3001"

serverOnly = False
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "-serveronly" Then serverOnly = True
End If

Function IsServerReady()
  IsServerReady = False
  On Error Resume Next
  Dim http
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetProxy 1
  http.SetTimeouts 150, 150, 150, 150
  http.Open "GET", healthUrl, False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then
      IsServerReady = True
    End If
  End If
  Err.Clear
  On Error GoTo 0
End Function

' Resolve node.exe path reliably
Function FindNodeExe()
  Dim p1, p2
  p1 = shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
  p2 = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe")
  If fso.FileExists(p1) Then
    FindNodeExe = """" & p1 & """"
  ElseIf fso.FileExists(p2) Then
    FindNodeExe = """" & p2 & """"
  Else
    FindNodeExe = "node.exe"
  End If
End Function

' Start pre-compiled Node server (~100ms cold boot) if not already listening
If Not IsServerReady() Then
  Dim nodeCmd
  nodeCmd = FindNodeExe()
  shell.CurrentDirectory = appDir
  If fso.FileExists(serverJs) Then
    shell.Run nodeCmd & " """ & serverJs & """", 0, False
  Else
    shell.Run nodeCmd & " """ & appDir & "\node_modules\tsx\dist\cli.mjs"" """ & appDir & "\server\index.ts""", 0, False
  End If

  Dim i
  For i = 1 To 50
    WScript.Sleep 60
    If IsServerReady() Then Exit For
  Next
End If

If serverOnly Then WScript.Quit 0

' Open frameless app window immediately (Edge or Chrome --app mode)
Dim candidates(4), idx, browserExe
candidates(0) = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe")
candidates(1) = shell.ExpandEnvironmentStrings("%ProgramFiles%\Microsoft\Edge\Application\msedge.exe")
candidates(2) = shell.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe")
candidates(3) = shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe")
candidates(4) = shell.ExpandEnvironmentStrings("%LocalAppData%\Google\Chrome\Application\chrome.exe")

browserExe = ""
For idx = 0 To 4
  If fso.FileExists(candidates(idx)) Then
    browserExe = candidates(idx)
    Exit For
  End If
Next

If browserExe <> "" Then
  shell.Run """" & browserExe & """ --app=" & appUrl, 1, False
Else
  shell.Run appUrl, 1, False
End If
