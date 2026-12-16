#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][ValidatePattern('^app\.ply\.smoke[a-z0-9]+$')][string]$TestAppId,
    [string]$ResumeFixture,
    [switch]$ProjectsOnly,
    [switch]$AutoDelivery,
    [switch]$MergeBranch,
    [ValidateRange(30, 3600)][int]$DeliveryTimeoutSeconds = 900
)

# Run only an executable built with its own app.ply.smoke… identifier.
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
public static class PlyNativeDialog {
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int command);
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
$buildIds = @([regex]::Matches($binary, 'app\.ply\.smoke[a-z0-9]+') | ForEach-Object Value)
if ($binary.Contains('app.ply.desktop') -or !($buildIds | Where-Object { $_ -eq $TestAppId -or $_ -eq ($TestAppId + 'maindefault') -or $_ -eq ($TestAppId + 'main') })) {
    throw "Executable is not a verified isolated build for $TestAppId"
}
$dataRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) $TestAppId
$database = Join-Path $dataRoot 'ply.sqlite3'
foreach ($candidate in @($dataRoot, $database)) {
    if ((Get-Item -LiteralPath $candidate -ErrorAction SilentlyContinue).LinkType) {
        throw "The isolated application data path cannot be a filesystem link: $candidate"
    }
}
$temporaryDirectory = Get-Item -LiteralPath ([IO.Path]::GetTempPath())
if ($ResumeFixture) {
    $fixture = Get-Item -LiteralPath $ResumeFixture
    if ($fixture.Parent.FullName -ine [IO.Path]::TrimEndingDirectorySeparator($temporaryDirectory.FullName) -or $fixture.LinkType -or $fixture.Name -notmatch '^Ply-test-([a-f0-9]{12})$') {
        throw 'Only a prior temporary Ply test fixture can be resumed'
    }
    $tag = $Matches[1]
    $repo = Get-Item -LiteralPath (Join-Path $fixture.FullName "project-$tag")
    if ($repo.LinkType) { throw 'Test repository cannot be a filesystem link' }
} else {
    $tag = [guid]::NewGuid().ToString('N').Substring(0, 12)
    $fixture = New-Item -ItemType Directory -Path (Join-Path $temporaryDirectory.FullName "Ply-test-$tag")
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
test('Ply real Node runner loads the updated value', () => {
  assert.equal(value, 2);
  writeFileSync(new URL('./verified-marker', import.meta.url), 'node:test passed');
});
'@)
    Invoke-Git @('init','-q','-b','main') | Out-Null
    Invoke-Git @('config','core.autocrlf','false')
    Invoke-Git @('config','core.hooksPath',(Join-Path $fixture.FullName 'empty-hooks'))
    if (!$ProjectsOnly) {
        [IO.File]::WriteAllText((Join-Path $repo.FullName 'package.json'), '{"private":true,"scripts":{"test":"node --test --test-reporter=tap"}}' + "`n")
    }
    if ($AutoDelivery) {
        Invoke-Git @('config','user.name','Ply test')
        Invoke-Git @('config','user.email','smoke@example.invalid')
        Invoke-Git @('config','commit.gpgsign','false')
    }
    Invoke-Git @('add','.')
    Invoke-Git @('-c','user.name=Ply test','-c','user.email=smoke@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture baseline')
} elseif ([IO.File]::ReadAllText($featureFile) -cne $after) {
    throw 'Resuming requires the exact expected source after write-back'
}
$head = Invoke-Git @('rev-parse','HEAD')

