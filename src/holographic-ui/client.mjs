// The package stager embeds this factory and its two injected adapters in the
// ordinary DSH web client module. No host code or conversation tree is replaced.
export function createClient(require, css, createTelemetry, createWorkspacePicker, { separateSessionStatus = false } = {}) {
  const React = require('react');
  const {createPortal} = require('react-dom');
  const {createElement: h, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore} = React;
  const name = 'airules-holographic-ui';
  const preferenceKey = 'airules.holographic-ui.v1';
  const missing = 'Нет данных';
  const statusLabels = {
    pending: 'Ожидание', 'in-progress': 'В работе', running: 'В работе', done: 'Готово',
    passed: 'Пройдено', completed: 'Завершено', approved: 'Согласовано', reviewed: 'Проверено',
    failed: 'Ошибка', blocked: 'Блокировка', cancelled: 'Отменено', skipped: 'Пропущено',
    inactive: 'Не выполняется', interrupted: 'Прервано', indeterminate: 'Итог неизвестен',
    approval: 'Нужно решение', unknown: missing,
  };
  const icon = {done:'✓',passed:'✓',approved:'✓',reviewed:'✓',running:'▶','in-progress':'▶',pending:'○',approval:'!',blocked:'×',failed:'×',unknown:'–'};
  const operation = {
    offline: ['Нет соединения','Ждём актуального снимка DSH'],
    blocked: ['Заблокировано','См. причину в гейтах и проверках'],
    approval: ['Требуется решение','Ответьте в штатном чате'],
    running: ['Выполняется','Активна текущая сессия'],
    delegated: ['Делегировано','Субагенты ещё работают'],
    done: ['Завершено','Есть завершённый ход или изменение'],
    ready: ['Готов к продолжению','Сейчас нет активных ходов'],
    idle: ['Ожидание','Выберите чат или начните работу'],
  };
  const sections = [['overview','Обзор'],['graph','Граф'],['gates','Гейты'],['history','История']];
  const panelIcons = {
    'Текущий цикл':'⟲', 'Очередь задач':'▤', 'Гейты':'◇', 'Связи исполнения':'◇',
    'Агенты сессии':'♙', 'Прогресс цикла':'◴', 'Проверки':'⌁', 'Ресурсы':'▱', 'История запусков':'◷',
  };
  const date = value => Number.isFinite(value) && value > 0
    ? new Intl.DateTimeFormat('ru', {hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(value)
    : missing;
  const count = value => Number.isFinite(value) ? new Intl.NumberFormat('ru').format(value) : missing;
  function getPreference() {
    try {
      const value = JSON.parse(localStorage.getItem(preferenceKey));
      return {enabled: value?.enabled === true, operational: value?.operational === true, backdrop: value?.backdrop !== false};
    } catch { return {enabled:false,operational:false,backdrop:true}; }
  }
  function findConversation(sessionId) {
    const matches = [...document.querySelectorAll('.an3WzG_root [data-conversation-content][data-conversation-region="chat"]:not([data-conversation-variant="embedded"])')]
      .filter(content => (content.dataset.conversationSession || null) === (sessionId || null));
    if (matches.length !== 1) return null;
    return matches[0];
  }
  const conversationRoot = content => content.closest('.an3WzG_root');

  function useNativeContent(enabled, sessionId) {
    const [content,setContent] = useState(null);
    useLayoutEffect(() => {
      if (!enabled) { setContent(null); return; }
      let animation = 0;
      const update = () => { animation = 0; setContent(findConversation(sessionId)); };
      const observer = new MutationObserver(() => {
        if (!animation) animation = requestAnimationFrame(update);
      });
      update();
      observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-conversation-session']});
      return () => { observer.disconnect(); if (animation) cancelAnimationFrame(animation); };
    },[enabled,sessionId]);
    return content?.isConnected && (content.dataset.conversationSession || null) === (sessionId || null) ? content : null;
  }

  function useLayout(content, view) {
    useLayoutEffect(() => {
      if (!content) return;
      const root = conversationRoot(content);
      if (!root || root.hasAttribute('data-ah-layout')) return;
      const seat = root.querySelector(':scope > [data-slot="conversation.header"]');
      const header = seat?.firstElementChild ?? [...root.children].find(node => node !== content && !node.classList.contains('ah-surface'));
      const toolbar = root.querySelector(':scope > .ah-surface > .ah-toolbar');
      const measure = () => {
        root.style.setProperty('--ah-header',`${header?.getBoundingClientRect().height ?? 0}px`);
        root.style.setProperty('--ah-toolbar-height',`${toolbar?.getBoundingClientRect().height ?? 0}px`);
      };
      measure();
      content.dataset.ahContent = '';
      root.dataset.ahLayout = view;
      const observer = new ResizeObserver(measure);
      if (header) observer.observe(header);
      if (toolbar) observer.observe(toolbar);
      return () => {
        observer.disconnect();
        delete content.dataset.ahContent;
        delete root.dataset.ahLayout;
        root.style.removeProperty('--ah-header');
        root.style.removeProperty('--ah-toolbar-height');
      };
    }, [content,view]);
  }

  const button = (text, action, attrs = {}) => h('button',{type:'button',onClick:action,...attrs},text);
  const panel = (title,children) => h('section',{className:'ah-panel'},
    h('h3',null,h('span',{className:'ah-panel-icon','aria-hidden':true},panelIcons[title]),title),children);
  const empty = (text=missing) => h('p',{className:'ah-muted'},text);
  const badge = status => h('span',{className:'ah-state', 'data-status':status},icon[status] ? `${icon[status]} ` : '',statusLabels[status] ?? missing);
  function list(rows,kind) {
    if (!rows?.length) return empty();
    return h('ul',{className:kind ? `ah-list ${kind}` : 'ah-list'},rows.map((row,i) => h('li',{key:row.id ?? `${row.title}/${i}`},
      h('span',null,row.title,row.time ? h('small',null,date(row.time)) : null),badge(row.status))));
  }
  function graph(data, selected, onSelect) {
    // The session catalogue attests direct parentage. An OpenSpec task's row
    // order does not attest an execution edge and never enters this graph.
    const agent = data.agents?.find(row => row.id === selected);
    if (!data.connected || !data.sessionId) return empty();
    return h(React.Fragment,null,h('div',{className:'ah-graph', 'aria-label':'Связи делегирования'},
      button(data.title || 'Текущий чат',() => onSelect(null),{className:'ah-node ah-root-node','aria-pressed':!agent}),
      data.agents?.length ? h('div',{className:'ah-branches'}, data.agents.map(row => button(row.title,() => onSelect(row.id),{
        key:row.id,className:'ah-node','data-status':row.status,'aria-pressed':row.id===selected,
      }))) : empty(data.agentsAvailable ? 'Субагенты ещё не запускались' : 'Сведения о связях недоступны')),
    h('div',{className:'ah-node-info'},agent
      ? h(React.Fragment,null,badge(agent.status),h('span',null,[agent.mode,agent.model].filter(Boolean).join(' · ')))
      : h('span',null,'Источник · штатный каталог субагентов DSH')));
  }

  function makeShell(ctx, preferences) {
    const {useTelemetry,operationFor} = createTelemetry(React,ctx,{separateSessionStatus});
    const WorkspacePicker = createWorkspacePicker(React,ctx);
    return function Shell() {
      const pref = useSyncExternalStore(preferences.subscribe,preferences.get);
      const data = useTelemetry(pref.enabled);
      const visibleContent = useNativeContent(pref.enabled,data.sessionId);
      const [storedView,setView] = useState('closed');
      const [selected,setSelected] = useState(null);
      const [section,setSection] = useState('overview');
      const [navigationOpen,setNavigationOpen] = useState(false);
      const regionId = useId();
      const dashboard = useRef(null);
      const opener = useRef(null);
      const restoreOpener = useRef(false);
      const focusSession = useRef(null);
      const view = pref.enabled ? storedView : 'closed';
      useLayout(visibleContent,view);
      useLayoutEffect(() => {
        preferences.mounted(Boolean(pref.enabled && visibleContent));
        return () => preferences.mounted(false);
      },[pref.enabled,visibleContent]);
      useEffect(() => { setSelected(null); },[data.sessionId]);
      useLayoutEffect(() => { if (dashboard.current) dashboard.current.scrollTop = 0; },[section]);
      useLayoutEffect(() => {
        if (view !== 'closed' || !visibleContent || !restoreOpener.current || !opener.current) return;
        restoreOpener.current = false;
        const target = opener.current;
        target.focus({preventScroll:true});
        const frame = requestAnimationFrame(() => {
          if (opener.current === target && visibleContent.contains(document.activeElement)) {
            target.focus({preventScroll:true});
          }
        });
        return () => cancelAnimationFrame(frame);
      },[view,visibleContent]);
      useEffect(() => {
        if (view !== 'overlay' || !visibleContent || !focusSession.current || visibleContent.dataset.conversationSession !== focusSession.current) return;
        const focus = () => {
          const composer = visibleContent.querySelector('[data-composer-input][contenteditable="true"]');
          if (composer) { focusSession.current = null; composer.focus({preventScroll:true}); }
          return Boolean(composer);
        };
        if (focus()) return;
        const observer = new MutationObserver(() => { if (focus()) observer.disconnect(); });
        observer.observe(visibleContent,{childList:true,subtree:true,attributes:true,attributeFilter:['contenteditable']});
        return () => observer.disconnect();
      },[visibleContent,view]);
      useEffect(() => {
        if (!visibleContent) return;
        const keyboard = event => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || view === 'closed') return;
          // Native composer and tool overlays retain their Escape handlers,
          // including the repeated Escape shortcut to stop a running turn.
          if (!event.target?.closest?.('.ah-surface') || document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')) return;
          event.preventDefault();
          if (view === 'full') setView('overlay');
          else {
            restoreOpener.current = true;
            setView('closed');
          }
        };
        document.addEventListener('keydown',keyboard);
        return () => document.removeEventListener('keydown',keyboard);
      },[visibleContent,view]);

      function chat(next) {
        if (next === 'closed') restoreOpener.current = true;
        setView(next);
        if (next !== 'closed' && view === 'closed') requestAnimationFrame(() => {
          const editable = visibleContent?.querySelector('[data-composer-input][contenteditable="true"]');
          (editable ?? visibleContent?.querySelector('button:not([disabled])'))?.focus({preventScroll:true});
        });
      }
      function closeOverview() {
        focusSession.current = null;
        restoreOpener.current = false;
        setView('closed');
        preferences.set({enabled:false});
      }
      function onChatOpen({sessionId,created}) {
        if (!created) return;
        focusSession.current = sessionId;
        setView('overlay');
      }
      function moveTab(event) {
        const index = sections.findIndex(([key]) => key === section);
        const targetIndex = {
          ArrowLeft:(index + sections.length - 1) % sections.length,
          ArrowRight:(index + 1) % sections.length,
          Home:0, End:sections.length - 1,
        }[event.key];
        if (!Number.isInteger(targetIndex)) return;
        event.preventDefault();
        setSection(sections[targetIndex][0]);
        event.currentTarget.children[targetIndex]?.focus();
      }

      if (!pref.enabled || !visibleContent) return null;
      const state = operationFor(data), [status,note] = operation[state];
      const active = data.agentsAvailable ? data.agents.filter(agent => agent.status === 'running').length : null;
      const progress = data.progress?.total > 0 ? data.progress : null;
      const percent = progress ? Math.round(100 * progress.done / progress.total) : 0;
      const full = view === 'full';
      const modes = full ? null : h('div',{className:'ah-toolbar-actions ah-modes'},
        h('label',{className:'ah-view-control'},'Вид обзора',h('select',{
          value:pref.operational ? 'operational' : 'holographic',
          onChange:event => preferences.set({operational:event.currentTarget.value === 'operational'}),
        },h('option',{value:'holographic'},'Голограмма'),h('option',{value:'operational'},'Операционный'))),
        button('Фон',() => preferences.set({backdrop:!pref.backdrop}),{'aria-pressed':pref.backdrop,disabled:pref.operational}),
        button('Обновить данные',data.refresh,{disabled:!data.connected || !data.sessionId}),
      );
      const controls = h('div',{className:'ah-toolbar-actions ah-chat-controls'},
        view === 'closed' && section !== 'overview' ? button('Открыть чат',() => chat('overlay'),{ref:opener}) : null,
        view !== 'closed' ? button('Свернуть чат',() => chat('closed')) : null,
        view !== 'closed' ? button(full ? 'Поверх обзора' : 'Полный чат',() => chat(full ? 'overlay' : 'full')) : null,
        button('Старый интерфейс',closeOverview,{className:'ah-return'}),
      );
      const tabId = key => `${regionId}-tab-${key}`;
      const tabbar = full ? null : h('div',{className:'ah-tabs',role:'tablist','aria-label':'Разделы обзора',onKeyDown:moveTab},
        sections.map(([key,text]) => button(text,() => setSection(key),{
          key,role:'tab',id:tabId(key),tabIndex:key === section ? 0 : -1,
          'aria-selected':key === section,'aria-controls':`${regionId}-panel`,
        })));
      const execution = panel('Связи исполнения',graph(data,selected,setSelected));
      const agents = panel('Агенты сессии',data.agentsAvailable && !data.agents.length ? empty('Субагенты ещё не запускались') : list(data.agents,'ah-agent-list'));
      const gates = panel('Гейты',h(React.Fragment,null,
        data.pending ? h('p',{className:'ah-approval'},'Требуется решение в чате') : null,
        list(data.gates)));
      const checks = panel('Проверки',list(data.checks));
      const runs = panel('История запусков',data.runsAvailable && !data.runs.length ? empty('Запусков проверок ещё нет') : list(data.runs));
      const surface = h('div',{className:'ah-surface', role:'region','aria-label':'Голографический обзор DSH',
        'data-state':state,'data-view':view,'data-operational':String(pref.operational),'data-backdrop':String(pref.backdrop),'data-picker-open':String(navigationOpen)},
        h('div',{className:'ah-toolbar'},
          h('div',{className:'ah-toolbar-name'},h('span',{className:'ah-eyebrow'},'РАБОЧАЯ ОБЛАСТЬ'),
            h(WorkspacePicker,{project:data.project,sessionId:data.sessionId,title:data.title,onOpenChange:setNavigationOpen,onChatOpen})),
          modes,controls,tabbar),
        full ? null : h('div',{className:'ah-dashboard',ref:dashboard,id:`${regionId}-panel`,role:'tabpanel',
          'aria-labelledby':tabId(section),tabIndex:0},
          section === 'graph' ? h('div',{className:'ah-section'},execution,agents)
            : section === 'gates' ? h('div',{className:'ah-section'},gates,checks,
              data.pending ? button('Перейти к запросу',() => chat('overlay'),{className:'ah-gate-action'}) : null)
            : section === 'history' ? h('div',{className:'ah-section'},runs)
            : h('div',{className:'ah-grid'},
            h('aside',{className:'ah-column'},
              panel('Текущий цикл',h(React.Fragment,null,h('strong',null,data.change || data.title || missing),
                h('p',{className:'ah-muted'},data.change ? 'Выбранное изменение OpenSpec' : data.sessionId ? 'Текущая сессия DSH' : missing))),
              panel('Очередь задач',list(data.tasks)),
              gates,
            ),
            h('div',{className:'ah-column ah-center'},
              h('section',{className:'ah-reactor','aria-label':'Состояние оркестратора'},
                h('div',{className:'ah-orb', 'aria-hidden':true},h('i'),h('b')),
                h('div',{className:'ah-reactor-status'},h('span',{className:'ah-eyebrow'},'ОРКЕСТРАТОР'),
                  h('strong',{role:'status',className:'ah-operation'},status),h('span',{className:'ah-muted'},note)),
                h('div',{className:'ah-reactor-count'},h('strong',null,active === null ? missing : `${active} в работе`),
                  h('span',{className:'ah-muted'},data.agentsAvailable ? `Прямых субагентов: ${data.agents.length}` : 'Каталог субагентов')),
                view === 'closed' ? h('button',{type:'button',className:'ah-open-chat',ref:opener,onClick:() => chat('overlay')},
                  data.pending ? 'Перейти к запросу' : data.unread ? 'Открыть чат · новое' : 'Открыть чат') : null),
              execution,agents,
            ),
            h('aside',{className:'ah-column'},
              panel('Прогресс цикла',h('div',{className:'ah-progress'},
                h('strong',{className:'ah-ring',style:{'--ah-pct':`${percent}%`},'aria-hidden':progress ? undefined : true},
                  h('span',null,`${percent}%`)),
                progress
                  ? h('div',null,h('strong',null,`${progress.done} из ${progress.total}`),h('small',{className:'ah-muted'},'Задачи OpenSpec'))
                  : empty())),
              checks,
              panel('Ресурсы',h('dl',{className:'ah-metrics'},
                h('dt',null,'Токены сессии'),h('dd',null,count(data.usage?.tokens)),
                h('dt',null,'Ходы'),h('dd',null,count(data.usage?.turns)),
                h('dt',null,'Квота подписки'),h('dd',null,missing),
                h('dt',null,'Стоимость API'),h('dd',null,missing))),
              runs,
            )),
          h('footer',{className:'ah-foot'},h('span',null,'Источники · сессия DSH, OpenSpec и проверки'),
            h('span',null,data.connected ? `Подключено · снимок проекта ${date(data.refreshedAt)}` : 'Нет связи с DSH')),
        ));
      const root = conversationRoot(visibleContent);
      return createPortal(surface,root);
    };
  }

  return {
    name,
    inject:['slots','sessions','uiSession','connection','uiWorkspace','workspaces',
      ...(separateSessionStatus ? ['uiSession.sessionStatus'] : [])],
    apply(ctx) {
      let pref = getPreference();
      const listeners = new Set();
      const preferences = {
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        get() { return pref; },
        mounted(visible) {
          if (Boolean(pref.mounted) === visible) return;
          pref = {...pref,mounted:visible};
          for (const listener of listeners) listener();
        },
        set(patch) {
          pref = {...pref,...patch};
          const {enabled,operational,backdrop} = pref;
          try { localStorage.setItem(preferenceKey,JSON.stringify({enabled,operational,backdrop})); } catch {}
          for (const listener of listeners) listener();
        },
      };
      ctx.effect(() => {
        const style = document.createElement('style');
        style.dataset.pluginCss = name;
        style.textContent = css;
        document.head.append(style);
        return () => style.remove();
      });
      const Shell = makeShell(ctx,preferences);
      function Toggle() {
        const value = useSyncExternalStore(preferences.subscribe,preferences.get);
        return button(value.mounted ? 'Старый интерфейс' : 'Голографический обзор',
          () => preferences.set({enabled:!value.mounted}),{className:'ah-native-toggle','aria-pressed':Boolean(value.mounted)});
      }
      for (const slot of ['sidebar.footer.action','conversation.session.header.utilities']) {
        ctx.slots.inject(slot,() => ctx.slots.register({name:slot,id:`${name}-toggle`,order:65,label:'Голографический обзор'},Toggle));
      }
      ctx.slots.inject('shell.overlay',() => ctx.slots.register({name:'shell.overlay',id:name,order:120},Shell));
    },
  };
}
