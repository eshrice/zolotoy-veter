Option Explicit
' "Zolotoy veter" launcher: start the local web server if needed, then open the game in an Edge app window.
Dim sh, fso, dir, py, edge, i, ok, url
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
url = "http://127.0.0.1:8095/index.html"
' Unique query on every launch so Edge never shows a cached old version of the game.
Dim openUrl
openUrl = url & "?t=" & CStr(Year(Now)) & CStr(Month(Now)) & CStr(Day(Now)) & CStr(Hour(Now)) & CStr(Minute(Now)) & CStr(Second(Now))

Function SiteUp()
  Dim h
  SiteUp = False
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setTimeouts 700, 700, 700, 700
  h.open "GET", url, False
  h.send
  If Err.Number = 0 Then
    If h.status = 200 And InStr(h.responseText, "startBtn") > 0 Then SiteUp = True
  End If
  Err.Clear
  On Error GoTo 0
End Function

ok = SiteUp()
If Not ok Then
  py = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python312\python.exe"
  If Not fso.FileExists(py) Then py = "python"
  sh.CurrentDirectory = dir
  sh.Run """" & py & """ -m http.server 8095 --bind 127.0.0.1", 0, False
  For i = 1 To 30
    WScript.Sleep 200
    If SiteUp() Then
      ok = True
      Exit For
    End If
  Next
End If

If Not ok Then
  MsgBox "Could not start the local game server (is Python installed?).", 16, "Zolotoy veter"
  WScript.Quit 1
End If

edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edge) Then edge = "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
If fso.FileExists(edge) Then
  sh.Run """" & edge & """ --app=" & openUrl & " --window-size=1280,800", 1, False
Else
  sh.Run openUrl, 1, False
End If
