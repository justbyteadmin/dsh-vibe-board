window.__ModuleLoader__.load({
  id: '@local/dsh-vibeboard-obsidian',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PACKAGE = '@local/dsh-vibeboard-obsidian'
    const NS = 'vibeboard'
    const PANEL_ID = 'vibeboard'
    const ROUTE = 'vibeboard/api/'
    const POLL_MS = 2000
    const STATUSES = ['backlog', 'ready', 'in_progress', 'in_review', 'done']
    /** Codes this plugin's Host can return, so the page can lead with a translated sentence. */
    const ERROR_CODES = [
      'NOT_FOUND',
      'INVALID_INPUT',
      'INVALID_STATUS',
      'INVALID_SPRINT',
      'VALIDATION_ERROR',
      'UPSTREAM_BLOCKED',
      'CONFLICT',
      'EMPTY_HANDOFF',
      'CONFIRM_NAME_MISMATCH',
      'MIGRATION_UNAVAILABLE',
      'CYCLE_DETECTED',
      'CROSS_PROJECT_DEPENDENCY',
      'SPRINT_ALREADY_COMPLETED',
      'SPRINT_INCOMPLETE',
      'PULL_ACTIVE',
      'PULL_EMPTY',
      'PULL_BLOCKED',
      'PULL_UNAVAILABLE',
      'PULL_FAILED',
      'PULL_WORKSPACE',
      'PULL_MODEL',
      'PULL_SESSION_MISSING',
      'PULL_SESSION_STOPPED',
      'PULL_STOP_FAILED',
      'VAULT_INVALID',
      'BODY',
      'METHOD',
      'ERROR',
    ]

    const SHOW_KEY = 'vibeboard.showCompletedSprints'

    /** The completed-sprint visibility preference survives panel reloads. */
    function readStoredShowCompleted() {
      try {
        return window.localStorage.getItem(SHOW_KEY) === '1'
      } catch {
        return false
      }
    }

    function writeStoredShowCompleted(value) {
      try {
        window.localStorage.setItem(SHOW_KEY, value ? '1' : '0')
      } catch {
        // Private frames can block storage; the toggle still works for the session.
      }
    }

    function isClosedSprint(sprint) {
      return sprint !== undefined && sprint !== null && (sprint.status === 'completed' || sprint.status === 'archived')
    }

    /** Apply the sprint and completion filters to the ticket list. */
    function filterSprintTickets(tickets, sprints, showCompleted, sprintFilter) {
      const listedSprintIds = new Set((sprints ?? []).map((row) => row.id))
      return tickets.filter((ticket) => {
        if (!showCompleted && ticket.sprintId !== null && ticket.sprintId !== undefined && !listedSprintIds.has(ticket.sprintId)) return false
        if (sprintFilter === 'backlog') return ticket.sprintId === null
        if (sprintFilter === 'all') return true
        return ticket.sprintId === sprintFilter
      })
    }

    /** Tickets belonging to completed/archived sprints that are hidden while the toggle is off. */
    function countHiddenCompletedTickets(tickets, sprints, showCompleted) {
      if (showCompleted) return 0
      const listedSprintIds = new Set((sprints ?? []).map((row) => row.id))
      return tickets.filter((ticket) => ticket.sprintId !== null && ticket.sprintId !== undefined && !listedSprintIds.has(ticket.sprintId)).length
    }

    /** Complete/Pull require an open sprint selection; Delete only requires a selection. */
    function sprintActionAvailability(selectedSprint) {
      const selected = selectedSprint !== undefined && selectedSprint !== null
      if (!selected) return { selected: false, selectable: false, hintKey: 'selectSprintHint' }
      if (isClosedSprint(selectedSprint)) return { selected: true, selectable: false, hintKey: 'sprintClosedHint' }
      return { selected: true, selectable: true, hintKey: null }
    }

    /** Validate the inline project form and build the host operation payload. */
    function buildProjectPayload(form, values, selectedProject) {
      const source = values !== null && typeof values === 'object' ? values : {}
      const name = typeof source.name === 'string' ? source.name.trim() : ''
      if (name === '') return { ok: false, errorKey: 'projectNameRequired', payload: null }
      if (form === 'rename') {
        if (selectedProject === undefined || selectedProject === null) return { ok: false, errorKey: 'renameUnavailable', payload: null }
        if (String(selectedProject.name ?? '').trim() === name) return { ok: false, errorKey: 'projectNameUnchanged', payload: null }
        return { ok: true, errorKey: null, payload: { action: 'rename', project: selectedProject.key, name } }
      }
      const payload = { action: 'create', name }
      const key = typeof source.key === 'string' ? source.key.trim() : ''
      if (key !== '') payload.key = key
      const repoPath = typeof source.repoPath === 'string' ? source.repoPath.trim() : ''
      if (repoPath !== '') payload.repoPath = repoPath
      return { ok: true, errorKey: null, payload }
    }

    const en = {
      panel: 'Ticket board',
      title: 'Ticket board',
      subtitle: 'Local Ticketboard backed by your dedicated Obsidian vault. The agent imports and updates tickets; you can claim, close, and pull them here.',
      back: 'Back to conversation',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      project: 'Project',
      newProject: 'New project',
      renameProject: 'Rename project',
      createProjectAction: 'Create project',
      projectName: 'Project name',
      projectNamePlaceholder: 'Project display name',
      projectKey: 'Key prefix',
      projectKeyPlaceholder: 'Optional — derived from the name',
      projectRepoPath: 'Repository path',
      projectRepoPlaceholder: 'Optional — matches a Pull workspace',
      save: 'Save',
      saving: 'Saving…',
      projectCreated: 'Project created',
      projectRenamed: 'Project renamed',
      newProjectHint: 'Creates a project folder in the vault and switches to it.',
      renameProjectHint: 'Changes the display name only; ticket keys and the vault folder stay the same.',
      projectNameRequired: 'Enter a project name.',
      projectNameUnchanged: 'Enter a different name.',
      renameUnavailable: 'No project is selected.',
      sprint: 'Sprint',
      allSprints: 'All sprints',
      backlog: 'Backlog',
      filterAll: 'All',
      empty: 'No tickets yet.',
      emptyHint: 'Ask the agent for a handoff. It writes the tickets straight into this board.',
      emptyFilter: 'No tickets in this selection.',
      loading: 'Loading the board…',
      boardError: 'The board could not be read.',
      errorHost: 'Could not reach the board.',
      saved: 'Saved',
      blocked: 'Blocked',
      blocks: 'Blocks',
      claimed: 'Claimed',
      claim: 'Claim',
      release: 'Release',
      copySpec: 'Copy ticket spec',
      copyTask: 'Copy',
      copyTaskHint: 'Copy this task only, for a fresh session',
      pullTicket: 'Pull ticket',
      pullSprint: 'Pull sprint',
      pullTicketHint: 'Start this ticket with its first open task in a fresh session; the board runs one task per fresh session.',
      pullSprintHint: 'Start this sprint with its first open task in a fresh session; the board runs one task per fresh session.',
      pulling: 'Pulling',
      pullWaiting: 'waiting for blockers',
      pullStarted: 'Pull started',
      pullResumed: 'Pull resumed',
      pullCancelled: 'Pull cancelled',
      pullPaused: 'Paused',
      pullResume: 'Resume',
      pullRetry: 'Retry',
      stopSession: 'Stop session',
      pullStopped: 'Session stopped',
      cancelPull: 'Cancel pull',
      pullDialogTitle: 'Choose workspace and model',
      pullDialogHint: 'One task runs per fresh session in the selected workspace with the selected model.',
      pullLoading: 'Loading workspaces and models…',
      pullWorkspace: 'Workspace',
      pullModel: 'Model',
      pullNoWorkspaces: 'No workspace is registered in this profile.',
      pullNoModels: 'No model is available.',
      pullOptionsError: 'Could not load workspaces and models.',
      pullStart: 'Start pull',
      pullChooseWorkspace: 'Choose a workspace (no registered workspace matches this project repository).',
      pullNoRepoMatch: 'No registered workspace matches the project repo_path — choose one explicitly.',
      context: 'Context',
      copied: 'Copied',
      copyFailed: 'Clipboard unavailable — the spec text is shown below.',
      specError: 'The spec could not be read.',
      tasks: 'Tasks',
      noTasks: 'This ticket has no tasks.',
      invariants: 'Invariants',
      files: 'Files',
      precheck: 'Precheck',
      contracts: 'Contracts',
      verify: 'Verify',
      guard: 'Guard',
      status: 'Status',
      blockedBy: 'Blocked by',
      completeSprint: 'Complete sprint',
      completing: 'Completing…',
      selectSprintHint: 'Select a sprint first.',
      sprintClosedHint: 'This sprint is already closed.',
      sprintTasks: 'tasks',
      sprintNoTasks: 'no tasks',
      hiddenCompletedTickets: 'tickets from completed sprints are hidden. Check "Show completed sprints" to include them.',
      showCompleted: 'Show completed sprints',
      deleteSprint: 'Delete sprint',
      deleteConfirm: 'Confirm delete',
      deleteHint: 'This deletes the sprint, its tickets, and their tasks. This cannot be undone. Type the exact sprint name to enable deletion.',
      deleteTypeName: 'Type the sprint name',
      deleteProject: 'Delete project',
      deleteProjectHint: 'This permanently deletes the entire project: its sprints, tickets, tasks, logs, and attachments. Any active or paused pull for the project is cancelled. Type the exact project name to enable deletion.',
      deleteProjectTypeName: 'Type the project name',
      cancel: 'Cancel',
      deleting: 'Deleting…',
      sprintCompleted: 'completed',
      file: 'Obsidian vault',
      migrationTitle: 'Legacy Ticketboard data is ready to migrate',
      migrationAction: 'Preview migration',
      migrationConfirm: 'Migrate to Obsidian',
      migrationConfirmHint: 'Copies the old board into the dedicated Obsidian vault, preserving tickets, tasks, deltas, and logs. A backup of board.json is made outside the vault first. Existing vault notes are never overwritten.',
      migrationSummary: 'projects · sprints · tickets · tasks · logs · pulls',
      migrationUnavailable: 'Migration is not available right now.',
      migrationDone: 'Ticketboard migrated to Obsidian',
      migrating: 'Migrating…',
      'status.backlog': 'Backlog',
      'status.ready': 'Ready',
      'status.in_progress': 'In progress',
      'status.in_review': 'In review',
      'status.done': 'Done',
      'code.NOT_FOUND': 'Not found —',
      'code.INVALID_INPUT': 'Invalid input —',
      'code.INVALID_STATUS': 'Unknown status —',
      'code.INVALID_SPRINT': 'Unknown sprint —',
      'code.VALIDATION_ERROR': 'Invalid input —',
      'code.UPSTREAM_BLOCKED': 'Upstream blocker gate —',
      'code.CONFLICT': 'Conflict —',
      'code.EMPTY_HANDOFF': 'No tickets were found in that handoff —',
      'code.CONFIRM_NAME_MISMATCH': 'Confirmation name does not match —',
      'code.MIGRATION_UNAVAILABLE': 'Migration is unavailable —',
      'code.CYCLE_DETECTED': 'That would create a dependency cycle —',
      'code.CROSS_PROJECT_DEPENDENCY': 'Both tickets must be in the same project —',
      'code.SPRINT_ALREADY_COMPLETED': 'That sprint is already completed —',
      'code.SPRINT_INCOMPLETE': 'That sprint is not complete yet —',
      'code.PULL_ACTIVE': 'A pull is already active —',
      'code.PULL_EMPTY': 'Nothing to pull —',
      'code.PULL_BLOCKED': 'Everything is blocked —',
      'code.PULL_UNAVAILABLE': 'Pull is unavailable —',
      'code.PULL_FAILED': 'Could not start a fresh session —',
      'code.PULL_WORKSPACE': 'The workspace could not be used —',
      'code.PULL_MODEL': 'The model could not be used —',
      'code.PULL_SESSION_MISSING': 'The previous session is no longer available —',
      'code.PULL_SESSION_STOPPED': 'The current session was stopped —',
      'code.PULL_STOP_FAILED': 'Could not stop the current session —',
      'code.VAULT_INVALID': 'The Obsidian vault could not be read —',
      'code.BODY': 'The request was rejected —',
      'code.METHOD': 'The request used the wrong method —',
      'code.ERROR': 'Error —',
    }

    const zh = {
      panel: '任务看板',
      title: '任务看板',
      subtitle: '由专用 Obsidian 仓库支持的本地 Ticketboard。智能体负责导入和更新，你可以在这里认领、关闭和拉取工单。',
      back: '返回对话',
      refresh: '刷新',
      refreshing: '正在刷新…',
      project: '项目',
      newProject: '新建项目',
      renameProject: '重命名项目',
      createProjectAction: '创建项目',
      projectName: '项目名称',
      projectNamePlaceholder: '项目显示名称',
      projectKey: 'Key 前缀',
      projectKeyPlaceholder: '可选 — 默认由名称生成',
      projectRepoPath: '仓库路径',
      projectRepoPlaceholder: '可选 — 用于匹配 Pull 工作区',
      save: '保存',
      saving: '正在保存…',
      projectCreated: '项目已创建',
      projectRenamed: '项目已重命名',
      newProjectHint: '在仓库中新建项目文件夹并切换过去。',
      renameProjectHint: '只修改显示名称，工单 key 和仓库文件夹保持不变。',
      projectNameRequired: '请输入项目名称。',
      projectNameUnchanged: '请输入不同的名称。',
      renameUnavailable: '当前没有选中的项目。',
      sprint: '冲刺',
      allSprints: '全部冲刺',
      backlog: '待办池',
      filterAll: '全部',
      empty: '还没有工单。',
      emptyHint: '让智能体做一次 handoff，工单就会直接写进这个看板。',
      emptyFilter: '当前筛选下没有工单。',
      loading: '正在读取看板…',
      boardError: '无法读取看板。',
      errorHost: '无法连接到看板。',
      saved: '已保存',
      blocked: '被阻塞',
      blocks: '阻塞',
      claimed: '已认领',
      claim: '认领',
      release: '释放',
      copySpec: '复制整张工单',
      copyTask: '复制',
      copyTaskHint: '只复制这个任务，用于一次新会话',
      pullTicket: '拉取工单',
      pullSprint: '拉取冲刺',
      pullTicketHint: '在新会话中从这张工单的第一个未完成任务开始；看板会为每个任务启动一个新会话。',
      pullSprintHint: '在新会话中从这个冲刺的第一个未完成任务开始；看板会为每个任务启动一个新会话。',
      pulling: '正在拉取',
      pullWaiting: '等待阻塞解除',
      pullStarted: '已开始拉取',
      pullResumed: '已恢复拉取',
      pullCancelled: '已取消拉取',
      pullPaused: '已暂停',
      pullResume: '恢复',
      pullRetry: '重试',
      stopSession: '停止当前会话',
      pullStopped: '当前会话已停止',
      cancelPull: '取消拉取',
      pullDialogTitle: '选择工作区和模型',
      pullDialogHint: '每个任务都会在所选工作区、使用所选模型的新会话中运行。',
      pullLoading: '正在读取工作区和模型…',
      pullWorkspace: '工作区',
      pullModel: '模型',
      pullNoWorkspaces: '当前配置没有注册任何工作区。',
      pullNoModels: '没有可用的模型。',
      pullOptionsError: '无法读取工作区和模型。',
      pullStart: '开始拉取',
      pullChooseWorkspace: '请选择工作区（当前没有已注册工作区匹配项目仓库）。',
      pullNoRepoMatch: '没有已注册工作区匹配项目 repo_path，请明确选择。',
      context: '上下文预算',
      copied: '已复制',
      copyFailed: '剪贴板不可用，规格文本已显示在下方。',
      specError: '无法读取规格。',
      tasks: '任务',
      noTasks: '这个工单还没有任务。',
      invariants: '约束',
      files: '文件',
      precheck: '前置检查',
      contracts: '契约',
      verify: '验证',
      guard: '回归护栏',
      status: '状态',
      blockedBy: '阻塞来源',
      completeSprint: '完成冲刺',
      completing: '正在完成…',
      selectSprintHint: '请先选择一个冲刺。',
      sprintClosedHint: '该冲刺已经关闭。',
      sprintTasks: '任务',
      sprintNoTasks: '无任务',
      hiddenCompletedTickets: '个已完成冲刺中的工单已隐藏。勾选“显示已完成的冲刺”即可显示。',
      showCompleted: '显示已完成的冲刺',
      deleteSprint: '删除冲刺',
      deleteConfirm: '确认删除',
      deleteHint: '此操作将删除冲刺连同其中的工单和任务，无法恢复。请输入完全一致的冲刺名称后再删除。',
      deleteTypeName: '输入冲刺名称',
      deleteProject: '删除项目',
      deleteProjectHint: '此操作将永久删除整个项目，包括所有冲刺、工单、任务、日志和附件；该项目下正在运行或已暂停的拉取也会被取消。请输入完全一致的项目名称后再删除。',
      deleteProjectTypeName: '输入项目名称',
      cancel: '取消',
      deleting: '正在删除…',
      sprintCompleted: '已完成',
      file: 'Obsidian 库',
      migrationTitle: '旧 Ticketboard 数据可以迁移',
      migrationAction: '预览迁移',
      migrationConfirm: '迁移到 Obsidian',
      migrationConfirmHint: '将旧看板写入专用 Obsidian 库，保留工单、任务、交接增量和日志。迁移前会在库外备份 board.json，且绝不覆盖已有笔记。',
      migrationSummary: '项目 · 冲刺 · 工单 · 任务 · 日志 · 拉取',
      migrationUnavailable: '当前无法迁移。',
      migrationDone: 'Ticketboard 已迁移到 Obsidian',
      migrating: '正在迁移…',
      'status.backlog': '待办',
      'status.ready': '就绪',
      'status.in_progress': '进行中',
      'status.in_review': '评审中',
      'status.done': '已完成',
      'code.NOT_FOUND': '没有找到 —',
      'code.INVALID_INPUT': '输入不合法 —',
      'code.INVALID_STATUS': '未知状态 —',
      'code.INVALID_SPRINT': '未知冲刺 —',
      'code.VALIDATION_ERROR': '输入不合法 —',
      'code.UPSTREAM_BLOCKED': '上游阻塞尚未解除 —',
      'code.CONFLICT': '冲突 —',
      'code.EMPTY_HANDOFF': 'handoff 中没有可导入的工单 —',
      'code.CONFIRM_NAME_MISMATCH': '确认名称不匹配 —',
      'code.MIGRATION_UNAVAILABLE': '当前无法迁移 —',
      'code.CYCLE_DETECTED': '这会造成循环依赖 —',
      'code.CROSS_PROJECT_DEPENDENCY': '两个工单需要属于同一个项目 —',
      'code.SPRINT_ALREADY_COMPLETED': '该冲刺已经完成 —',
      'code.SPRINT_INCOMPLETE': '该冲刺还不能完成 —',
      'code.PULL_ACTIVE': '已有正在进行的拉取 —',
      'code.PULL_EMPTY': '没有可拉取的任务 —',
      'code.PULL_BLOCKED': '所有任务都被阻塞 —',
      'code.PULL_UNAVAILABLE': '拉取功能不可用 —',
      'code.PULL_FAILED': '无法启动新会话 —',
      'code.PULL_WORKSPACE': '无法使用该工作区 —',
      'code.PULL_MODEL': '无法使用该模型 —',
      'code.PULL_SESSION_MISSING': '原会话已不可用 —',
      'code.PULL_SESSION_STOPPED': '当前会话已停止 —',
      'code.PULL_STOP_FAILED': '无法停止当前会话 —',
      'code.VAULT_INVALID': '无法读取 Obsidian 库 —',
      'code.BODY': '请求被拒绝 —',
      'code.METHOD': '请求方法不对 —',
      'code.ERROR': '出错了 —',
    }

    class ApiError extends Error {
      constructor(code, detail) {
        super(code)
        this.code = code
        this.detail = detail
      }
    }

    async function request(path, options) {
      let response
      try {
        response = await fetch(new URL(ROUTE + path, document.baseURI).href, {
          cache: 'no-store',
          credentials: 'same-origin',
          ...options,
        })
      } catch (failure) {
        throw new ApiError('network', failure instanceof Error ? failure.message : String(failure))
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        throw new ApiError('host', 'HTTP ' + String(response.status))
      }
      if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
        const failure = payload && payload.error ? payload.error : undefined
        throw new ApiError(failure && failure.code ? failure.code : 'host', (failure && failure.message) || 'HTTP ' + String(response.status))
      }
      return payload.value
    }

    function operation(op, payload) {
      return request('op', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, payload }),
      })
    }

    /** Turn a failure into one sentence, leading with a translated code when known. */
    function describe(t, failure) {
      if (failure === null || failure === undefined) return ''
      if (failure.code === 'network') return t('errorHost')
      const raw = failure.detail !== undefined ? String(failure.detail) : failure.message !== undefined ? String(failure.message) : ''
      for (const code of ERROR_CODES) {
        if (raw.startsWith(code + ': ')) {
          const tail = raw.slice(code.length + 2)
          return tail === '' ? t('code.' + code) : t('code.' + code) + ' ' + tail
        }
      }
      return raw
    }

    const CSS = [
      '.vb-root { display: flex; flex-direction: column; width: 100%; height: 100%; min-width: 0; min-height: 0; overflow: hidden; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: var(--dsh-content-font-size, 14px); line-height: 1.6; }',
      '.vb-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }',
      '.vb-content { max-width: 1040px; margin: 0 auto; padding: calc(24px + var(--dsh-frame-top-clearance, 0px)) clamp(20px, 4vw, 44px) 48px; }',
      '.vb-back { display: inline-flex; align-items: center; gap: 6px; margin: 0 0 14px -8px; padding: 4px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; cursor: pointer; }',
      '.vb-back:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }',
      '.vb-head h1 { margin: 0 0 6px; font-size: 20px; line-height: 28px; font-weight: 500; }',
      '.vb-sub { margin: 0 0 20px; color: var(--dsw-alias-label-secondary); font-size: 13px; max-width: 66ch; }',
      '.vb-banner { margin-bottom: 16px; padding: 10px 12px; border: 1px solid var(--dsw-alias-state-error-secondary); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-state-error-primary); font-size: 13px; }',
      '.vb-migration { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-selected); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); font-size: 13px; }',
      '.vb-migration-main { min-width: 0; flex: 1 1 320px; }',
      '.vb-migration-counts { margin-top: 4px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
      '.vb-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-bottom: 16px; }',
      '.vb-project-form { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-bottom: 14px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }',
      '.vb-field { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.vb-select { height: 28px; max-width: 240px; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }',
      '.vb-btn { height: 28px; padding: 0 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }',
      '.vb-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }',
      '.vb-btn:disabled { opacity: 0.45; cursor: not-allowed; }',
      '.vb-btn--danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-secondary); }',
      '.vb-field input[type="checkbox"] { margin: 0; accent-color: var(--dsw-alias-brand-primary); }',
      '.vb-btn:focus-visible, .vb-select:focus-visible, .vb-row:focus-visible, .vb-back:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }',
      '.vb-spacer { flex: 1; }',
      '.vb-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 18px; }',
      '.vb-pill { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }',
      '.vb-pill:hover { background: var(--dsw-alias-interactive-bg-hover); }',
      '.vb-pill--on { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-selected); color: var(--dsw-alias-label-primary); }',
      '.vb-count { color: var(--dsw-alias-label-tertiary); }',
      '.vb-notice { margin: -8px 0 14px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
      '.vb-pulls { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }',
      '.vb-pullbar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-size: 12px; }',
      '.vb-pulltext { flex: 1; min-width: 0; overflow-wrap: anywhere; }',
      '.vb-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--dsw-alias-bg-mask-1); }',
      '.vb-dialog { width: min(520px, 100%); max-height: 85vh; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding: 20px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-panel, 12px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); }',
      '.vb-dialog h2 { margin: 0; font-size: 16px; font-weight: 500; }',
      '.vb-dialog p { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.vb-dialog-field { display: flex; flex-direction: column; gap: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.vb-dialog .vb-select { max-width: none; width: 100%; }',
      '.vb-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }',
      '.vb-list { display: flex; flex-direction: column; gap: 8px; }',
      '.vb-item { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }',
      '.vb-row { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 11px 14px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }',
      '.vb-row:hover { background: var(--dsw-alias-interactive-bg-hover); }',
      '.vb-chevron { flex: none; width: 12px; margin-top: 3px; color: var(--dsw-alias-label-tertiary); }',
      '.vb-key { flex: none; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 1px; }',
      '.vb-title { flex: 1; min-width: 0; overflow-wrap: anywhere; }',
      '.vb-tags { display: flex; flex-wrap: wrap; gap: 5px; flex: none; align-items: center; }',
      '.vb-tag { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; font-size: 11px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }',
      '.vb-tag--blocked { border-color: var(--dsw-alias-state-error-secondary); color: var(--dsw-alias-state-error-primary); }',
      '.vb-tag--done { border-color: var(--dsw-alias-state-success-secondary); color: var(--dsw-alias-state-success-primary); }',
      '.vb-tag--progress { border-color: var(--dsw-alias-state-warn-secondary); color: var(--dsw-alias-state-warn-label); }',
      '.vb-body { padding: 0 14px 16px 36px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 14px; }',
      '.vb-inline-error { margin-top: 12px; padding: 8px 10px; border: 1px solid var(--dsw-alias-state-error-secondary); border-radius: 8px; color: var(--dsw-alias-state-error-primary); font-size: 12px; }',
      '.vb-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 12px; }',
      '.vb-block { display: flex; flex-direction: column; gap: 4px; padding-top: 12px; }',
      '.vb-block-head { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }',
      '.vb-invariants { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; font-size: 12px; margin: 0; }',
      '.vb-invariants dt { color: var(--dsw-alias-label-tertiary); }',
      '.vb-invariants dd { margin: 0; overflow-wrap: anywhere; }',
      '.vb-task { display: flex; align-items: flex-start; gap: 8px; padding: 3px 0; font-size: 13px; }',
      '.vb-task-main { display: flex; align-items: flex-start; gap: 8px; flex: 1; min-width: 0; cursor: pointer; }',
      '.vb-task-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }',
      '.vb-task-title { overflow-wrap: anywhere; }',
      '.vb-task-verify { color: var(--dsw-alias-label-tertiary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; overflow-wrap: anywhere; }',
      '.vb-task input { margin: 4px 0 0; accent-color: var(--dsw-alias-brand-primary); }',
      '.vb-task--done .vb-task-title { color: var(--dsw-alias-label-tertiary); text-decoration: line-through; }',
      '.vb-btn--mini { height: 22px; padding: 0 8px; font-size: 11px; flex: none; }',
      '.vb-truncate { color: var(--dsw-alias-label-secondary); font-size: 12px; max-height: 96px; overflow: auto; white-space: pre-wrap; }',
      '.vb-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }',
      '.vb-muted { color: var(--dsw-alias-label-tertiary); font-size: 13px; }',
      '.vb-warn { color: var(--dsw-alias-state-warn-label); font-size: 12px; }',
      '.vb-empty { display: flex; flex-direction: column; gap: 6px; padding: 24px 0; }',
      '.vb-empty p { margin: 0; }',
      '.vb-foot { margin-top: 22px; display: flex; flex-wrap: wrap; gap: 10px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }',
    ].join('\n')

    function statusTagClass(status) {
      if (status === 'done') return 'vb-tag vb-tag--done'
      if (status === 'in_progress' || status === 'in_review') return 'vb-tag vb-tag--progress'
      return 'vb-tag'
    }

    function InvariantRow(props) {
      const value = props.value
      if (typeof value !== 'string' || value.trim() === '') return null
      return h(React.Fragment, null, h('dt', null, props.label), h('dd', null, value))
    }

    function TicketItem(props) {
      const { ticket, t, busy, onOp, onCopy, onPull, expanded, onToggle, errorText } = props
      const [copiedKey, setCopiedKey] = useState(null)
      const [fallbackText, setFallbackText] = useState(null)
      const [copyError, setCopyError] = useState(false)
      const bodyId = 'vb-body-' + ticket.ticketKey
      const done = ticket.status === 'done'
      /** Copy the spec for the whole ticket, or for one task when a key is given. */
      const copyFor = async (taskKey) => {
        const target = taskKey === undefined ? 'ticket' : taskKey
        try {
          const spec = await onCopy(ticket.ticketKey, taskKey)
          let wrote = false
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(spec.text)
              wrote = true
            }
          } catch {
            wrote = false
          }
          setCopiedKey(wrote ? target : null)
          setFallbackText(wrote ? null : spec.text)
          setCopyError(false)
        } catch {
          setCopiedKey(null)
          setFallbackText(null)
          setCopyError(true)
        }
      }
      const tags = []
      if (ticket.sprintName !== null && ticket.sprintName !== undefined) tags.push(h('span', { className: 'vb-tag', key: 'sprint' }, ticket.sprintName))
      if (ticket.claimedBy !== null && ticket.claimedBy !== undefined) tags.push(h('span', { className: 'vb-tag', key: 'claim' }, t('claimed') + ': ' + ticket.claimedBy))
      if (ticket.isBlocked) tags.push(h('span', { className: 'vb-tag vb-tag--blocked', key: 'blocked' }, t('blocked') + ' (' + String(ticket.unresolvedBlockers.length) + ')'))
      if (ticket.blocks.length > 0) tags.push(h('span', { className: 'vb-tag', key: 'blocks' }, t('blocks') + ' ' + String(ticket.blocks.length)))
      tags.push(h('span', { className: statusTagClass(ticket.status), key: 'status' }, t('status.' + ticket.status)))
      if (ticket.taskCount > 0) tags.push(h('span', { className: 'vb-tag', key: 'tasks' }, String(ticket.doneCount) + '/' + String(ticket.taskCount)))
      const body = expanded
        ? h('div', { className: 'vb-body', id: bodyId },
            errorText === null ? null : h('div', { className: 'vb-inline-error', role: 'alert' }, errorText),
            h('div', { className: 'vb-actions' },
              h('label', { className: 'vb-field' }, t('status'),
                h('select', {
                  className: 'vb-select',
                  value: ticket.status,
                  disabled: busy,
                  onChange: (event) => { onOp({ ticketKey: ticket.ticketKey, status: event.target.value }) },
                }, STATUSES.map((status) => h('option', { value: status, key: status }, t('status.' + status)))),
              ),
              h('button', {
                type: 'button',
                className: 'vb-btn',
                disabled: busy,
                onClick: () => { onOp({ ticketKey: ticket.ticketKey, claim: ticket.claimedBy === null || ticket.claimedBy === undefined, claimedBy: 'you' }) },
              }, ticket.claimedBy === null || ticket.claimedBy === undefined ? t('claim') : t('release')),
              h('button', { type: 'button', className: 'vb-btn', disabled: busy, onClick: () => { void copyFor(undefined) } }, copiedKey === 'ticket' ? t('copied') : t('copySpec')),
              h('button', {
                type: 'button',
                className: 'vb-btn',
                disabled: busy || done,
                title: t('pullTicketHint'),
                onClick: () => { onPull(ticket.ticketKey) },
              }, t('pullTicket')),
            ),
            ticket.tasks.length === 0
              ? h('div', { className: 'vb-muted' }, t('noTasks'))
              : h('div', { className: 'vb-block' },
                  h('div', { className: 'vb-block-head' }, t('tasks')),
                  ticket.tasks.map((task) => {
                    const blockers = ticket.unresolvedTaskBlockers[task.taskKey]
                    const locked = Array.isArray(blockers) && blockers.length > 0
                    const noteId = 'vb-task-' + ticket.ticketKey + '-' + task.taskKey
                    return h('div', { className: 'vb-task' + (task.isDone ? ' vb-task--done' : ''), key: task.taskKey },
                      h('label', { className: 'vb-task-main' },
                        h('input', {
                          type: 'checkbox',
                          checked: task.isDone,
                          disabled: busy || locked,
                          'aria-describedby': locked ? noteId : undefined,
                          'aria-label': task.taskKey + ' ' + task.title,
                          onChange: (event) => {
                            if (!event.target.checked) { onOp({ ticketKey: ticket.ticketKey, taskKey: task.taskKey, isDone: false }); return }
                            const delta = window.prompt('Enter the four-line handoff delta for completing this task (Changed / Contracts / Verified / Next-Caveats):', 'Changed: \nContracts: \nVerified: \nNext/Caveats: ');
                            if (delta === null || delta.trim() === '') { event.target.checked = false; return }
                            onOp({ ticketKey: ticket.ticketKey, taskKey: task.taskKey, isDone: true, handoffDelta: delta });
                          },
                        }),
                        h('span', { className: 'vb-task-copy' },
                          h('span', { className: 'vb-task-title' }, task.taskKey + ' ' + task.title),
                          task.verify ? h('span', { className: 'vb-task-verify' }, t('verify') + ': ' + task.verify) : null,
                        ),
                      ),
                      locked
                        ? h('span', { className: 'vb-warn', id: noteId }, ' — ' + t('blockedBy') + ' ' + blockers.join(', '))
                        : null,
                      h('button', {
                        type: 'button',
                        className: 'vb-btn vb-btn--mini',
                        disabled: busy,
                        title: t('copyTaskHint'),
                        'aria-label': t('copyTaskHint') + ': ' + task.taskKey,
                        onClick: () => { void copyFor(task.taskKey) },
                      }, copiedKey === task.taskKey ? t('copied') : t('copyTask')),
                    )
                  }),
                ),
            ticket.unresolvedBlockers.length > 0
              ? h('div', { className: 'vb-block' },
                  h('div', { className: 'vb-block-head' }, t('blockedBy')),
                  h('div', { className: 'vb-warn' }, ticket.unresolvedBlockers.join(', ')),
                )
              : null,
            h('div', { className: 'vb-block' },
              h('div', { className: 'vb-block-head' }, t('invariants')),
              h('dl', { className: 'vb-invariants' },
                h(InvariantRow, { label: t('files'), value: ticket.files }),
                h(InvariantRow, { label: t('context'), value: ticket.context }),
                h(InvariantRow, { label: t('precheck'), value: ticket.precheck }),
                h(InvariantRow, { label: t('contracts'), value: ticket.contracts }),
                h(InvariantRow, { label: t('verify'), value: ticket.verify }),
                h(InvariantRow, { label: t('guard'), value: ticket.guard }),
              ),
            ),
            fallbackText !== null
              ? h('div', { className: 'vb-block' },
                  h('div', { className: 'vb-block-head' }, t('copySpec')),
                  h('div', { className: 'vb-muted' }, t('copyFailed')),
                  h('div', { className: 'vb-truncate vb-mono' }, fallbackText),
                )
              : null,
            copyError ? h('div', { className: 'vb-inline-error', role: 'alert' }, t('specError')) : null,
          )
        : null
      return h('div', { className: 'vb-item' },
        h('button', {
          type: 'button',
          className: 'vb-row',
          'aria-expanded': expanded,
          'aria-controls': expanded ? bodyId : undefined,
          onClick: () => { onToggle(ticket.ticketKey) },
        },
          h('span', { className: 'vb-chevron', 'aria-hidden': 'true' }, expanded ? '\u25be' : '\u25b8'),
          h('span', { className: 'vb-key' }, ticket.ticketKey),
          h('span', { className: 'vb-title' }, ticket.title),
          h('span', { className: 'vb-tags' }, tags),
        ),
        body,
      )
    }

    function VibeBoardIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 18
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
        h('rect', { x: 3, y: 4, width: 5, height: 16, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('rect', { x: 9.5, y: 4, width: 5, height: 10, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('rect', { x: 16, y: 4, width: 5, height: 13, rx: 1.6, stroke: 'currentColor', strokeWidth: 1.5 }),
      )
    }

    function BoardPage(props) {
      const { t, close } = props
      const [board, setBoard] = useState(null)
      const [error, setError] = useState(null)
      const [loaded, setLoaded] = useState(false)
      const [nonce, setNonce] = useState(0)
      const [refreshing, setRefreshing] = useState(false)
      const [project, setProject] = useState(null)
      const [sprint, setSprint] = useState('all')
      const [status, setStatus] = useState('all')
      const [expanded, setExpanded] = useState(null)
      const [busyKey, setBusyKey] = useState(null)
      const [completing, setCompleting] = useState(false)
      const [actionError, setActionError] = useState(null)
      const [notice, setNotice] = useState(null)
      const mounted = useRef(true)
      /** Read by the poll timer so it can skip a tick without re-arming itself. */
      const busyRef = useRef(null)
      const [showCompleted, setShowCompleted] = useState(readStoredShowCompleted)
      const [confirmDelete, setConfirmDelete] = useState(false)
      const [deleteConfirmName, setDeleteConfirmName] = useState('')
      const [deleting, setDeleting] = useState(false)
      const [confirmDeleteProject, setConfirmDeleteProject] = useState(false)
      const [deleteProjectConfirmName, setDeleteProjectConfirmName] = useState('')
      const [deletingProject, setDeletingProject] = useState(false)
      const [projectForm, setProjectForm] = useState(null)
      const [projectNameInput, setProjectNameInput] = useState('')
      const [projectKeyInput, setProjectKeyInput] = useState('')
      const [projectRepoInput, setProjectRepoInput] = useState('')
      const [savingProject, setSavingProject] = useState(false)
      const [pullChooser, setPullChooser] = useState(null)
      const [migration, setMigration] = useState(null)
      const [migrationOpen, setMigrationOpen] = useState(false)
      const [migrating, setMigrating] = useState(false)
      const [migrationError, setMigrationError] = useState(null)
      /** Guards against a stale board response overwriting a newer selection. */
      const loadSeq = useRef(0)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const markBusy = useCallback((key) => {
        busyRef.current = key
        setBusyKey(key)
      }, [])

      const load = useCallback(async (options) => {
        const seq = ++loadSeq.current
        const params = new URLSearchParams({ includeCompleted: showCompleted ? '1' : '0' })
        const chosen = options && options.project !== undefined ? options.project : project
        if (chosen !== null && chosen !== undefined && chosen !== '') params.set('project', chosen)
        try {
          const value = await request('board?' + params.toString())
          if (!mounted.current || seq !== loadSeq.current) return
          setBoard(value)
          setError(null)
          setLoaded(true)
          if (chosen === null || chosen === undefined || chosen === '') setProject(value.projectKey)
          try {
            const nextMigration = await request('migration')
            if (mounted.current && seq === loadSeq.current) setMigration(nextMigration)
          } catch {
            if (mounted.current && seq === loadSeq.current) setMigration(null)
          }
        } catch (failure) {
          if (!mounted.current || seq !== loadSeq.current) return
          setError(failure)
          setLoaded(true)
        }
      }, [project, showCompleted])

      useEffect(() => {
        let cancelled = false
        let timer = null
        const tick = async () => {
          if (!cancelled && document.visibilityState === 'visible' && busyRef.current === null) await load()
          if (!cancelled) timer = setTimeout(tick, POLL_MS)
        }
        void tick()
        return () => {
          cancelled = true
          if (timer !== null) clearTimeout(timer)
        }
      }, [load, nonce])

      // The selected sprint can leave the list while the panel is open: the
      // toggle hides completed sprints, or the agent completes or deletes the
      // sprint from another session. Fall back to the unfiltered view so the
      // selection never points at a phantom sprint.
      useEffect(() => {
        if (board === null) return
        if (sprint !== 'all' && sprint !== 'backlog' && !board.sprints.some((row) => row.id === sprint)) {
          setSprint('all')
          setConfirmDelete(false)
        }
      }, [board, sprint])

      // A project switch or external deletion cancels any half-typed confirmation
      // for the project that used to be selected.
      useEffect(() => {
        setConfirmDeleteProject(false)
        setDeleteProjectConfirmName('')
        setProjectForm(null)
        setProjectNameInput('')
        setProjectKeyInput('')
        setProjectRepoInput('')
      }, [board === null ? null : board.projectId])

      const runOp = useCallback(async (payload) => {
        if (busyRef.current !== null) return
        markBusy(payload.ticketKey ?? 'sprint')
        setActionError(null)
        setNotice(null)
        try {
          const result = await operation('ticket', payload)
          if (mounted.current) setNotice((result && result.ticketKey ? result.ticketKey + ' · ' : '') + t('saved'))
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: payload.ticketKey ?? 'sprint', failure })
        } finally {
          if (mounted.current) markBusy(null)
        }
      }, [load, markBusy, t])

      const copySpec = useCallback(async (ticketKey, taskKey) => {
        const query = 'spec?ticketKey=' + encodeURIComponent(ticketKey)
        return request(taskKey === undefined ? query : query + '&taskKey=' + encodeURIComponent(taskKey))
      }, [])

      /** Start a pull of one ticket or one sprint; the Host opens the first fresh session. */
      const pullScope = useCallback(async (payload) => {
        if (busyRef.current !== null) return
        markBusy(payload.ticketKey ?? 'sprint')
        setActionError(null)
        setNotice(null)
        try {
          const started = await operation('pull', { action: 'start', ...payload })
          const startedTask = started && started.pull && started.pull.currentTask ? started.pull.currentTask : ''
          if (mounted.current) setNotice(t('pullStarted') + (startedTask === '' ? '' : ' · ' + startedTask))
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: payload.ticketKey ?? 'sprint', failure })
        } finally {
          if (mounted.current) markBusy(null)
        }
      }, [load, markBusy, t])

      /** Open the workspace/model chooser before a pull starts. */
      const openPullDialog = useCallback(async (scope, label) => {
        if (busyRef.current !== null) return
        setActionError(null)
        setNotice(null)
        setPullChooser({ scope, label, loading: true, options: null, workspaceId: '', modelIndex: 0 })
        try {
          const options = await request('pull-options' + (project ? '?project=' + encodeURIComponent(project) : ''))
          if (!mounted.current) return
          const workspaces = Array.isArray(options.workspaces) ? options.workspaces : []
          const models = Array.isArray(options.models) ? options.models : []
          const matched = typeof options.defaultWorkspaceId === 'string' ? options.defaultWorkspaceId : ''
          const workspaceId = workspaces.some((row) => row.id === matched) ? matched : ''
          let modelIndex = 0
          if (models.length > 0 && options.defaultModel !== undefined && options.defaultModel !== null) {
            const found = models.findIndex((row) => row.provider === options.defaultModel.provider && row.id === options.defaultModel.model)
            if (found >= 0) modelIndex = found
          }
          setPullChooser({ scope, label, loading: false, options: { workspaces, models }, workspaceId, modelIndex })
        } catch (failure) {
          if (!mounted.current) return
          setPullChooser(null)
          setActionError({ key: scope.ticketKey ?? 'sprint', failure })
        }
      }, [board, project])

      const confirmPull = useCallback(() => {
        if (pullChooser === null || pullChooser.loading || pullChooser.options === null) return
        const options = pullChooser.options
        const workspace = options.workspaces.find((row) => row.id === pullChooser.workspaceId)
        const model = options.models[pullChooser.modelIndex]
        if (workspace === undefined || model === undefined) return
        const scope = pullChooser.scope
        setPullChooser(null)
        void pullScope({ ...scope, workspaceId: workspace.id, provider: model.provider, model: model.id })
      }, [pullChooser, pullScope])

      useEffect(() => {
        if (pullChooser === null) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setPullChooser(null)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [pullChooser])

      const cancelPull = useCallback(async (pullId) => {
        if (busyRef.current !== null) return
        markBusy('sprint')
        setActionError(null)
        setNotice(null)
        try {
          await operation('pull', { action: 'cancel', pullId })
          if (mounted.current) setNotice(t('pullCancelled'))
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'sprint', failure })
        } finally {
          if (mounted.current) markBusy(null)
        }
      }, [load, markBusy, t])

      const changeProject = useCallback((next) => {
        setProject(next)
        setSprint('all')
        setStatus('all')
        setExpanded(null)
        setActionError(null)
        setNotice(null)
        setConfirmDelete(false)
        setDeleteConfirmName('')
        setConfirmDeleteProject(false)
        setDeleteProjectConfirmName('')
        void load({ project: next })
      }, [load])

      const resumePull = useCallback(async () => {
        if (busyRef.current !== null) return
        markBusy('sprint')
        setActionError(null)
        setNotice(null)
        try {
          await operation('pull', { action: 'resume' })
          if (mounted.current) setNotice(t('pullResumed'))
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'sprint', failure })
        } finally {
          if (mounted.current) markBusy(null)
        }
      }, [load, markBusy, t])

      const runMigration = useCallback(async () => {
        if (busyRef.current !== null) return
        markBusy('migration')
        setMigrating(true)
        setMigrationError(null)
        try {
          await operation('migrate', { confirm: true })
          if (mounted.current) {
            setNotice(t('migrationDone'))
            setMigrationOpen(false)
            setProject(null)
            setSprint('all')
            setStatus('all')
            setExpanded(null)
            setConfirmDelete(false)
            setDeleteConfirmName('')
            setConfirmDeleteProject(false)
            setDeleteProjectConfirmName('')
          }
          await load({ project: '' })
        } catch (failure) {
          if (mounted.current) setMigrationError(failure)
        } finally {
          if (mounted.current) { setMigrating(false); markBusy(null) }
        }
      }, [load, markBusy, t])

      const stopSession = useCallback(async () => {
        if (busyRef.current !== null) return
        markBusy('sprint')
        setActionError(null)
        setNotice(null)
        try {
          await operation('pull', { action: 'stop-session' })
          if (mounted.current) setNotice(t('pullStopped'))
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'sprint', failure })
        } finally {
          if (mounted.current) markBusy(null)
        }
      }, [load, markBusy, t])

      const completeSprint = useCallback(async () => {
        if (sprint === 'all' || sprint === 'backlog') return
        markBusy('sprint')
        setCompleting(true)
        setActionError(null)
        setNotice(null)
        try {
          await operation('sprint', { action: 'complete', sprint, project })
          if (mounted.current) setNotice(t('completeSprint') + ' · ' + t('saved'))
          setSprint('all')
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'sprint', failure })
        } finally {
          if (mounted.current) { setCompleting(false); markBusy(null) }
        }
      }, [sprint, project, load, markBusy, t])

      const toggleShowCompleted = useCallback((checked) => {
        setShowCompleted(checked)
        writeStoredShowCompleted(checked)
      }, [])

      /** Delete the selected sprint together with every ticket and task inside it. */
      const deleteSprint = useCallback(async () => {
        if (sprint === 'all' || sprint === 'backlog') return
        const target = board === null ? undefined : board.sprints.find((row) => row.id === sprint)
        if (target === undefined) return
        if (deleteConfirmName.trim().toLowerCase() !== target.name.trim().toLowerCase()) return
        markBusy('sprint')
        setDeleting(true)
        setActionError(null)
        setNotice(null)
        try {
          await operation('sprint', { action: 'delete', sprint, project, ticketAction: 'delete_tickets', confirmName: deleteConfirmName.trim() })
          if (mounted.current) {
            setNotice(t('deleteSprint') + ' · ' + t('saved'))
            setSprint('all')
            setConfirmDelete(false)
            setDeleteConfirmName('')
          }
          await load()
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'sprint', failure })
        } finally {
          if (mounted.current) { setDeleting(false); markBusy(null) }
        }
      }, [sprint, project, board, deleteConfirmName, load, markBusy, t])

      /** Delete the selected project and every sprint, ticket, task, log and attachment in it. */
      const deleteProject = useCallback(async () => {
        if (board === null || board.projectId === null) return
        const target = board.projects.find((row) => row.id === board.projectId)
        if (target === undefined) return
        if (deleteProjectConfirmName.trim().toLowerCase() !== target.name.trim().toLowerCase()) return
        markBusy('project')
        setDeletingProject(true)
        setActionError(null)
        setNotice(null)
        try {
          await operation('project', { action: 'delete', project: target.key, confirmName: deleteProjectConfirmName.trim() })
          if (mounted.current) {
            setNotice(t('deleteProject') + ' · ' + t('saved'))
            setSprint('all')
            setStatus('all')
            setExpanded(null)
            setConfirmDelete(false)
            setDeleteConfirmName('')
            setConfirmDeleteProject(false)
            setDeleteProjectConfirmName('')
          }
          await load({ project: '' })
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'project', failure })
        } finally {
          if (mounted.current) { setDeletingProject(false); markBusy(null) }
        }
      }, [board, deleteProjectConfirmName, load, markBusy, t])

      const refresh = useCallback(() => {
        setRefreshing(true)
        setActionError(null)
        setNotice(null)
        setNonce((value) => value + 1)
      }, [])

      useEffect(() => {
        if (refreshing && loaded) setRefreshing(false)
      }, [refreshing, loaded, board])

      const tickets = board === null ? [] : board.tickets
      const sprints = board === null ? [] : board.sprints
      // The sprint and completed-sprint filters scope both the list and the
      // pill counts, so a pill number always matches the rows it is counting.
      const inSprint = useMemo(() => {
        return filterSprintTickets(tickets, sprints, showCompleted, sprint)
      }, [tickets, sprints, showCompleted, sprint])
      const hiddenCompletedCount = useMemo(() => {
        return countHiddenCompletedTickets(tickets, sprints, showCompleted)
      }, [tickets, sprints, showCompleted])
      const visible = useMemo(() => {
        return status === 'all' ? inSprint : inSprint.filter((ticket) => ticket.status === status)
      }, [inSprint, status])
      const counts = useMemo(() => {
        const tally = {}
        for (const ticket of inSprint) tally[ticket.status] = (tally[ticket.status] ?? 0) + 1
        return tally
      }, [inSprint])
      const selectedSprint = useMemo(() => {
        if (board === null) return undefined
        return board.sprints.find((row) => row.id === sprint)
      }, [board, sprint])
      const selectedProject = useMemo(() => {
        if (board === null || board.projectId === null) return undefined
        return board.projects.find((row) => row.id === board.projectId)
      }, [board])

      const openProjectForm = (mode) => {
        setProjectForm(mode)
        setProjectNameInput(mode === 'rename' && selectedProject !== undefined ? selectedProject.name : '')
        setProjectKeyInput('')
        setProjectRepoInput('')
        setConfirmDeleteProject(false)
        setDeleteProjectConfirmName('')
        setActionError(null)
        setNotice(null)
      }
      const closeProjectForm = () => {
        setProjectForm(null)
        setProjectNameInput('')
        setProjectKeyInput('')
        setProjectRepoInput('')
      }
      const projectSubmission = projectForm === null
        ? null
        : buildProjectPayload(projectForm, { name: projectNameInput, key: projectKeyInput, repoPath: projectRepoInput }, selectedProject)
      /** Create a project or rename the selected one, then reload the board on the affected project. */
      const saveProject = async () => {
        if (busyRef.current !== null) return
        const submission = buildProjectPayload(projectForm, { name: projectNameInput, key: projectKeyInput, repoPath: projectRepoInput }, selectedProject)
        if (!submission.ok) return
        markBusy('project')
        setSavingProject(true)
        setActionError(null)
        setNotice(null)
        try {
          const result = await operation('project', submission.payload)
          if (mounted.current) {
            setProjectForm(null)
            setProjectNameInput('')
            setProjectKeyInput('')
            setProjectRepoInput('')
          }
          if (submission.payload.action === 'create') {
            const created = result !== null && typeof result === 'object' && result.project ? result.project : null
            const nextKey = created !== null && typeof created.key === 'string' && created.key !== '' ? created.key : ''
            if (mounted.current) setNotice(t('projectCreated') + ' · ' + t('saved'))
            if (nextKey !== '') {
              setProject(nextKey)
              await load({ project: nextKey })
            } else {
              await load()
            }
          } else {
            if (mounted.current) setNotice(t('projectRenamed') + ' · ' + t('saved'))
            await load()
          }
        } catch (failure) {
          if (mounted.current) setActionError({ key: 'project', failure })
        } finally {
          if (mounted.current) { setSavingProject(false); markBusy(null) }
        }
      }

      const boardErrorText = error === null ? null : describe(t, error) === '' ? t('boardError') : t('boardError') + ' ' + describe(t, error)
      const sprintErrorText = actionError !== null && actionError.key === 'sprint' ? describe(t, actionError.failure) : null
      const projectErrorText = actionError !== null && actionError.key === 'project' ? describe(t, actionError.failure) : null

      const pills = [h('button', {
        type: 'button',
        key: 'all',
        className: 'vb-pill' + (status === 'all' ? ' vb-pill--on' : ''),
        'aria-pressed': status === 'all',
        onClick: () => { setStatus('all') },
      }, t('filterAll'), h('span', { className: 'vb-count' }, String(inSprint.length)))]
      for (const value of STATUSES) {
        pills.push(h('button', {
          type: 'button',
          key: value,
          className: 'vb-pill' + (status === value ? ' vb-pill--on' : ''),
          'aria-pressed': status === value,
          onClick: () => { setStatus(value) },
        }, t('status.' + value), h('span', { className: 'vb-count' }, String(counts[value] ?? 0))))
      }

      const sprintOptions = [h('option', { value: 'all', key: 'all' }, t('allSprints')), h('option', { value: 'backlog', key: 'backlog' }, t('backlog'))]
      for (const row of board === null ? [] : board.sprints) {
        const progress = row.taskCount === 0
          ? t('sprintNoTasks')
          : String(row.doneTaskCount) + '/' + String(row.taskCount) + ' ' + t('sprintTasks')
        const label = row.name + ' (' + progress + ')'
        const closed = isClosedSprint(row)
        sprintOptions.push(h('option', { value: row.id, key: row.id }, closed ? label + ' · ' + t('sprintCompleted') : label))
      }

      const hasTickets = tickets.length > 0
      const projectFormBlock = projectForm === null
        ? null
        : h('div', { className: 'vb-project-form', role: 'group', 'aria-label': projectForm === 'rename' ? t('renameProject') : t('newProject') },
            h('label', { className: 'vb-field' }, t('projectName'),
              h('input', {
                type: 'text',
                className: 'vb-select',
                value: projectNameInput,
                placeholder: t('projectNamePlaceholder'),
                'aria-label': t('projectName'),
                autoFocus: true,
                disabled: busyKey !== null,
                onChange: (event) => { setProjectNameInput(event.target.value) },
              })),
            projectForm === 'create'
              ? h('label', { className: 'vb-field' }, t('projectKey'),
                  h('input', {
                    type: 'text',
                    className: 'vb-select',
                    value: projectKeyInput,
                    placeholder: t('projectKeyPlaceholder'),
                    'aria-label': t('projectKey'),
                    disabled: busyKey !== null,
                    onChange: (event) => { setProjectKeyInput(event.target.value) },
                  }))
              : null,
            projectForm === 'create'
              ? h('label', { className: 'vb-field' }, t('projectRepoPath'),
                  h('input', {
                    type: 'text',
                    className: 'vb-select',
                    value: projectRepoInput,
                    placeholder: t('projectRepoPlaceholder'),
                    'aria-label': t('projectRepoPath'),
                    disabled: busyKey !== null,
                    onChange: (event) => { setProjectRepoInput(event.target.value) },
                  }))
              : null,
            h('button', {
              type: 'button',
              className: 'vb-btn',
              disabled: busyKey !== null || projectSubmission === null || !projectSubmission.ok,
              title: projectSubmission !== null && !projectSubmission.ok ? t(projectSubmission.errorKey) : undefined,
              onClick: () => { void saveProject() },
            }, savingProject ? t('saving') : projectForm === 'rename' ? t('save') : t('createProjectAction')),
            h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: closeProjectForm }, t('cancel')),
            h('span', { className: 'vb-muted' }, t(projectForm === 'rename' ? 'renameProjectHint' : 'newProjectHint')),
          )
      // Keep all sprint actions visible: selecting an open sprint enables
      // Complete/Pull, and selecting any sprint enables Delete. The disabled
      // state carries a visible hint so the actions are discoverable from the
      // default All sprints view.
      const sprintAction = sprintActionAvailability(selectedSprint)
      const sprintActionHint = sprintAction.hintKey === null ? null : t(sprintAction.hintKey)
      const canComplete = sprintAction.selectable && busyKey === null

      let content
      if (!loaded) {
        content = h('div', { className: 'vb-muted', role: 'status' }, t('loading'))
      } else if (board === null || board.projects.length === 0) {
        content = h(React.Fragment, null,
          notice === null ? null : h('div', { className: 'vb-notice', role: 'status' }, notice),
          projectFormBlock === null
            ? h('div', { className: 'vb-toolbar' },
                h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { openProjectForm('create') } }, t('newProject')),
              )
            : projectFormBlock,
          h('div', { className: 'vb-empty' },
            h('p', { className: 'vb-muted' }, t('empty')),
            h('p', { className: 'vb-muted' }, t('emptyHint')),
          ),
        )
      } else {
        content = h(React.Fragment, null,
          projectFormBlock,
          h('div', { className: 'vb-toolbar' },
            h('label', { className: 'vb-field' }, t('project'),
              h('select', {
                className: 'vb-select',
                value: project ?? board.projectKey ?? '',
                disabled: busyKey !== null,
                onChange: (event) => { changeProject(event.target.value) },
              }, board.projects.map((row) => h('option', { value: row.key, key: row.id }, row.key + ' — ' + row.name))),
            ),
            h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { openProjectForm('create') } }, t('newProject')),
            selectedProject === undefined
              ? null
              : h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { openProjectForm('rename') } }, t('renameProject')),
            selectedProject !== undefined
              ? (confirmDeleteProject
                  ? h(React.Fragment, null,
                      h('input', {
                        type: 'text',
                        className: 'vb-select',
                        value: deleteProjectConfirmName,
                        placeholder: t('deleteProjectTypeName'),
                        'aria-label': t('deleteProjectTypeName'),
                        disabled: busyKey !== null,
                        onChange: (event) => { setDeleteProjectConfirmName(event.target.value) },
                      }),
                      h('button', {
                        type: 'button',
                        className: 'vb-btn vb-btn--danger',
                        disabled: busyKey !== null || deleteProjectConfirmName.trim().toLowerCase() !== selectedProject.name.trim().toLowerCase(),
                        onClick: () => { void deleteProject() },
                      }, deletingProject ? t('deleting') : t('deleteConfirm')),
                      h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { setConfirmDeleteProject(false); setDeleteProjectConfirmName('') } }, t('cancel')),
                      h('span', { className: 'vb-muted' }, t('deleteProjectHint')),
                    )
                  : h('button', {
                      type: 'button',
                      className: 'vb-btn',
                      disabled: busyKey !== null,
                      title: t('deleteProjectHint'),
                      onClick: () => {
                        setDeleteProjectConfirmName('')
                        setConfirmDeleteProject(true)
                        setConfirmDelete(false)
                        setDeleteConfirmName('')
                      },
                    }, t('deleteProject')))
              : null,
            h('label', { className: 'vb-field' }, t('sprint'),
              h('select', { className: 'vb-select', value: sprint, onChange: (event) => { setSprint(event.target.value); setActionError(null); setConfirmDelete(false); setDeleteConfirmName('') } }, sprintOptions),
            ),
            h('button', {
              type: 'button',
              className: 'vb-btn',
              disabled: refreshing,
              onClick: refresh,
            }, refreshing ? t('refreshing') : t('refresh')),
            h('button', {
              type: 'button',
              className: 'vb-btn',
              disabled: !canComplete,
              title: sprintAction.selectable ? undefined : t(sprintAction.hintKey),
              onClick: () => { if (canComplete) void completeSprint() },
            }, completing ? t('completing') : t('completeSprint')),
            h('button', {
              type: 'button',
              className: 'vb-btn',
              disabled: !sprintAction.selectable || busyKey !== null,
              title: sprintAction.selectable ? t('pullSprintHint') : t(sprintAction.hintKey),
              onClick: () => {
                if (sprintAction.selectable && selectedSprint !== undefined) void openPullDialog({ sprint: selectedSprint.id }, selectedSprint.name)
              },
            }, t('pullSprint')),
            confirmDelete && selectedSprint !== undefined
              ? h(React.Fragment, null,
                  h('input', {
                    type: 'text',
                    className: 'vb-select',
                    value: deleteConfirmName,
                    placeholder: t('deleteTypeName'),
                    'aria-label': t('deleteTypeName'),
                    onChange: (event) => { setDeleteConfirmName(event.target.value) },
                  }),
                  h('button', { type: 'button', className: 'vb-btn vb-btn--danger', disabled: busyKey !== null || deleteConfirmName.trim().toLowerCase() !== selectedSprint.name.trim().toLowerCase(), onClick: () => { void deleteSprint() } }, deleting ? t('deleting') : t('deleteConfirm')),
                  h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { setConfirmDelete(false); setDeleteConfirmName('') } }, t('cancel')),
                  h('span', { className: 'vb-muted' }, t('deleteHint')),
                )
              : h('button', {
                  type: 'button',
                  className: 'vb-btn',
                  disabled: !sprintAction.selected || busyKey !== null,
                  title: sprintAction.selected ? undefined : t('selectSprintHint'),
                  onClick: () => {
                    setDeleteConfirmName('')
                    setConfirmDelete(true)
                    setConfirmDeleteProject(false)
                    setDeleteProjectConfirmName('')
                  },
                }, t('deleteSprint')),
            sprintActionHint === null ? null : h('span', { className: 'vb-muted' }, sprintActionHint),
            h('span', { className: 'vb-spacer' }),
            h('label', { className: 'vb-field' },
              h('input', {
                type: 'checkbox',
                checked: showCompleted,
                'aria-label': t('showCompleted'),
                onChange: (event) => { toggleShowCompleted(event.target.checked) },
              }),
              t('showCompleted'),
            ),
          ),
          projectErrorText === null ? null : h('div', { className: 'vb-banner', role: 'alert' }, projectErrorText),
          sprintErrorText === null ? null : h('div', { className: 'vb-banner', role: 'alert' }, sprintErrorText),
          hasTickets ? h('div', { className: 'vb-pills' }, pills) : null,
          hiddenCompletedCount > 0
            ? h('div', { className: 'vb-muted', role: 'status' }, String(hiddenCompletedCount) + ' ' + t('hiddenCompletedTickets'))
            : null,
          notice === null ? null : h('div', { className: 'vb-notice', role: 'status' }, notice),
          !hasTickets
            ? h('div', { className: 'vb-empty' },
                h('p', { className: 'vb-muted' }, t('empty')),
                h('p', { className: 'vb-muted' }, t('emptyHint')),
              )
            : visible.length === 0
              ? h('div', { className: 'vb-muted' }, t('emptyFilter'))
              : h('div', { className: 'vb-list' },
                  visible.map((ticket) => h(TicketItem, {
                    key: ticket.ticketKey,
                    ticket,
                    t,
                    busy: busyKey === ticket.ticketKey,
                    expanded: expanded === ticket.ticketKey,
                    onToggle: (key) => { setExpanded(expanded === key ? null : key) },
                    onOp: (payload) => { void runOp(payload) },
                    onCopy: copySpec,
                    onPull: (ticketKey) => {
                      const row = (board === null ? [] : board.tickets).find((item) => item.ticketKey === ticketKey)
                      void openPullDialog({ ticketKey }, row === undefined ? ticketKey : ticketKey + ' — ' + row.title)
                    },
                    errorText: actionError !== null && actionError.key === ticket.ticketKey ? describe(t, actionError.failure) : null,
                  })),
                ),
        )
      }

      const pullDialog = pullChooser === null
        ? null
        : h('div', {
            className: 'vb-overlay',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('pullDialogTitle'),
            onMouseDown: (event) => { if (event.target === event.currentTarget) setPullChooser(null) },
          },
            h('div', { className: 'vb-dialog' },
              h('h2', null, t('pullDialogTitle')),
              h('p', null, (pullChooser.label === '' ? '' : pullChooser.label + ' — ') + t('pullDialogHint')),
              pullChooser.loading
                ? h('div', { className: 'vb-muted', role: 'status' }, t('pullLoading'))
                : pullChooser.options === null
                  ? h('div', { className: 'vb-inline-error', role: 'alert' }, t('pullOptionsError'))
                  : h(React.Fragment, null,
                      h('label', { className: 'vb-dialog-field' }, t('pullWorkspace'),
                        pullChooser.options.workspaces.length === 0
                          ? h('div', { className: 'vb-warn' }, t('pullNoWorkspaces'))
                          : h('select', {
                              className: 'vb-select',
                              value: pullChooser.workspaceId,
                              autoFocus: true,
                              onChange: (event) => {
                                const value = event.target.value
                                setPullChooser((current) => current === null ? current : { ...current, workspaceId: value })
                              },
                            }, [h('option', { value: '', key: 'choose', disabled: true }, t('pullChooseWorkspace'))].concat(pullChooser.options.workspaces.map((row) => h('option', { value: row.id, key: row.id }, row.title + ' — ' + row.path)))),
                      ),
                      !pullChooser.loading && pullChooser.options !== null && pullChooser.options.workspaces.length > 0 && pullChooser.workspaceId === ''
                        ? h('div', { className: 'vb-warn' }, t('pullNoRepoMatch'))
                        : null,
                      h('label', { className: 'vb-dialog-field' }, t('pullModel'),
                        pullChooser.options.models.length === 0
                          ? h('div', { className: 'vb-warn' }, t('pullNoModels'))
                          : h('select', {
                              className: 'vb-select',
                              value: String(pullChooser.modelIndex),
                              onChange: (event) => {
                                const value = Number(event.target.value)
                                setPullChooser((current) => current === null ? current : { ...current, modelIndex: Number.isFinite(value) ? value : 0 })
                              },
                            }, pullChooser.options.models.map((row, index) => h('option', { value: String(index), key: row.provider + ':' + row.id }, row.providerName + ' — ' + row.name + ' (' + row.id + ')'))),
                      ),
                    ),
              h('div', { className: 'vb-dialog-actions' },
                h('button', { type: 'button', className: 'vb-btn', onClick: () => { setPullChooser(null) } }, t('cancel')),
                h('button', {
                  type: 'button',
                  className: 'vb-btn',
                  disabled: pullChooser.loading || pullChooser.options === null || pullChooser.options.workspaces.length === 0 || pullChooser.options.models.length === 0 || pullChooser.workspaceId === '',
                  onClick: confirmPull,
                }, t('pullStart')),
              ),
            ),
          )

      const migrationDialog = migrationOpen && migration !== null
        ? h('div', {
            className: 'vb-overlay',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('migrationTitle'),
            onMouseDown: (event) => { if (event.target === event.currentTarget && !migrating) setMigrationOpen(false) },
          },
            h('div', { className: 'vb-dialog' },
              h('h2', null, t('migrationTitle')),
              h('p', null, t('migrationConfirmHint')),
              h('div', { className: 'vb-mono' },
                'projects: ' + String(migration.counts.projects) + ' · sprints: ' + String(migration.counts.sprints) + ' · tickets: ' + String(migration.counts.tickets) + ' · tasks: ' + String(migration.counts.tasks) + ' · logs: ' + String(migration.counts.logs) + ' · pulls: ' + String(migration.counts.pulls),
              ),
              h('div', { className: 'vb-muted' }, migration.vaultPath),
              migrationError === null ? null : h('div', { className: 'vb-inline-error', role: 'alert' }, describe(t, migrationError)),
              h('div', { className: 'vb-dialog-actions' },
                h('button', { type: 'button', className: 'vb-btn', disabled: migrating, onClick: () => { setMigrationOpen(false) } }, t('cancel')),
                h('button', { type: 'button', className: 'vb-btn', disabled: migrating, onClick: () => { void runMigration() } }, migrating ? t('migrating') : t('migrationConfirm')),
              ),
            ),
          )
        : null

      return h('div', { className: 'vb-root' },
        h('style', null, CSS),
        h('div', { className: 'vb-scroll' },
          h('div', { className: 'vb-content' },
            h('div', { className: 'vb-head' },
              h('button', { type: 'button', className: 'vb-back', onClick: () => { if (typeof close === 'function') close() } },
                h('span', { 'aria-hidden': 'true' }, '\u2190'),
                t('back'),
              ),
              h('h1', null, t('title')),
              h('p', { className: 'vb-sub' }, t('subtitle')),
            ),
            boardErrorText === null ? null : h('div', { className: 'vb-banner', role: 'alert' }, boardErrorText),
            migration !== null && migration.available
              ? h('div', { className: 'vb-migration' },
                  h('div', { className: 'vb-migration-main' },
                    h('div', null, t('migrationTitle')),
                    h('div', { className: 'vb-migration-counts' },
                      'projects: ' + String(migration.counts.projects) + ' · sprints: ' + String(migration.counts.sprints) + ' · tickets: ' + String(migration.counts.tickets) + ' · tasks: ' + String(migration.counts.tasks) + ' · logs: ' + String(migration.counts.logs) + ' · pulls: ' + String(migration.counts.pulls),
                    ),
                  ),
                  h('button', { type: 'button', className: 'vb-btn', disabled: busyKey !== null, onClick: () => { setMigrationError(null); setMigrationOpen(true) } }, t('migrationAction')),
                )
              : null,
            board === null || (board.pulls ?? []).length === 0
              ? null
              : h('div', { className: 'vb-pulls' },
                  (board.pulls ?? []).map((pull) => h('div', { className: 'vb-pullbar', key: pull.id, role: 'status' },
                    h('span', { className: 'vb-pulltext' },
                      (pull.status === 'paused' ? t('pullPaused') : t('pulling')) + ' ' + (pull.scope === 'ticket' ? (pull.ticketKey ?? '') : (pull.sprintName ?? '')) + ' — ' + (pull.currentTask === null ? t('pullWaiting') : pull.currentTask)
                      + (pull.model === null || pull.model === undefined ? '' : ' · ' + pull.model.provider + '/' + pull.model.model)
                      + (pull.workspace === null || pull.workspace === undefined ? '' : ' · ' + (pull.workspace.title !== '' ? pull.workspace.title : pull.workspace.path)),
                      + (pull.status === 'paused' && pull.error && pull.error.message ? ' — ' + pull.error.message : ''),
                    ),
                    pull.status === 'paused'
                      ? h('button', { type: 'button', className: 'vb-btn vb-btn--mini', disabled: busyKey !== null, onClick: () => { void resumePull() } }, t('pullResume'))
                      : null,
                    pull.status === 'active' && typeof pull.sessionId === 'string' && pull.sessionId !== ''
                      ? h('button', { type: 'button', className: 'vb-btn vb-btn--mini', disabled: busyKey !== null, onClick: () => { void stopSession() } }, t('stopSession'))
                      : null,
                    h('button', { type: 'button', className: 'vb-btn vb-btn--mini', disabled: busyKey !== null, onClick: () => { void cancelPull(pull.id) } }, t('cancelPull')),
                  )),
                ),
            content,
            board !== null && board.file !== undefined
              ? h('div', { className: 'vb-foot' }, h('span', null, t('file') + ': ' + board.file))
              : null,
          ),
        ),
        pullDialog,
        migrationDialog,
      )
    }

    const module = {
      name: PACKAGE,
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'vibeboard: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
              inject: () => ({ close: () => ctx.layout.selectPanel(null) }),
            },
            BoardPage,
          ),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 4,
              label: () => t('panel'),
              locale: NS,
            },
            VibeBoardIcon,
          ),
        )
      },
    }
    // Pure helpers used by the panel; exposed for the Node-side client tests
    // without changing the browser module surface.
    Object.defineProperty(module, '__testing', {
      value: { isClosedSprint, filterSprintTickets, countHiddenCompletedTickets, sprintActionAvailability, buildProjectPayload },
    })
    return module
  },
})
