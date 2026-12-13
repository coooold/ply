#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][ValidatePattern('^app\.ply2\.smoke[a-z0-9]+$')][string]$TestAppId,
    [string]$ResumeFixture,
    [switch]$ProjectsOnly,
    [switch]$AutoDelivery,
    [switch]$MergeBranch,
    [ValidateRange(30, 3600)][int]$DeliveryTimeoutSeconds = 900
)

# Run only an executable built with its own app.ply2.smoke… identifier.
# The production executable and database must never be used here.
$ErrorActionPreference = 'Stop'
if ($ProjectsOnly -and $ResumeFixture) { throw 'Project checks require a fresh fixture' }
if ($AutoDelivery -and ($ProjectsOnly -or $ResumeFixture)) { throw 'Automatic delivery requires a fresh fixture' }
if ($MergeBranch -and !$AutoDelivery) { throw '-MergeBranch requires -AutoDelivery' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Ply2NativeDialog {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int command);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attribute, out int value, int size);
    public static string Frame(IntPtr h) {
        int dark, color;
        int d = DwmGetWindowAttribute(h, 20, out dark, 4);
        int c = DwmGetWindowAttribute(h, 35, out color, 4);
        if (d != 0) throw new Exception("Windows frame mode not available");
        return "dark=" + dark + ", caption=" + (c==0 ? color.ToString() : "system");
    }
    private delegate bool EnumChild(IntPtr hwnd, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumChild callback, IntPtr state);
    [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr control);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "SendMessageW")] public static extern IntPtr SendText(IntPtr hwnd, int message, IntPtr wparam, string value);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
    public static IntPtr[] Children(IntPtr parent) {
        var result = new List<IntPtr>();
        EnumChildWindows(parent, (hwnd, state) => { result.Add(hwnd); return true; }, IntPtr.Zero);
        return result.ToArray();
    }
    public static string ClassName(IntPtr hwnd) {
        var name = new StringBuilder(256);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }
}
'@
$exePath = (Resolve-Path -LiteralPath $Exe).Path
$binary = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exePath))
$buildIds = @([regex]::Matches($binary, 'app\.ply2\.smoke[a-z0-9]+') | ForEach-Object Value)
if ($binary.Contains('app.ply2.desktop') -or !($buildIds | Where-Object { $_ -eq $TestAppId -or $_ -eq ($TestAppId + 'maindefault') -or $_ -eq ($TestAppId + 'main') })) {
    throw "Executable is not a verified isolated build for $TestAppId"
}
$dataRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) $TestAppId
$database = Join-Path $dataRoot 'ply2.sqlite3'
foreach ($candidate in @($dataRoot, $database)) {
    if ((Get-Item -LiteralPath $candidate -ErrorAction SilentlyContinue).LinkType) {
        throw "The isolated application data path cannot be a filesystem link: $candidate"
    }
}
$temporaryDirectory = Get-Item -LiteralPath ([IO.Path]::GetTempPath())
if ($ResumeFixture) {
    $fixture = Get-Item -LiteralPath $ResumeFixture
    if ($fixture.Parent.FullName -ine [IO.Path]::TrimEndingDirectorySeparator($temporaryDirectory.FullName) -or $fixture.LinkType -or $fixture.Name -notmatch '^Ply2-test-([a-f0-9]{12})$') {
        throw 'Only a prior temporary Ply2 test fixture can be resumed'
    }
    $tag = $Matches[1]
    $repo = Get-Item -LiteralPath (Join-Path $fixture.FullName "project-$tag")
    if ($repo.LinkType) { throw 'Test repository cannot be a filesystem link' }
} else {
    $tag = [guid]::NewGuid().ToString('N').Substring(0, 12)
    $fixture = New-Item -ItemType Directory -Path (Join-Path $temporaryDirectory.FullName "Ply2-test-$tag")
    $repo = New-Item -ItemType Directory -Path (Join-Path $fixture.FullName "project-$tag")
}
$profile = New-Item -ItemType Directory -Path (Join-Path $fixture.FullName ('webview-' + [guid]::NewGuid().ToString('N')))
$featureFile = Join-Path $repo.FullName 'value.mjs'
$before = 'export const value = 1;' + "`n"
$after = 'export const value = 2;' + "`n"
$requirement = "Windows real workflow $tag"
$task = "Update value $tag"

