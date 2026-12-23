Option Explicit

Dim fso, shell, projectDir, desktopDir, electronExe, electronCmd, indexJs
Dim procEnv, nodeBin, tempFile, tf, line, extraArgs, i

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
desktopDir = projectDir & "\fun_desktop"
electronExe = desktopDir & "\node_modules\electron\dist\electron.exe"
electronCmd = desktopDir & "\node_modules\.bin\electron.cmd"
indexJs = projectDir & "\fun\console\index.js"

If Not fso.FileExists(electronExe) And Not fso.FileExists(electronCmd) Then
  MsgBox "O aplicativo desktop Central Fun (Electron) ainda nao esta instalado." & vbCrLf & vbCrLf & _
         "Abra o terminal na pasta do projeto e execute:" & vbCrLf & _
         "  npm run fun:desktop:install", _
         vbExclamation, "TooManyBots Fun - Central Desktop"
  WScript.Quit 1
End If

nodeBin = ""
tempFile = shell.ExpandEnvironmentStrings("%TEMP%") & "\tmb_fun_node_" & CStr(Timer * 1000) & ".txt"
On Error Resume Next
shell.Run "cmd.exe /d /c where node > """ & tempFile & """ 2>nul", 0, True
If Err.Number = 0 And fso.FileExists(tempFile) Then
  Set tf = fso.OpenTextFile(tempFile, 1)
  If Not tf.AtEndOfStream Then
    line = Trim(tf.ReadLine)
    If line <> "" And fso.FileExists(line) Then
      nodeBin = line
    End If
  End If
  tf.Close
End If
If fso.FileExists(tempFile) Then
  fso.DeleteFile tempFile, True
End If
Err.Clear
On Error GoTo 0

If nodeBin = "" Then
  Dim cand1, cand2
  cand1 = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
  cand2 = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\nodejs\node.exe"
  If fso.FileExists(cand1) Then
    nodeBin = cand1
  ElseIf fso.FileExists(cand2) Then
    nodeBin = cand2
  End If
End If

If nodeBin = "" Then
  MsgBox "Node.js nao foi encontrado no sistema." & vbCrLf & _
         "Instale o Node.js 18+ em https://nodejs.org/ e tente novamente.", _
         vbCritical, "TooManyBots Fun - Central Desktop"
  WScript.Quit 1
End If

Set procEnv = shell.Environment("Process")
procEnv("FUN_NODE_BIN") = nodeBin
procEnv("FUN_PROJECT_ROOT") = projectDir
shell.CurrentDirectory = projectDir

extraArgs = ""
For i = 0 To WScript.Arguments.Count - 1
  extraArgs = extraArgs & " """ & WScript.Arguments(i) & """"
Next

If fso.FileExists(electronExe) Then
  shell.Run """" & electronExe & """ """ & desktopDir & """" & extraArgs, 0, False
Else
  shell.Run """" & nodeBin & """ """ & indexJs & """" & extraArgs, 0, False
End If