$descendants = [System.Windows.Automation.TreeScope]::Descendants
$children = [System.Windows.Automation.TreeScope]::Children
$condition = [System.Windows.Automation.Condition]::TrueCondition
$buttonType = [System.Windows.Automation.ControlType]::Button
$editType = [System.Windows.Automation.ControlType]::Edit
$comboType = [System.Windows.Automation.ControlType]::ComboBox
$checkBoxType = [System.Windows.Automation.ControlType]::CheckBox
$invokePattern = [System.Windows.Automation.InvokePattern]::Pattern
$togglePattern = [System.Windows.Automation.TogglePattern]::Pattern
$selectionPattern = [System.Windows.Automation.SelectionItemPattern]::Pattern
$valuePattern = [System.Windows.Automation.ValuePattern]::Pattern
$expandPattern = [System.Windows.Automation.ExpandCollapsePattern]::Pattern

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
    if ($Element.TryGetCurrentPattern($expandPattern,[ref]$pattern)){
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

function Select-WebOption([string]$Label, [string]$Expected, [string]$ConversationTitle) {
    $readCombo = {
        if ($ConversationTitle) {
            $control = Get-ConversationControl $ConversationTitle $Label $comboType
            if ($control -and $control.Current.IsEnabled) { $control }
        } else { Find-WebItem $Label $comboType }
    }
    $combo = Wait-For "$Label combo box" $readCombo
    if ($combo.GetCurrentPattern($valuePattern).Current.Value -ceq $Expected) { return }

    $expand = $combo.GetCurrentPattern($expandPattern)
    if ($expand.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
        $expand.Expand()
    }
    # Select the named option within this WebView control via UIA. Global
    # keystrokes can miss the renderer even when UIA reports keyboard focus.
    $selection = Wait-For "$Label option $Expected" {
        $current = & $readCombo
        if (!$current) { return }
        foreach ($item in $current.FindAll($descendants, $condition)) {
            if ($item.Current.Name -cne $Expected -or !$item.Current.IsEnabled) { continue }
            $pattern = $null
            if ($item.TryGetCurrentPattern($selectionPattern, [ref]$pattern)) { return $pattern }
        }
    }
    $selection.Select()
    $selected = Wait-For "$Label selected $Expected" {
        $current = & $readCombo
        if ($current -and $current.GetCurrentPattern($valuePattern).Current.Value -ceq $Expected) { $current }
    }
    $expand = $selected.GetCurrentPattern($expandPattern)
    if ($expand.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) {
        $expand.Collapse()
    }
    Write-Host "$Label selected [$Expected] through UI Automation"
}

function Select-DisplayLanguage([string]$Label, [ValidateSet('简体中文','English')][string]$Name) {
    Select-WebOption $Label $Name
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
    $controls = [PlyNativeDialog]::Children($handle)
    $field = $controls | Where-Object { [PlyNativeDialog]::GetDlgCtrlID($_) -eq 1152 -and [PlyNativeDialog]::ClassName($_) -eq 'Edit' } | Select-Object -First 1
    $select = $controls | Where-Object { [PlyNativeDialog]::GetDlgCtrlID($_) -eq 1 -and [PlyNativeDialog]::ClassName($_) -eq 'Button' } | Select-Object -First 1
    if (!$field -or !$select) { throw 'Folder picker controls not exposed' }
    # Explorer's folder picker exposes these controls as panes to UIA on Windows 11.
    # Send standard control messages to its own file name field and submit button.
    if ([PlyNativeDialog]::SendText($field, 0x000c, [IntPtr]::Zero, $repo.FullName) -eq [IntPtr]::Zero -or
        ![PlyNativeDialog]::PostMessage($handle, 0x0111, [IntPtr]1, $select)) {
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
    if ($status -eq 'navigated' -and ![PlyNativeDialog]::PostMessage($handle, 0x0111, [IntPtr]1, $select)) {
        throw 'Could not select the fixture folder'
    }
}

function Get-Conversation([string]$Title) {
    Get-WebItems | Where-Object {
        $_.Current.Name -ceq $Title -and !$_.Current.IsOffscreen -and
        $_.Current.ControlType -ne $buttonType -and
        $_.Current.ControlType -ne [System.Windows.Automation.ControlType]::Text -and
        ($_.FindAll($descendants, $condition) | Where-Object {
            $_.Current.ControlType -eq $editType -and $_.Current.Name -ceq '输入消息'
        })
    } | Select-Object -First 1
}

function Get-VisibleConversationItems([string]$Title) {
    $chat = Get-Conversation $Title
    if ($chat) {
        $chat.FindAll($descendants, $condition) | Where-Object { !$_.Current.IsOffscreen }
    }
}

function Find-UniqueControl($Items, [string]$Title, [string]$Name, [System.Windows.Automation.ControlType]$Type) {
    $matching = @($Items | Where-Object { $_.Current.Name -ceq $Name -and $_.Current.ControlType -eq $Type })
    if ($matching.Count -gt 1) { throw "Expected one $Name control in the $Title conversation; found $($matching.Count)" }
    if ($matching.Count -eq 1) { $matching[0] }
}

function Get-ConversationControl([string]$Title, [string]$Name, [System.Windows.Automation.ControlType]$Type) {
    Find-UniqueControl @(Get-VisibleConversationItems $Title) $Title $Name $Type
}

function Wait-ConversationControls([string]$Title, [ValidateSet('initially closed','open','closed again')][string]$State) {
    $always = @{ '输入消息' = $editType; '发送消息' = $buttonType; '会话配置' = $buttonType }
    $options = @{ 'Agent' = $comboType; '模型' = $comboType; '推理强度' = $comboType; 'Fast' = $checkBoxType }
    Wait-For "$Title conversation controls ($State)" {
        $items = @(Get-VisibleConversationItems $Title)
        $controls = @{}
        foreach ($name in $always.Keys) {
            $control = Find-UniqueControl $items $Title $name $always[$name]
            if (!$control) { return }
            $controls[$name] = $control
        }
        foreach ($name in $options.Keys) {
            $control = Find-UniqueControl $items $Title $name $options[$name]
            if ($State -eq 'open') {
                if (!$control) { return }
                $controls[$name] = $control
            } elseif ($control) { return }
        }
        if ($State -ne 'open') {
            $unexpected = @($items | Where-Object {
                $_.Current.ControlType -in @($buttonType, $comboType, $checkBoxType) -and
                !($_.Current.ControlType -eq $buttonType -and $_.Current.Name -cin @('发送消息','会话配置'))
            })
            if ($unexpected) {
                throw "Unexpected controls in the $Title conversation ($State): $($unexpected.Current.Name -join ', ')"
            }
        }
        return $controls
    }
}

function Wait-ConversationFast([string]$Title, [bool]$Enabled, [System.Windows.Automation.ToggleState]$Expected) {
    Wait-For "$Title Fast enabled=$Enabled state=$Expected" {
        $fast = Get-ConversationControl $Title 'Fast' $checkBoxType
        if ($fast -and $fast.Current.IsEnabled -eq $Enabled -and
            $fast.GetCurrentPattern($togglePattern).Current.ToggleState -eq $Expected) { $fast }
    }
}

function Test-ConversationOptionChanges([string]$Title, $Controls) {
    # Only the fresh ProjectsOnly conversation takes this path; no CLI turn is sent.
    $agent = $Controls['Agent'].GetCurrentPattern($valuePattern).Current.Value
    $model = $Controls['模型'].GetCurrentPattern($valuePattern).Current.Value
    $effort = $Controls['推理强度'].GetCurrentPattern($valuePattern).Current.Value
    $fastState = $Controls['Fast'].GetCurrentPattern($togglePattern).Current.ToggleState
    $fastEnabled = $Controls['Fast'].Current.IsEnabled
    $on = [System.Windows.Automation.ToggleState]::On
    $off = [System.Windows.Automation.ToggleState]::Off
    if ($agent -cne 'Codex') { throw "Expected Codex in the fresh fixture conversation, got $agent" }

    Select-WebOption 'Agent' 'Claude' $Title
    Select-WebOption '模型' 'Claude Opus' $Title
    Select-WebOption '推理强度' 'CLI 默认' $Title
    $fast = Wait-ConversationFast $Title $true $off
    $fast.GetCurrentPattern($togglePattern).Toggle()
    Wait-ConversationFast $Title $true $on | Out-Null
    Select-WebOption '模型' 'Claude Sonnet' $Title
    Wait-ConversationFast $Title $false $off | Out-Null

    Select-WebOption 'Agent' $agent $Title
    Select-WebOption '模型' $model $Title
    Select-WebOption '推理强度' $effort $Title
    if ($fastState -eq $on) {
        $fast = Wait-ConversationFast $Title $true $off
        $fast.GetCurrentPattern($togglePattern).Toggle()
    }
    Wait-ConversationFast $Title $fastEnabled $fastState | Out-Null
}

function Assert-ConversationControls([string]$Title, [switch]$ExerciseOptions) {
    $closed = Wait-ConversationControls $Title 'initially closed'
    $draft = $closed['输入消息'].GetCurrentPattern($valuePattern).Current.Value
    $closed['会话配置'].GetCurrentPattern($invokePattern).Invoke()

    $open = Wait-ConversationControls $Title 'open'
    foreach ($name in @('Agent','模型','推理强度')) {
        if (!$open[$name].Current.IsEnabled) { throw "$name is disabled in the $Title conversation" }
        $null = $open[$name].GetCurrentPattern($valuePattern)
        $null = $open[$name].GetCurrentPattern($expandPattern)
    }
    $null = $open['Fast'].GetCurrentPattern($togglePattern)
    if ($ExerciseOptions) { Test-ConversationOptionChanges $Title $open }

    $trigger = Wait-For "$Title configuration button" { Get-ConversationControl $Title '会话配置' $buttonType }
    $trigger.GetCurrentPattern($invokePattern).Invoke()
    $closed = Wait-ConversationControls $Title 'closed again'
    if ($closed['输入消息'].GetCurrentPattern($valuePattern).Current.Value -cne $draft) {
        throw "Opening and closing configuration changed the draft in the $Title conversation"
    }
}

function Open-FixtureRequirement {
    if (!(Find-WebItem '需求内容或链接' $editType)) {
        if (!(Find-WebItem '新建需求' $buttonType) -and (Find-WebItem '需求与任务' $buttonType)) { Click-Web '需求与任务' }
        Click-Web '新建需求'
    }
    Enter-WebText '需求内容或链接' $requirement
    if (!(Find-WebItem "移除 $($repo.Name)" $buttonType)) { Click-Web $repo.Name }
    Wait-For 'linked fixture project' { Find-WebItem "移除 $($repo.Name)" $buttonType } | Out-Null
    if ($MergeBranch) {
        Invoke-Element (Wait-For '独立分支' { Find-WebItem '独立分支' ([System.Windows.Automation.ControlType]::RadioButton) })
        Invoke-Element (Wait-For '自动合并' { Find-WebItem '全部开发任务验收后自动合并到默认分支' ([System.Windows.Automation.ControlType]::CheckBox) })
    }
    Click-Web '创建需求'
    $briefStart = $requirement.Split("`n")[0]
    Wait-For 'original brief in the product design conversation' {
        $chat = Get-Conversation '产品方案设计'
        if ($chat) {
            $chat.FindAll($descendants, $condition) | Where-Object {
                $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text -and
                $_.Current.Name.StartsWith($briefStart, [StringComparison]::Ordinal)
            } | Select-Object -First 1
        }
    } -Seconds 30 | Out-Null
    Wait-For 'isolated workspace database' { Test-Path -LiteralPath $database } | Out-Null
}

function Wait-Planning([ValidateSet('reply','submitted')][string]$Milestone, [string]$Reply = '') {
    $program = @'
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const [database, brief, root, milestone, taskName, timeout, reply] = process.argv.slice(1);
const deadline = performance.now() + Number(timeout) * 1000;
const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 });
const read = db.prepare('SELECT data FROM workspaces WHERE name=?');
const planning = ['product', 'technical', 'plan'];
let previous = '';
function check() {
  const request = JSON.parse(read.get('local')?.data ?? '{}').requests?.find(r => r.brief === brief);
  const flow = request?.flow;
  const sessions = planning.map(node => flow?.sessions[node]);
  const tasks = request?.tasks.filter(t => t.kind === '开发') ?? [];
  const status = JSON.stringify({ node: flow?.current, paused: request?.paused, autoDeliver: !!request?.autoDeliver,
    sessions: sessions.map((session, index) => ({ node: planning[index], done: !!flow?.results[planning[index]],
      running: !!session?.active, queued: session?.queue?.length, hold: session?.hold, waiting: session?.awaitingReply })),
    tasks: tasks.map(task => task.name) });
  if (status !== previous) {
    console.log(status);
    previous = status;
  }
  const settled = sessions.every(session => !session?.active && !session?.queue?.length);
  const reached = milestone === 'reply'
    ? flow?.current === 'plan' && !!flow.sessions.plan?.awaitingReply
    : flow?.current === 'review' && !!flow.results.plan;
  const replied = reply && sessions[2]?.messages.some(message => message.from === '我' && message.text === reply);
  if (settled && reached) {
    assert.ok(request.primaryRoot, 'The requirement lost its fixture project');
    assert.equal(!!request.autoDeliver, false, 'Development started without a delivery delegation');
    assert.deepEqual(tasks.map(task => task.name), milestone === 'reply' ? [] : [taskName]);
    assert.ok(tasks.every(task => !task.talk.active && !task.talk.queue?.length));
    if (milestone === 'submitted') assert.ok(replied, 'The manual task confirmation is missing from the plan conversation');
    for (const node of planning) {
      const messages = flow.sessions[node]?.messages ?? [];
      assert.ok(messages.some(message => message.from === '我'), 'Missing input for ' + node);
      assert.ok(messages.some(message => message.from === 'Codex'), 'Missing Codex reply for ' + node);
      assert.ok(messages.some(message => message.trace?.agent === 'Codex' && message.trace.outcome === 'done'),
        'Missing completed Codex turn for ' + node);
    }
    assert.equal(flow.sessions.product.messages.find(message => message.from === '我').text, brief);
    for (const node of ['product', 'technical']) {
      assert.ok(flow.results[node]?.trim(), 'Missing result for ' + node);
      const saved = request.tasks.filter(task => task.kind === '设计').flatMap(task => task.files)
        .find(file => file.path.split('/').at(-1) === node + '.md');
      assert.ok(saved?.text.trim(), 'Missing saved ' + node + ' plan');
      assert.equal(readFileSync(join(root, '.ply', 'requirements', request.id, node + '.md'), 'utf8'), saved.text);
    }
    db.close();
    return;
  }
  if (sessions.some(session => session?.hold) || (settled && replied && flow?.current === 'plan' && sessions[2].awaitingReply) ||
      (settled && milestone === 'reply' && flow?.results.plan) || performance.now() > deadline) {
    throw Error(`Planning did not reach ${milestone}: ${status}`);
  }
  setTimeout(check, 500);
}
check();
'@
    & node -e $program $database $requirement $repo.FullName $Milestone $task $DeliveryTimeoutSeconds $Reply
    if ($LASTEXITCODE -ne 0) { throw "Planning smoke assertions failed ($Milestone)" }
}