function Invoke-Git([string[]]$Arguments) {
    $output = & git -C $repo.FullName @Arguments
    if ($LASTEXITCODE -ne 0) { throw "git $Arguments failed with exit code $LASTEXITCODE" }
    return $output
}

if (!$ResumeFixture) {
    [IO.File]::WriteAllText($featureFile, $before)
    [IO.File]::WriteAllText((Join-Path $repo.FullName '.gitignore'), "verified-marker`n")
    [IO.File]::WriteAllText((Join-Path $repo.FullName 'value.test.mjs'), @'
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { value } from './value.mjs';
test('Ply2 real Node runner loads the updated value', () => {
  assert.equal(value, 2);
  writeFileSync(new URL('./verified-marker', import.meta.url), 'node:test passed');
});
'@)
    Invoke-Git @('init','-q','-b','main') | Out-Null
    Invoke-Git @('config','core.autocrlf','false')
    Invoke-Git @('config','core.hooksPath',(Join-Path $fixture.FullName 'empty-hooks'))
    if ($AutoDelivery) {
        [IO.File]::WriteAllText((Join-Path $repo.FullName 'package.json'), '{"private":true,"scripts":{"test":"node --test --test-reporter=tap"}}' + "`n")
        Invoke-Git @('config','user.name','Ply2 test')
        Invoke-Git @('config','user.email','smoke@example.invalid')
        Invoke-Git @('config','commit.gpgsign','false')
    }
    Invoke-Git @('add','.')
    Invoke-Git @('-c','user.name=Ply2 test','-c','user.email=smoke@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture baseline')
} elseif ([IO.File]::ReadAllText($featureFile) -cne $after) {
    throw 'Resuming requires the exact expected source after write-back'
}
$head = Invoke-Git @('rev-parse','HEAD')

$descendants = [System.Windows.Automation.TreeScope]::Descendants
$children = [System.Windows.Automation.TreeScope]::Children
$condition = [System.Windows.Automation.Condition]::TrueCondition
$buttonType = [System.Windows.Automation.ControlType]::Button
$editType = [System.Windows.Automation.ControlType]::Edit
$invokePattern = [System.Windows.Automation.InvokePattern]::Pattern
$togglePattern = [System.Windows.Automation.TogglePattern]::Pattern
$selectionPattern = [System.Windows.Automation.SelectionItemPattern]::Pattern
$valuePattern = [System.Windows.Automation.ValuePattern]::Pattern

# Keep the diagnostic label separate from control labels referenced by the callback.
function Wait-For([string]$WaitLabel, [scriptblock]$Read, [int]$Seconds = 12) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($app.HasExited) { throw "Application exited during $WaitLabel ($($app.ExitCode))" }
        try { $result = & $Read } catch [System.Windows.Automation.ElementNotAvailableException] { $result = $null }
        if ($result) { return $result }
        Start-Sleep -Milliseconds 200
    } while ($clock.Elapsed.TotalSeconds -lt $Seconds)
    throw "Timed out waiting for $WaitLabel"
}

function Get-AppWindow {
    # After a native picker closes, MainWindowHandle can point to Tao's
    # thread event target. Bind UIA and screenshots to the same Tauri window.
    [System.Windows.Automation.AutomationElement]::RootElement.FindAll($children, $condition) |
        Where-Object { $_.Current.ProcessId -eq $app.Id -and $_.Current.ClassName -eq 'Tauri Window' } |
        Select-Object -First 1
}

function Get-AppHandle {
    [IntPtr](Get-AppWindow).Current.NativeWindowHandle
}

function Get-WebItems {
    $window = Get-AppWindow
    if ($window) {
        $window.FindAll($descendants, $condition)
    }
}

function Find-WebItem([string]$Name, [System.Windows.Automation.ControlType]$Type) {
    Get-WebItems | Where-Object { $_.Current.Name -ceq $Name -and (!$Type -or $_.Current.ControlType -eq $Type) -and $_.Current.IsEnabled } | Select-Object -First 1
}

function Invoke-Element($Element) {
    $pattern = $null
    if ($Element.TryGetCurrentPattern($invokePattern, [ref]$pattern)) { $pattern.Invoke(); return }
    if ($Element.TryGetCurrentPattern($togglePattern, [ref]$pattern)) { $pattern.Toggle(); return }
    if ($Element.TryGetCurrentPattern($selectionPattern, [ref]$pattern)) { $pattern.Select(); return }
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$pattern)){
        if($pattern.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $pattern.Collapse() } else { $pattern.Expand() }
        return
    }
    throw "No supported action for $($Element.Current.Name)"
}

