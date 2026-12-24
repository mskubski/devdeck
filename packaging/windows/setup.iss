; DevDeck Agent – Setup.exe (Inno Setup 6.3+). Aufruf: ISCC /DVersion=0.23.0 /DStage=<Ordner aus build.mjs> /O<Ziel> setup.iss
; Installation nur für den angemeldeten Benutzer, ohne Administratorrechte.
; Unbeaufsichtigt: DevDeck-Agent-Setup.exe /VERYSILENT /CODE="http://server:8080#token" [/NAME=…] [/WORKSPACE=…]
#ifndef Version
  #error Version fehlt
#endif

[Setup]
AppId={{6E0B7C0E-6B0E-4C39-9A53-6D1D7F3B5D21}
AppName=DevDeck Agent
AppVersion={#Version}
AppPublisher=DevDeck
AppPublisherURL=https://github.com/mskubski/devdeck
DefaultDirName={localappdata}\Programs\DevDeckAgent
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputBaseFilename=DevDeck-Agent-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
UninstallDisplayName=DevDeck Agent

[Languages]
Name: "de"; MessagesFile: "compiler:Languages\German.isl"

[InstallDelete]
Type: filesandordirs; Name: "{app}\packages"
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\.update"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[UninstallRun]
Filename: "{app}\node.exe"; Parameters: """{app}\packages\agent\dist\index.js"" stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopAgent"
Filename: "{app}\node.exe"; Parameters: """{app}\packages\agent\dist\index.js"" autostart off"; Flags: runhidden waituntilterminated; RunOnceId: "AutostartOff"

; Agent-Updates tauschen die Dateien selbst aus, deshalb den ganzen Programmordner entfernen (Konfiguration und Projekte liegen woanders)
[UninstallDelete]
Type: filesandordirs; Name: "{app}\packages"
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\.update"
Type: files; Name: "{app}\node.exe"
Type: files; Name: "{app}\install.json"
Type: files; Name: "{app}\LICENSE*.txt"
Type: dirifempty; Name: "{app}"

[Code]
var
  AnswerPage: TInputQueryWizardPage;
  AutostartBox: TNewCheckBox;

function AgentScript: String;
begin
  Result := ExpandConstant('{app}\packages\agent\dist\index.js');
end;

function IsEnrolled: Boolean;
var
  Text: AnsiString;
begin
  Result := LoadStringFromFile(ExpandConstant('{%USERPROFILE}\.devdeck\agent.json'), Text) and (Pos('"machineToken": "', String(Text)) > 0);
end;

procedure InitializeWizard;
var
  Hint: String;
begin
  Hint := 'In DevDeck unter „Maschinen“ → „Maschine hinzufügen“ den Einrichtungscode kopieren und hier einfügen.';
  if IsEnrolled then
    Hint := Hint + ' Dieser Rechner ist schon angemeldet: Code leer lassen, um nur das Programm zu aktualisieren.';
  AnswerPage := CreateInputQueryPage(wpWelcome, 'Mit DevDeck verbinden', 'Womit soll sich dieser Rechner anmelden?', Hint);
  AnswerPage.Add('Einrichtungscode:', False);
  AnswerPage.Add('Name dieses Rechners in DevDeck:', False);
  AnswerPage.Add('Ordner für Projekte (Workspace-Root):', False);
  AnswerPage.Values[0] := ExpandConstant('{param:CODE|}');
  AnswerPage.Values[1] := ExpandConstant('{param:NAME|{computername}}');
  AnswerPage.Values[2] := ExpandConstant('{param:WORKSPACE|{%USERPROFILE}\Development}');
  AutostartBox := TNewCheckBox.Create(AnswerPage);
  AutostartBox.Parent := AnswerPage.Surface;
  AutostartBox.Top := AnswerPage.Edits[2].Top + AnswerPage.Edits[2].Height + ScaleY(14);
  AutostartBox.Width := AnswerPage.SurfaceWidth;
  AutostartBox.Height := ScaleY(20);
  AutostartBox.Caption := 'Agent beim Anmelden automatisch starten';
  AutostartBox.Checked := True;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Code: String;
begin
  Result := True;
  if (CurPageID <> AnswerPage.ID) or WizardSilent then Exit;
  Code := Trim(AnswerPage.Values[0]);
  if (Code = '') and IsEnrolled then Exit;
  if (Pos('http', Code) <> 1) or (Pos('#', Code) = 0) then
  begin
    MsgBox('Der Einrichtungscode ist unvollständig. Er beginnt mit http und enthält ein #.', mbError, MB_OK);
    Result := False;
  end;
end;

{ Laufenden Agent vor dem Austausch der Dateien beenden; er lehnt ab, solange er arbeitet }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\node.exe')) and FileExists(AgentScript) then
    if Exec(ExpandConstant('{app}\node.exe'), '"' + AgentScript + '" stop', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code <> 0) then
      Result := 'Der laufende DevDeck Agent arbeitet gerade (z. B. ein Backup) oder ließ sich nicht beenden. Bitte später erneut versuchen.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Answers: String;
  Lines: TArrayOfString;
  Output: AnsiString;
  Code: Integer;
  Started: Boolean;
begin
  if CurStep <> ssPostInstall then Exit;
  if (Trim(AnswerPage.Values[0]) = '') and not IsEnrolled then Exit;
  SetArrayLength(Lines, 4);
  Lines[0] := 'code=' + Trim(AnswerPage.Values[0]);
  Lines[1] := 'name=' + Trim(AnswerPage.Values[1]);
  Lines[2] := 'workspace=' + Trim(AnswerPage.Values[2]);
  if AutostartBox.Checked then Lines[3] := 'autostart=1' else Lines[3] := 'autostart=0';
  Answers := ExpandConstant('{tmp}\answers.txt');
  SaveStringsToUTF8File(Answers, Lines, False);
  WizardForm.StatusLabel.Caption := 'Agent wird angemeldet und gestartet …';
  Started := Exec(ExpandConstant('{app}\node.exe'), '"' + AgentScript + '" setup --answers "' + Answers + '"', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code);
  if Started and (Code = 0) then
  begin
    if Exec(ExpandConstant('{sys}\where.exe'), 'git', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code <> 0) then
      SuppressibleMsgBox('Der Agent läuft. Für Projekte braucht er noch Git, das auf diesem Rechner fehlt.' + #13#10 + 'Installieren zum Beispiel mit: winget install Git.Git', mbInformation, MB_OK, IDOK);
    Exit;
  end;
  LoadStringFromFile(Answers + '.result', Output);
  Log('Einrichtung: Code ' + IntToStr(Code) + ', ' + UTF8Decode(Output));
  SuppressibleMsgBox('Das Programm ist installiert, aber die Einrichtung ist fehlgeschlagen:' + #13#10 + #13#10 + UTF8Decode(Output) + #13#10 + #13#10 + 'Danach einfach dieses Setup noch einmal starten.', mbError, MB_OK, IDOK);
end;
