import {emptyWorkspace, largeFileTree, multipleProjects} from './projects.mjs'
import {editorSaveConflict, editorUnsaved, workspaceRestore} from './editor.mjs'
import {agentFailed, agentRunning, dependencyBlocked, requirementPaused} from './workflow.mjs'

export const scenarios={
  'empty-workspace':emptyWorkspace,
  'multiple-projects':multipleProjects,
  'large-file-tree':largeFileTree,
  'editor-unsaved':editorUnsaved,
  'editor-save-conflict':editorSaveConflict,
  'agent-running':agentRunning,
  'agent-failed':agentFailed,
  'requirement-paused':requirementPaused,
  'dependency-blocked':dependencyBlocked,
  'workspace-restore':workspaceRestore
}