function Click-Web([string]$Name, [int]$Seconds = 12) {
    $button = Wait-For $Name { Find-WebItem $Name $buttonType } -Seconds $Seconds
    Invoke-Element $button
}

function Enter-WebText([string]$Name, [string]$Text) {
    $field = Wait-For $Name { Find-WebItem $Name $editType }
    $binding = $field.GetCurrentPattern($valuePattern)
    $binding.SetValue($Text)
    Wait-For "$Name updated" {
        $current = Find-WebItem $Name $editType
        if ($current) { $current.GetCurrentPattern($valuePattern).Current.Value.TrimEnd("`r", "`n") -ceq $Text.TrimEnd("`r", "`n") }
    } -Seconds 3 | Out-Null
}

function Get-EditorTheme {
    Find-WebItem '编辑器主题' ([System.Windows.Automation.ControlType]::ComboBox)
}

function Assert-EditorTheme([string]$Expected) {
    Wait-For "editor theme $Expected" {
        $combo = Get-EditorTheme
        if ($combo) { $combo.GetCurrentPattern($valuePattern).Current.Value -ceq $Expected }
    } | Out-Null
}

function Get-DisplayLanguage([string]$Label) {
    Find-WebItem $Label ([System.Windows.Automation.ControlType]::ComboBox)
}

function Assert-DisplayLanguage([string]$Label, [string]$Expected) {
    $observations = [Collections.Generic.HashSet[string]]::new()
    Wait-For "$Label set to $Expected" {
        $combo = Get-DisplayLanguage $Label
        if (!$combo) { return }
        $binding = $null
        $value = if ($combo.TryGetCurrentPattern($valuePattern, [ref]$binding)) { $binding.Current.Value }
        $patterns = $combo.GetSupportedPatterns().ProgrammaticName -join ', '
        $observation = "$Label value=[$value], patterns=[$patterns]"
        if ($observations.Add($observation)) { Write-Host $observation }
        $value -ceq $Expected
    } | Out-Null
}

function Select-ComboBoundary([string]$Label, [ValidateSet('HOME','END')][string]$Key, [string]$Expected) {
    # Chromium can change a closed HTML select with Home/End. SendKeys acts
    # on the foreground window and can return before WebView commits the value.
    # Keep the idempotent navigation and UIA readback in the same bounded step.
    $shell = New-Object -ComObject WScript.Shell
    $observations = [Collections.Generic.HashSet[string]]::new()
    $dispatch = @{ Count = 0 }
    Wait-For "$Label selected $Expected using $Key" {
        $combo = Find-WebItem $Label ([System.Windows.Automation.ControlType]::ComboBox)
        if (!$combo) { return }
        $value = $combo.GetCurrentPattern($valuePattern).Current.Value
        if ($value -ceq $Expected) {
            Write-Host "$Label selected [$value] after $($dispatch.Count) key dispatch(es)"
            return $true
        }
        $window = Get-AppWindow
        if (!$window) { return }
        $handle = [IntPtr]$window.Current.NativeWindowHandle
        $foreground = [Ply2NativeDialog]::GetForegroundWindow()
        $focused = $combo.Current.HasKeyboardFocus
        $expanded = $combo.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState
        $offscreen = $window.Current.IsOffscreen
        $observation = "$Label value=[$value], offscreen=[$offscreen], foreground=[$($foreground -eq $handle)], focused=[$focused], state=[$expanded]"
        if ($observations.Add($observation)) { Write-Host $observation }
        if ($offscreen) { $null = [Ply2NativeDialog]::ShowWindowAsync($handle,4); return }
        if ($foreground -ne $handle) { $null = $shell.AppActivate($app.Id); return }
        if (!$focused) { $combo.SetFocus(); return }
        if ($expanded -ne [System.Windows.Automation.ExpandCollapseState]::Collapsed) { return }
        if ([Ply2NativeDialog]::GetForegroundWindow() -ne $handle -or !$combo.Current.HasKeyboardFocus) { return }
        $dispatch.Count++
        Write-Host "$Label dispatch $($dispatch.Count): $Key with selected value [$value]"
        $shell.SendKeys("{$Key}", $true)
    } | Out-Null
}