function Assert-PlanningConversations {
    # Observe the automatic switch before clicking any node in the sidebar.
    Assert-ConversationControls '开发计划拆解'
    foreach ($title in @('产品方案设计','技术方案设计','开发计划拆解')) {
        Click-Web $title
        Assert-ConversationControls $title
    }
    Write-Host 'PASS automatic planning handoff and navigation between the three conversations'
}

function Send-ChatMessage([string]$Message) {
    Enter-WebText '输入消息' $Message
    Click-Web '发送消息'
}

function Wait-TaskPhase([string]$Phase) {
    $program = @'
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const [database, requirementTitle, taskTitle, head, phase, timeout] = process.argv.slice(1);
const db = new DatabaseSync(database, {readOnly: true, timeout: 1000});
const read = db.prepare('SELECT data FROM workspaces WHERE name=?');
const deadline = performance.now() + Number(timeout) * 1000;
function check() {
  const request = JSON.parse(read.get('local')?.data ?? '{}').requests?.find(
    r => r.brief?.split('\n')[0] === requirementTitle || r.title === requirementTitle);
  const task = request?.tasks.find(t => t.name === taskTitle || t.title === taskTitle);
  if (task && phase.split('|').includes(task.phase) && !task.talk.active && !task.talk.queue?.length) {
    if (task.phase === '已验收') {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workspaces WHERE name=?').get('demo').count, 0);
      assert.deepEqual([task.rev, task.review, task.test, task.accepted], [2, 2, 2, 2]);
      const change = task.changes?.find(file => file.path === 'value.mjs') ?? task.files[0];
      assert.equal(change.after ?? change.text, 'export const value = 2;\n');
      assert.equal(change.head, head);
      assert.match(task.run.output, /Ply real Node runner loads the updated value/);
    }
    console.log(task.phase);
    db.close();
    return;
  }
  if (task?.talk.hold || performance.now() > deadline) {
    throw Error(`Task did not reach ${phase}: phase=${task?.phase}, hold=${task?.talk.hold}, rev=${task?.rev}`);
  }
  setTimeout(check, 500);
}
check();
'@
    $result = & node -e $program $database ($requirement.Split("`n")[0]) $task $head $Phase $DeliveryTimeoutSeconds
    if ($LASTEXITCODE -ne 0) { throw "SQLite task assertions failed ($Phase)" }
    return $result
}

