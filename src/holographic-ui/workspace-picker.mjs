/** Candidate UI for the native workspace and existing conversation lists. */
export function createWorkspacePicker(React, ctx) {
  const h = React.createElement;
  const workspaceStore = ctx.get('workspaces').list;
  const sessionController = ctx.get('sessions');
  const sessionStore = sessionController.list;
  const navigation = ctx.get('uiWorkspace');
  const subscribeWorkspaces = listener => workspaceStore.subscribe(listener);
  const readWorkspaces = () => workspaceStore.getSnapshot();
  const subscribeSessions = listener => sessionStore.subscribe(listener);
  const readSessions = () => sessionStore.getSnapshot();
  const label = (value, fallback) =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 180) : fallback;
  const readyForNavigation = (workspaces, sessions) =>
    workspaces.phase === 'ready' && workspaces.state !== 'loading' && workspaces.state !== 'error' && sessions.phase === 'ready';

  function availableChat(sessions, archived, id, currentId) {
    if (typeof id !== 'string' || archived.has(id) || !Object.hasOwn(sessions.byId, id)) return undefined;
    const row = sessions.byId[id];
    if (!row || row.removed || row.origin === 'subagent' || (row.blank && id !== currentId)) return undefined;
    return row;
  }

  function groupsFor(workspaces, sessions, currentId) {
    const archived = new Set(workspaces.archivedSessionIds);
    const accounted = new Set();
    const groups = workspaces.items.map(workspace => {
      for (const id of workspace.sessionIds) accounted.add(id);
      return {
        id: workspace.workspaceId,
        title: workspace.title === 'default-workspace' ? 'Рабочая область по умолчанию' : label(workspace.title, 'Рабочая область'),
        members: workspace.sessionIds,
      };
    });
    const ungrouped = sessions.ids.filter(id => !accounted.has(id) && availableChat(sessions, archived, id, currentId));
    if (ungrouped.length || !groups.length) groups.push({ id: null, title: 'Без рабочей области', members: ungrouped });
    return groups;
  }

  return function WorkspacePicker({ project, sessionId, title, onOpenChange, onChatOpen }) {
    const workspaces = React.useSyncExternalStore(subscribeWorkspaces, readWorkspaces, readWorkspaces);
    const sessions = React.useSyncExternalStore(subscribeSessions, readSessions, readSessions);
    const groups = React.useMemo(() => groupsFor(workspaces, sessions, sessionId), [workspaces, sessions, sessionId]);
    const currentGroup = groups.find(group => group.members.includes(sessionId));
    const projectLabel = currentGroup?.title ?? label(project, 'Выбрать проект');
    const own = typeof sessionId === 'string' && Object.hasOwn(sessions.byId, sessionId) ? sessions.byId[sessionId] : undefined;
    const chatLabel = own?.blank === true || own?.displayTitle === 'default-workspace' ? 'Новая сессия' : label(own?.displayTitle ?? title, null);
    const [open, setOpen] = React.useState(false);
    const [selectedGroup, setSelectedGroup] = React.useState(undefined);
    const [error, setError] = React.useState('');
    const [creating, setCreating] = React.useState(false);
    const wrapper = React.useRef(null);
    const trigger = React.useRef(null);
    const popup = React.useRef(null);
    const creation = React.useRef(false);
    const scope = React.useRef({ mounted: true, sessionId });
    scope.current.sessionId = sessionId;
    const id = React.useId();
    const group = groups.find(row => row.id === selectedGroup) ?? currentGroup ?? groups[0];
    const ready = readyForNavigation(workspaces, sessions);
    const members = ready && group ? [...new Set(group.members)] : [];
    const archived = new Set(workspaces.archivedSessionIds);
    const chats = members.flatMap(member => {
      const row = availableChat(sessions, archived, member, sessionId);
      return row ? [{ id: member, title: label(row.displayTitle, 'Чат без названия') }] : [];
    });

    const close = restoreFocus => {
      setOpen(false);
      if (restoreFocus) trigger.current?.focus({ preventScroll: true });
    };

    React.useLayoutEffect(() => {
      if (!open) return undefined;
      onOpenChange?.(true);
      popup.current?.focus({ preventScroll: true });
      return () => onOpenChange?.(false);
    }, [open, onOpenChange]);

    React.useEffect(() => {
      if (!open) return undefined;
      const outside = event => {
        if (!wrapper.current?.contains(event.target)) setOpen(false);
      };
      document.addEventListener('pointerdown', outside, true);
      return () => document.removeEventListener('pointerdown', outside, true);
    }, [open]);

    React.useEffect(() => { setOpen(false); }, [sessionId]);
    React.useEffect(() => {
      scope.current.mounted = true;
      return () => { scope.current.mounted = false; };
    }, []);

    function openChat(chatId) {
      // The native lists can change between rendering the row and clicking it.
      const latestWorkspaces = readWorkspaces();
      const latestSessions = readSessions();
      const latestGroup = groupsFor(latestWorkspaces, latestSessions, sessionId).find(row => row.id === group?.id);
      if (!readyForNavigation(latestWorkspaces, latestSessions) || !latestGroup?.members.includes(chatId) ||
          !availableChat(latestSessions, new Set(latestWorkspaces.archivedSessionIds), chatId, sessionId)) {
        setError('Этот чат больше недоступен');
        return;
      }
      try {
        if (chatId !== sessionId) navigation.openSession(chatId);
        close(true);
        onChatOpen?.({ sessionId: chatId, created: false });
      } catch {
        setError('DSH не удалось открыть чат');
      }
    }

    async function createChat() {
      if (creation.current || !group) return;
      const latestWorkspaces = readWorkspaces();
      const latestSessions = readSessions();
      const selected = groupsFor(latestWorkspaces, latestSessions, sessionId).find(row => row.id === group.id);
      if (!readyForNavigation(latestWorkspaces, latestSessions) || !selected) {
        setError('Эта рабочая область больше недоступна');
        return;
      }
      creation.current = true;
      setCreating(true);
      setError('');
      try {
        // Supplying workspaceId alone mints a fresh blank chat and attaches it.
        // The native sidebar convenience action can reuse a named blank chat.
        const chatId = await sessionController.create(selected.id === null ? {} : { workspaceId: selected.id });
        if (!scope.current.mounted || scope.current.sessionId !== sessionId) return;
        try {
          if (typeof chatId !== 'string' || !chatId || chatId === sessionId) throw new Error('Unexpected chat identity');
          navigation.openSession(chatId);
        } catch {
          setError('Чат создан, но DSH не удалось его открыть');
          return;
        }
        close(true);
        onChatOpen?.({ sessionId: chatId, created: true });
      } catch {
        if (scope.current.mounted && scope.current.sessionId === sessionId) setError('DSH не удалось создать чат');
      } finally {
        creation.current = false;
        if (scope.current.mounted) setCreating(false);
      }
    }

    return h('div', {
      ref: wrapper,
      className: 'ah-picker',
      onBlur(event) {
        if (open && event.relatedTarget && !wrapper.current?.contains(event.relatedTarget)) close(false);
      },
      onKeyDown(event) {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      },
    },
    h('button', {
      ref: trigger,
      type: 'button',
      className: 'ah-project-trigger',
      'aria-haspopup': 'dialog',
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      onClick() {
        if (open) return close(false);
        setSelectedGroup(currentGroup?.id);
        setError('');
        setOpen(true);
      },
    },
    h('strong', { className: 'ah-picker-project' }, projectLabel, h('span', { className: 'ah-picker-chevron', 'aria-hidden': 'true' }, '⌄')),
    chatLabel && h('span', { className: 'ah-picker-current-chat' }, chatLabel)),
    open && h('div', {
      id,
      ref: popup,
      className: 'ah-picker-popover',
      role: 'dialog',
      'aria-labelledby': id + '-title',
      tabIndex: -1,
    },
    h('div', { className: 'ah-picker-header' },
      h('strong', { id: id + '-title' }, 'Проект и чат'),
      h('button', { type: 'button', 'aria-label': 'Закрыть выбор проекта и чата', onClick: () => close(true) }, '×')),
    !ready ? h('p', { className: 'ah-picker-empty', role: 'status' },
      workspaces.state === 'error' ? 'Рабочие области недоступны' : 'Загрузка проектов и чатов…')
      : h('div', { className: 'ah-picker-grid' },
        h('section', { className: 'ah-picker-column', 'aria-labelledby': id + '-workspaces' },
          h('h3', { id: id + '-workspaces' }, 'Проекты'),
          groups.length ? h('ul', { className: 'ah-picker-list' }, groups.map(row => h('li',
            { key: row.id === null ? 'ungrouped' : 'workspace:' + row.id }, h('button', { type: 'button', className: 'ah-picker-option', 'aria-pressed': row.id === group?.id, disabled: creating,
              onClick() { setSelectedGroup(row.id); setError(''); } }, row.title))))
            : h('p', { className: 'ah-picker-empty' }, 'Нет рабочих областей')),
        h('section', { className: 'ah-picker-column', 'aria-labelledby': id + '-chats' },
          h('h3', { id: id + '-chats' }, 'Чаты'),
          chats.length ? h('ul', { className: 'ah-picker-list' }, chats.map(row => h('li',
            { key: row.id }, h('button', { type: 'button', className: 'ah-picker-option',
              'aria-current': row.id === sessionId ? 'true' : undefined, disabled: creating, onClick: () => openChat(row.id) }, row.title))))
            : h('p', { className: 'ah-picker-empty' }, 'Нет доступных чатов'))),
    h('div', { className: 'ah-picker-footer' },
      h('button', { type: 'button', className: 'ah-picker-create', disabled: !ready || !group || creating,
        onClick: createChat }, creating ? 'Создаётся…' : 'Новый чат')),
    error && h('p', { className: 'ah-picker-error', role: 'status' }, error)));
  };
}