function Select-DisplayLanguage([string]$Label, [ValidateSet('简体中文','English')][string]$Name) {
    # The language registry lists Simplified Chinese first and English last.
    $key = if ($Name -ceq '简体中文') { 'HOME' } else { 'END' }
    Select-ComboBoundary $Label $key $Name
    Assert-DisplayLanguage $Label $Name
}

function Find-NativeDialog {
    [System.Windows.Automation.AutomationElement]::RootElement.FindAll($children, $condition) |
        Where-Object { $_.Current.ProcessId -eq $app.Id -and $_.Current.ClassName -eq '#32770' -and !$_.Current.IsOffscreen } |
        Select-Object -First 1
}

function Select-ProjectFolder {
    $dialog = Wait-For 'native folder picker' { Find-NativeDialog }
    $handle = [IntPtr]$dialog.Current.NativeWindowHandle
    $controls = [Ply2NativeDialog]::Children($handle)
    $field = $controls | Where-Object { [Ply2NativeDialog]::GetDlgCtrlID($_) -eq 1152 -and [Ply2NativeDialog]::ClassName($_) -eq 'Edit' } | Select-Object -First 1
    $select = $controls | Where-Object { [Ply2NativeDialog]::GetDlgCtrlID($_) -eq 1 -and [Ply2NativeDialog]::ClassName($_) -eq 'Button' } | Select-Object -First 1
    if (!$field -or !$select) { throw 'Folder picker controls not exposed' }
    # Explorer's folder picker exposes these controls as panes to UIA on Windows 11.
    # Send standard control messages to its own file name field and submit button.
    if ([Ply2NativeDialog]::SendText($field, 0x000c, [IntPtr]::Zero, $repo.FullName) -eq [IntPtr]::Zero -or
        ![Ply2NativeDialog]::PostMessage($handle, 0x0111, [IntPtr]1, $select)) {
        throw 'Folder picker did not accept the fixture path'
    }
    $status = Wait-For 'folder path navigation' {
        $current = Find-NativeDialog
        if (!$current) { return 'closed' }
        $address = $current.FindAll($descendants, $condition) | Where-Object {
            $_.Current.AutomationId -eq '1001' -and $_.Current.Name.EndsWith($repo.FullName, [StringComparison]::OrdinalIgnoreCase)
        }
        if ($address) { return 'navigated' }
    }
    if ($status -eq 'navigated' -and ![Ply2NativeDialog]::PostMessage($handle, 0x0111, [IntPtr]1, $select)) {
        throw 'Could not select the fixture folder'
    }
}

function Assert-SavedState {
    $program = @'
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const [database, requirementTitle, taskTitle, head] = process.argv.slice(1);
const db = new DatabaseSync(database, {readOnly: true});
const row = db.prepare('SELECT data FROM workspaces WHERE name=?').get('local');
assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE name=?').get('demo').count, 0);
const task = JSON.parse(row.data).requests.find(r => r.brief === requirementTitle || r.title === requirementTitle).tasks.find(t => t.name === taskTitle || t.title === taskTitle);
assert.equal(task.phase, '已验收');
assert.deepEqual([task.rev,task.review,task.test,task.accepted], [2,2,2,2]);
assert.equal(task.files[0].text, 'export const value = 2;\n');
assert.equal(task.files[0].head, head);
assert.match(task.run.output, /Ply2 real Node runner loads the updated value/);
console.log(`SQLite persisted ${task.phase}, v${task.rev}, Git HEAD ${head}`);
console.log(task.run.output.trim());
db.close();
'@
    & node -e $program $database $requirement $task $head
    if ($LASTEXITCODE -ne 0) { throw 'SQLite smoke assertions failed' }
}