function Assert-AutoDelivery([string]$Mode, [string]$Delegation, [switch]$Retry) {
    $program = @'
const { DatabaseSync } = require('node:sqlite');
const { existsSync, readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const [database, brief, root, baseline, mode, timeout, delegation, retry] = process.argv.slice(1);
const deadline = performance.now() + Number(timeout) * 1000;
const db = new DatabaseSync(database, { readOnly: true, timeout: 1000 });
const read = db.prepare('SELECT data FROM workspaces WHERE name=?');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
const nodes = ['product', 'technical', 'plan', 'review', 'archive'];
const complete = task => task.phase === '已验收' && task.rev === task.review && task.rev === task.test && task.rev === task.accepted;
const isRetry = retry === 'True';
let previous = '';
let resumed = !isRetry;
function check() {
  const request = JSON.parse(read.get('local')?.data ?? '{}').requests?.find(r => r.brief === brief);
  const tasks = request?.tasks.filter(t => t.kind === '开发') ?? [];
  const status = JSON.stringify({ node: request?.flow?.current, completedNodes: Object.keys(request?.flow?.results ?? {}),
    tasks: tasks.map(t => ({ name: t.name, phase: t.phase, rev: t.rev, hold: t.talk.hold,
      running: !!t.talk.active, queued: t.talk.queue?.length, reason: t.reason })),
    planError: request?.planError, merge: request?.gitFlow?.completed, mergeError: request?.gitFlow?.mergeError });
  if (status !== previous) {
    console.log(status);
    previous = status;
  }
  if (request?.flow?.current === null && tasks.length && tasks.every(complete) &&
      (mode !== 'branch' || request.gitFlow?.completed === 'merged')) {
    assert.equal(request.gitFlow.mode, mode);
    assert.equal(request.autoDeliver, true);
    assert.equal(tasks.length, 1);
    assert.equal(request.flow.sessions.plan.messages.filter(message => message.from === '我' && message.text === delegation).length, 1);
    for (const node of nodes) assert.ok(request.flow.results[node]?.trim(), `Missing result for ${node}`);
    for (const task of tasks) {
      assert.equal(task.run?.rev, task.rev);
      assert.equal(task.run?.passed, true);
      assert.match(task.run?.output, /Ply real Node runner loads the updated value/);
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
    assert.notEqual(head, baseline);
    assert.equal(request.deliveryHeads?.[request.gitFlow.workspaces[0].workspaceRoot], head);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('show', 'HEAD:value.mjs'), source);
    if (mode === 'branch') {
      assert.match(checkout, /^ply-feature\/[0-9]{6}-[0-9a-f]{5}$/);
      assert.equal(git('rev-parse', 'main').trim(), head, 'Default branch did not receive the accepted commit');
      assert.ok(tasks.every(task => task.changeCommits?.some(commit => commit.hash === head && commit.paths.includes('value.mjs'))));
      assert.equal(git('show', 'main:value.mjs'), source);
    } else assert.equal(checkout, 'main');
    console.log(`PASS ${mode} · ${tasks.length} development task(s) · actual Codex, Node, SQLite and Git · ${head}`);
    db.close();
    return;
  }
  const current = request?.flow?.sessions[request.flow.current];
  if (!current?.awaitingReply) resumed = true;
  if (mode === 'default' && !isRetry && request?.flow?.current === 'archive' && !current?.active &&
      current?.awaitingReply?.includes('提交剩余 Git 改动')) {
    assert.ok(current.messages.some(message => message.from === '系统' && message.text.includes('提交剩余 Git 改动') &&
      message.text.includes('value.mjs')), 'Archive did not report the pending repository paths');
    assert.equal(request.flow.results.archive, undefined);
    const base = '.ply/requirements/' + request.id + '/';
    git('add', '--', 'value.mjs', base + 'product.md', base + 'technical.md', base + 'handoff.json');
    git('commit', '-m', 'External delivery commit');
    db.close();
    process.exitCode = 42;
    return;
  }
  const delegated = request?.flow?.sessions.plan?.messages.some(message => message.from === '我' && message.text === delegation);
  if (current?.hold || (resumed && delegated && current?.awaitingReply && !current.active && !current.queue?.length) ||
      request?.gitFlow?.mergeError || tasks.some(task => task.talk.hold) || performance.now() > deadline) {
    throw Error(`Automatic delivery did not finish: ${status}`);
  }
  setTimeout(check, 1000);
}
check();
'@
    & node -e $program $database $requirement $repo.FullName $head $Mode $DeliveryTimeoutSeconds $Delegation $Retry.IsPresent.ToString()
    if ($LASTEXITCODE -eq 42) {
        Click-Web '需求归档'
        Send-ChatMessage '我已经提交归档会话列出的改动。请重试归档。'
        Assert-AutoDelivery $Mode $Delegation -Retry
        return
    }
    if ($LASTEXITCODE -ne 0) { throw 'Automatic delivery smoke assertions failed' }
}

function Measure-Editor([string]$Stage) {
    Add-Type -AssemblyName System.Drawing
    $handle = Get-AppHandle
    if ((Get-AppWindow).Current.IsOffscreen) {
        # A minimized WebView does not paint. Restore only the isolated
        # test window without taking focus before sampling its editor.
        $null = [PlyNativeDialog]::ShowWindowAsync($handle,4)
        Wait-For 'visible editor' { !(Get-AppWindow).Current.IsOffscreen } | Out-Null
    }
    Start-Sleep -Milliseconds 550
    $rect = (Get-AppWindow).Current.BoundingRectangle
    $image = [Drawing.Bitmap]::new([int]$rect.Width, [int]$rect.Height)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try { if (![PlyNativeDialog]::PrintWindow($handle,$dc,2)) { throw 'PrintWindow failed' } }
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
        $frame = [PlyNativeDialog]::Frame((Get-AppHandle))
        Write-Host "Native title before switch $frame"
        Select-WebOption '编辑器主题' '浅色'
        Assert-EditorTheme '浅色'
        $previewFrame = [PlyNativeDialog]::Frame((Get-AppHandle))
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
        $afterFrame = [PlyNativeDialog]::Frame((Get-AppHandle))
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
        $repo = New-Item -ItemType Directory -Path (Join-Path $fixture.FullName 'Ply 工作目录')
        Click-Web '设置'
        Click-Web '选择目录' -Seconds 30
        Select-ProjectFolder
        Click-Web '保存设置'
        Wait-For 'pending storage preference' { Test-Path -LiteralPath (Join-Path $dataRoot 'storage-root.json') } | Out-Null
        Stop-TestApp $app
        $app = Start-TestApp
        Click-Web 'value.mjs' -Seconds 30
        Wait-For 'project after moving storage' { Find-WebItem '查看差异' $buttonType } | Out-Null
        if (!(Test-Path -LiteralPath (Join-Path $repo.FullName 'ply.sqlite3')) -or
            !(Test-Path -LiteralPath (Join-Path $repo.FullName 'worktrees') -PathType Container)) {
            throw 'Ply did not switch to the configured storage directory'
        }
        Write-Host 'PASS native cancellation, Git root authorization, ordinary folder rejection, restart and storage migration'
        Click-Web '新建会话'
        Enter-WebText '输入消息' '原生窗口验证草稿'
        Assert-ConversationControls '新会话' -ExerciseOptions
        Click-Web '设置'
        Click-Web '取消'
        $field = Wait-For 'conversation composer after closing settings' { Find-WebItem '输入消息' $editType }
        if ($field.GetCurrentPattern($valuePattern).Current.Value.Trim() -cne '原生窗口验证草稿') {
            throw 'Opening and closing settings lost the conversation draft'
        }
        Write-Host 'PASS conversation configuration controls and draft preservation'
        return
    }
    if ($AutoDelivery) {
        $requirement = "自动交付验收 $tag`n请将 value.mjs 导出的 value 从 1 改为 2，保留现有导出。只需要一个开发任务。验收条件是现有 npm test 通过。保留现有测试文件、运行命令和忽略规则。请保存并提交产品和技术方案。进入开发计划拆解后，请先询问是否委托交付，收到我的回复后再创建任务和提交计划。"
    } elseif (!$ResumeFixture) {
        $requirement += "`n请为 value.mjs 的导出值从 1 改为 2 分别保存并提交产品和技术方案，验收使用现有 Node 测试。进入开发计划拆解后，请先询问我是否已手工创建任务，收到我的回复后再提交计划。"
    }
    if (!$ResumeFixture) {
        Click-Web '添加本地项目'
        Select-ProjectFolder
        Click-Web '添加项目'
        Write-Host 'Authorized fixture in native folder picker'
        Open-FixtureRequirement
        Wait-Planning 'reply'
        Assert-PlanningConversations
        if ($AutoDelivery) {
            $delegation = '我现在明确委托交付。请创建一个开发任务，提交计划并安排依赖执行，完成开发、审查、测试、验收及归档。'
            Send-ChatMessage $delegation
            $mode = if ($MergeBranch) { 'branch' } else { 'default' }
            Write-Host "Delegated automatic delivery ($mode) in the planning conversation"
            Assert-AutoDelivery $mode $delegation
            return
        }
        Click-Web '新建任务'
        Enter-WebText '任务名称' $task
        Click-Web '创建任务'
        Click-Web '开发计划拆解'
        $confirmation = "我已手工创建任务 $task。请使用这一个已有任务并提交开发计划，我会逐步安排开发、审查和验收。"
        Send-ChatMessage $confirmation
        Wait-Planning 'submitted' $confirmation
    }
    $taskRow = Wait-For 'development task' {
        Get-WebItems | Where-Object {
            $_.Current.ControlType -eq $buttonType -and $_.Current.Name -match ('^T\d+ ' + [regex]::Escape($task) + '(?: |$)')
        } | Select-Object -First 1
    }
    Invoke-Element $taskRow
    if (!$ResumeFixture) {
        $taskId = ($taskRow.Current.Name -split ' ', 2)[0]
        Assert-ConversationControls "$taskId $task"
        Click-Web 'value.mjs'
        Wait-For 'linked source editor' { Find-WebItem '查看差异' $buttonType } | Out-Null
        Send-ChatMessage '请把当前项目 value.mjs 导出的 value 从 1 改为 2，保留现有导出和原本的换行。改好后告诉我，接下来由我核对并登记审查结论。'
    }
    $phase = Wait-TaskPhase '审查|测试|验收|已验收'
    if ([IO.File]::ReadAllText($featureFile) -cne $after) { throw 'The development task did not write the expected source' }
    if ($phase -eq '审查') {
        Send-ChatMessage '审查通过'
        $phase = Wait-TaskPhase '测试|验收|已验收'
    }
    if ($phase -eq '测试') {
        Send-ChatMessage '请运行项目测试，使用 Node 测试运行器。'
        $phase = Wait-TaskPhase '验收|已验收'
    }
    Wait-For 'real Node test marker' { Test-Path -LiteralPath (Join-Path $repo.FullName 'verified-marker') } | Out-Null
    if ($phase -eq '验收') { Send-ChatMessage '确认验收' }
    Wait-TaskPhase '已验收' | Out-Null
    if ((Invoke-Git @('rev-parse','HEAD')) -ne $head) { throw 'Ply unexpectedly committed the working tree' }
    Stop-TestApp $app
    $app = Start-TestApp
    Wait-For 'restored accepted task with its original repository' {
        (Get-WebItems | Where-Object {
            $_.Current.ControlType -eq $buttonType -and $_.Current.Name -match ('^T\d+ ' + [regex]::Escape($task) + ' 已验收 已完成$')
        } | Select-Object -First 1) -and (Find-WebItem '输入消息' $editType)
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