function Assert-AutoDelivery([string]$Mode) {
    $program = @'
const { DatabaseSync } = require('node:sqlite');
const { existsSync, readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const [database, brief, root, baseline, mode, timeout] = process.argv.slice(1);
const deadline = performance.now() + Number(timeout) * 1000;
const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 });
const read = db.prepare('SELECT data FROM workspaces WHERE name=?');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
const nodes = ['product', 'technical', 'plan', 'review', 'archive'];
const complete = task => task.phase === '已验收' && task.rev === task.review && task.rev === task.test && task.rev === task.accepted;
let previous = '';
function check() {
  const request = JSON.parse(read.get('local')?.data ?? '{}').requests?.find(r => r.brief === brief);
  const tasks = request?.tasks.filter(t => t.kind === '开发') ?? [];
  const status = JSON.stringify({ node: request?.flow?.current, completedNodes: Object.keys(request?.flow?.results ?? {}),
    tasks: tasks.map(t => ({ name: t.name, phase: t.phase, rev: t.rev, hold: t.talk.hold,
      running: !!t.talk.active, queued: t.talk.queue?.length, reason: t.reason ?? t.changesError })),
    planError: request?.planError, merge: request?.gitFlow?.completed, mergeError: request?.gitFlow?.mergeError });
  if (status !== previous) {
    console.log(status);
    previous = status;
  }
  if (request?.flow?.current === null && tasks.length && tasks.every(complete) &&
      (mode !== 'branch' || request.gitFlow?.completed === 'merged')) {
    assert.equal(request.gitFlow.mode, mode);
    for (const node of nodes) assert.ok(request.flow.results[node]?.trim(), `Missing result for ${node}`);
    for (const task of tasks) {
      assert.equal(task.run?.rev, task.rev);
      assert.equal(task.run?.passed, true);
      assert.match(task.run?.output, /Ply2 real Node runner loads the updated value/);
      assert.ok(task.qualityLog?.some(entry => entry.rev === task.rev && entry.stage === '审查' && entry.passed && entry.by === 'Codex'));
      assert.ok(task.talk.messages.some(message => message.trace?.agent === 'Codex' && message.trace.outcome === 'done'));
    }
    const source = readFileSync(join(root, 'value.mjs'), 'utf8');
    assert.notEqual(source, git('show', `${baseline}:value.mjs`));
    assert.ok(existsSync(join(root, 'verified-marker')), 'The real Node fixture did not run');
    for (const file of ['package.json', 'value.test.mjs', '.gitignore']) {
      assert.equal(readFileSync(join(root, file), 'utf8'), git('show', `${baseline}:${file}`), `${file} changed`);
    }
    const independentTest = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'value.test.mjs'], { cwd: root, encoding: 'utf8' });
    assert.match(independentTest, /^# pass 1\r?$/m);
    const head = git('rev-parse', 'HEAD').trim();
    const checkout = request.gitFlow.workspaces[0].branch;
    assert.equal(git('branch', '--show-current').trim(), checkout);
    if (mode === 'branch') {
      assert.equal(checkout, 'ply2/' + request.id);
      assert.notEqual(head, baseline);
      assert.equal(git('rev-parse', 'main').trim(), head, 'Default branch did not receive the accepted commit');
      assert.ok(tasks.every(task => task.changeCommits?.some(commit => commit.hash === head)));
      assert.equal(git('show', 'main:value.mjs'), source);
      assert.equal(git('status', '--porcelain'), '');
    } else assert.equal(checkout, 'main');
    console.log(`PASS ${mode} · ${tasks.length} development task(s) · actual Codex, Node, SQLite and Git · ${head}`);
    db.close();
    return;
  }
  if (request?.planError || request?.gitFlow?.mergeError || tasks.some(task => task.talk.hold) || performance.now() > deadline) {
    throw Error(`Automatic delivery did not finish: ${status}`);
  }
  setTimeout(check, 1000);
}
check();
'@
    & node -e $program $database $requirement $repo.FullName $head $Mode $DeliveryTimeoutSeconds
    if ($LASTEXITCODE -ne 0) { throw 'Automatic delivery smoke assertions failed' }
}

function Measure-Editor([string]$Stage) {
    Add-Type -AssemblyName System.Drawing
    $handle = Get-AppHandle
    if ((Get-AppWindow).Current.IsOffscreen) {
        # A minimized WebView does not paint. Restore only the isolated
        # test window without taking focus before sampling its editor.
        $null = [Ply2NativeDialog]::ShowWindowAsync($handle,4)
        Wait-For 'visible editor' { !(Get-AppWindow).Current.IsOffscreen } | Out-Null
    }
    Start-Sleep -Milliseconds 550
    $rect = (Get-AppWindow).Current.BoundingRectangle
    $image = [Drawing.Bitmap]::new([int]$rect.Width, [int]$rect.Height)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try { if (![Ply2NativeDialog]::PrintWindow($handle,$dc,2)) { throw 'PrintWindow failed' } }
    finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    $light = 0
    for ($x=0;$x -lt $image.Width;$x+=10) {
        for ($y=0;$y -lt $image.Height;$y+=10) {
            if ($image.GetPixel($x,$y).GetBrightness() -gt 0.87) { $light++ }
        }
    }
    $image.Dispose()
    Write-Host "$Stage editor light samples = $light"
    return $light
}

function Start-TestApp {
    $previousProfile = $env:WEBVIEW2_USER_DATA_FOLDER
    $env:WEBVIEW2_USER_DATA_FOLDER = $profile.FullName
    try { Start-Process -FilePath $exePath -WindowStyle Hidden -PassThru }
    finally { $env:WEBVIEW2_USER_DATA_FOLDER = $previousProfile }
}

function Stop-TestApp($Process) {
    if (!$Process.HasExited -and (!$Process.CloseMainWindow() -or !$Process.WaitForExit(3000))) {
        $Process.Kill()
        $null = $Process.WaitForExit(3000)
    }
    $Process.Dispose()
}

$app = Start-TestApp
try {
    Write-Host "Launching isolated $TestAppId against $($repo.FullName)"
    if ($ProjectsOnly) {
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Click-Web '取消'
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Click-Web '添加项目'
        Click-Web 'value.mjs'
        Wait-For 'Git file preview' { Find-WebItem '查看差异' $buttonType } | Out-Null
        $dark = Measure-Editor default
        Click-Web '设置'
        Click-Web '编辑器'
        Assert-EditorTheme '深色'
        $frame = [Ply2NativeDialog]::Frame((Get-AppHandle))
        Write-Host "Native title before switch $frame"
        Select-ComboBoundary '编辑器主题' 'END' '浅色'
        Assert-EditorTheme '浅色'
        $previewFrame = [Ply2NativeDialog]::Frame((Get-AppHandle))
        Write-Host "Native title during preview $previewFrame"
        if ($frame -ne $previewFrame) { throw 'Native title changed during preview' }
        Click-Web '保存设置'
        $saved = Wait-For 'light editor after saving' {
            $samples = Measure-Editor saved
            if ($samples -gt ($dark + 100)) { $samples }
        }
        $repo = New-Item -ItemType Directory -Path (Join-Path $fixture.FullName "docs-$tag")
        $note = Join-Path $repo.FullName 'note.md'
        [IO.File]::WriteAllText($note, '# Read-only note')
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Wait-For 'Git root validation' {
            Get-WebItems | Where-Object { $_.Current.Name -like '*Git 项目根目录*' } | Select-Object -First 1
        } | Out-Null
        if (Find-WebItem '添加项目' $buttonType) { throw 'An ordinary folder could be added as a project' }
        Click-Web '取消'

        Click-Web '设置'
        Assert-DisplayLanguage '界面语言' '简体中文'
        Select-DisplayLanguage '界面语言' 'English'
        Click-Web '保存设置'
        Click-Web 'Settings'
        Assert-DisplayLanguage 'Display Language' 'English'
        Write-Host 'PASS saving English updated the workspace and settings'

        Select-DisplayLanguage 'Display Language' '简体中文'
        Click-Web 'Cancel'
        Wait-For 'settings closed after canceling the language change' { !(Get-DisplayLanguage 'Display Language') } | Out-Null
        Click-Web 'Settings'
        Assert-DisplayLanguage 'Display Language' 'English'
        Click-Web 'Cancel'
        Wait-For 'settings closed before restarting' { !(Get-DisplayLanguage 'Display Language') } | Out-Null
        Write-Host 'PASS canceling the language change preserved English'

        Stop-TestApp $app
        $app = Start-TestApp
        Click-Web 'Settings'
        Assert-DisplayLanguage 'Display Language' 'English'
        Write-Host 'PASS English restored after native process restart'

        Select-DisplayLanguage 'Display Language' '简体中文'
        Click-Web 'Save Settings'
        Wait-For 'Chinese workspace after saving' { Find-WebItem '设置' $buttonType } | Out-Null
        Click-Web 'value.mjs'
        Wait-For 'restored Git file preview' { Find-WebItem '查看差异' $buttonType } | Out-Null
        $restored = Wait-For 'light editor after restart' {
            $samples = Measure-Editor restored
            if ($samples -gt ($dark + 100)) { $samples }
        }
        Click-Web '设置'
        Assert-DisplayLanguage '界面语言' '简体中文'
        Write-Host 'PASS saving Simplified Chinese updated the workspace and settings'
        Click-Web '编辑器'
        Assert-EditorTheme '浅色'
        Click-Web '取消'
        Wait-For 'editor settings closed' { !(Get-EditorTheme) } | Out-Null
        $afterFrame = [Ply2NativeDialog]::Frame((Get-AppHandle))
        Write-Host "Native title after restart $afterFrame"
        if ($frame -ne $afterFrame) { throw 'Native title changed' }
        if ($saved -le ($dark+100) -or $restored -le ($dark+100)) { throw 'Native light editor pixels missing' }
        Write-Host 'PASS native editor palette before and after restart'
        Write-Host 'PASS editor theme restored after native process restart'
        if (Find-WebItem 'note.md' $buttonType) { throw 'The rejected folder was restored as a project' }
        if (Find-NativeDialog) { throw 'Restoring saved projects opened the folder picker' }
        if ([IO.File]::ReadAllText($featureFile) -cne $before -or [IO.File]::ReadAllText($note) -cne '# Read-only note') {
            throw 'Preview changed a project file'
        }
        # Move the isolated database through the same settings picker that users see.
        $repo = New-Item -ItemType Directory -Path (Join-Path $fixture.FullName 'Ply2 工作目录')
        Click-Web '设置'
        Click-Web '选择目录' -Seconds 30
        Select-ProjectFolder
        Click-Web '保存设置'
        Wait-For 'pending storage preference' { Test-Path -LiteralPath (Join-Path $dataRoot 'storage-root.json') } | Out-Null
        Stop-TestApp $app
        $app = Start-TestApp
        Click-Web 'value.mjs' -Seconds 30
        Wait-For 'project after moving storage' { Find-WebItem '查看差异' $buttonType } | Out-Null
        if (!(Test-Path -LiteralPath (Join-Path $repo.FullName 'ply2.sqlite3')) -or
            !(Test-Path -LiteralPath (Join-Path $repo.FullName 'worktrees') -PathType Container)) {
            throw 'Ply2 did not switch to the configured storage directory'
        }
        Write-Host 'PASS native cancellation, Git root authorization, ordinary folder rejection, restart and storage migration'
        Click-Web '新建会话'
        Enter-WebText '输入消息' '原生窗口验证草稿'
        if (Find-WebItem '执行时间线') { throw 'Details should start closed' }
        Click-Web '会话详情'
        foreach ($title in @('当前上下文','会话资源用量','执行时间线')) {
            Wait-For $title { Find-WebItem $title } | Out-Null
        }
        Click-Web '会话详情'
        Wait-For 'closed details' { !(Find-WebItem '执行时间线') } | Out-Null
        $field=Find-WebItem '输入消息' $editType
        if($field.GetCurrentPattern($valuePattern).Current.Value.Trim() -ne '原生窗口验证草稿'){throw 'Draft lost on dismiss'}
        Write-Host 'PASS conversation details toggle and draft preservation'
        return
    }
    if ($AutoDelivery) {
        $requirement = "自动交付验收 $tag。请将 value.mjs 导出的 value 从 1 改为 2，保留现有导出。只需要一个开发任务。验收条件是现有 npm test 通过。保留现有测试文件、运行命令和忽略规则。"
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Click-Web '添加项目'
        if (!(Find-WebItem '新建需求' $buttonType) -and (Find-WebItem '需求与任务' $buttonType)) { Click-Web '需求与任务' }
        Click-Web '新建需求'
        Enter-WebText '需求内容或链接' $requirement
        if (!(Find-WebItem '自动交付' $buttonType) -and (Find-WebItem $repo.Name $buttonType)) { Click-Web $repo.Name }
        if ($MergeBranch) {
            Invoke-Element (Wait-For '独立分支' { Find-WebItem '独立分支' ([System.Windows.Automation.ControlType]::RadioButton) })
            Invoke-Element (Wait-For '自动合并' { Find-WebItem '全部开发任务验收后自动合并到默认分支' ([System.Windows.Automation.ControlType]::CheckBox) })
        }
        Click-Web '自动交付'
        $mode = if ($MergeBranch) { 'branch' } else { 'default' }
        Write-Host "Submitted automatic delivery ($mode) with one click"
        Wait-For 'isolated workspace database' { Test-Path -LiteralPath $database } | Out-Null
        Assert-AutoDelivery $mode
        return
    }
    if (!$ResumeFixture) {
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Click-Web '添加项目'
        Write-Host 'Authorized fixture in native folder picker'
        Wait-For 'selected repository' {
            (Find-WebItem '创建需求' $buttonType) -or (Find-WebItem "刷新 $($repo.Name)" $buttonType)
        } | Out-Null
        if (!(Find-WebItem '创建需求' $buttonType)) {
            if (!(Find-WebItem '新建需求' $buttonType) -and (Find-WebItem '需求与任务' $buttonType)) { Click-Web '需求与任务' }
            Click-Web '新建需求'
        }
        Enter-WebText '需求内容或链接' $requirement
        Click-Web '创建需求'
        Click-Web '新建任务'
        Enter-WebText '任务名称' $task
        Click-Web '创建任务'
        if (!(Find-WebItem 'value.mjs' $buttonType) -and (Find-WebItem '项目文件' $buttonType)) { Click-Web '项目文件' }
        Click-Web 'value.mjs'
        Wait-For 'read-only source preview' { Find-WebItem '只读预览' $null } | Out-Null
        Write-Host 'Created the task and opened the actual source file in preview'

        Click-Web '接管编辑'
        Click-Web 'Codex 建议'
        Enter-WebText '希望如何修改？' '只把这一行的数字从 1 改为 2。输出完整内容 export const value = 2; 并保留原本的换行。'
        Click-Web '发送并生成'
        Click-Web '采纳到草稿' -Seconds 90
        Click-Web '交还并送审'
        Click-Web '确认写回并送审'
        Wait-For 'Git write-back' { [IO.File]::ReadAllText($featureFile) -ceq $after } | Out-Null
        Write-Host "Codex suggestion adopted and verified on disk: $($after.TrimEnd())"
        Click-Web '审查通过'
    } else {
        Wait-For 'restored linked task' { Find-WebItem '同步磁盘' $buttonType } | Out-Null
        Write-Host "Restored $task and its saved repository after restart"
    }
    if (!(Find-WebItem '修订' $buttonType)) {
        Click-Web '验证版本'
        Click-Web '运行项目测试'
        Write-Host 'Running fixture command in the desktop app: node --test --test-reporter=tap'
        Wait-For 'real Node test marker' { Test-Path -LiteralPath (Join-Path $repo.FullName 'verified-marker') } -Seconds 30 | Out-Null
        Click-Web '确认验收'
    }
    Wait-For 'accepted task action' { Find-WebItem '修订' $buttonType } | Out-Null
    Start-Sleep -Milliseconds 350
    Assert-SavedState
    if ((Invoke-Git @('rev-parse','HEAD')) -ne $head) { throw 'Ply2 unexpectedly committed the working tree' }
    Stop-TestApp $app
    $app = Start-TestApp
    Wait-For 'restored accepted task with its original repository' {
        (Get-WebItems | Where-Object {
            $_.Current.ControlType -eq $buttonType -and $_.Current.Name -match ('^T\d+ ' + [regex]::Escape($task) + ' 已验收 已完成$')
        } | Select-Object -First 1) -and (Find-WebItem '同步磁盘' $buttonType)
    } | Out-Null
    if (Find-NativeDialog) { throw 'Restoring the accepted task opened the folder picker' }
    Write-Host 'Restart restored the accepted task and its saved repository'
    Write-Host 'PASS native authorization, linked source, write-back, review, real Node test, acceptance, SQLite persistence and unchanged Git HEAD'
}
catch {
    Write-Warning "Fixture and profile retained at $($fixture.FullName)"
    Get-WebItems | Where-Object { $_.Current.Name -and $_.Current.FrameworkId -eq 'Chrome' } | ForEach-Object {
        "{0} {1} {2}" -f $_.Current.ControlType.ProgrammaticName, $_.Current.AutomationId, $_.Current.Name
    } | Select-Object -Last 100 | Write-Host
    $openDialog = Find-NativeDialog
    if ($openDialog) {
        $openDialog.FindAll($descendants, $condition) | Where-Object { $_.Current.AutomationId -in @('1','2','1001','1090','1148') } | ForEach-Object {
            "Native {0} {1} {2}" -f $_.Current.ControlType.ProgrammaticName, $_.Current.AutomationId, $_.Current.Name
        } | Select-Object -First 75 | Write-Host
    }
    throw
}
finally {
    Stop-TestApp $app
}
