'use strict';

const byId = id => document.getElementById(id);
const tasks = [
  { id: 'analysis', name: 'Анализ', role: 'Аналитик', dependencies: [] },
  { id: 'spec', name: 'Спецификация', role: 'Архитектор', dependencies: ['analysis'] },
  { id: 'code', name: 'Реализация', role: 'Разработчик', dependencies: ['spec'] },
  { id: 'test', name: 'Тесты', role: 'Тестировщик', dependencies: ['code'] },
  { id: 'review', name: 'Ревью', role: 'Ревьюер', dependencies: ['code'] },
  { id: 'gate', name: 'Гейт', role: 'Оркестратор', dependencies: ['test', 'review'] },
];
const scenarios = {
  running: { label: 'Выполняется', detail: 'Проверки идут параллельно', statuses: ['done','done','done','running','running','pending'] },
  approval: { label: 'Требуется решение', detail: 'Уточнение критериев проверки', statuses: ['done','done','done','done','done','approval'], notice: 'Оркестратору нужно уточнение по критериям проверки. В демо решение необязательно.' },
  blocked: { label: 'Заблокировано', detail: 'Проверка контракта завершилась ошибкой', statuses: ['done','done','done','blocked','done','blocked'], notice: 'БЛОКИРОВКА · Тестировщик обнаружил нарушение контракта заполнения. Нужно исправление и повторный прогон.' },
  offline: { label: 'Нет связи', detail: 'Данные запуска недоступны', statuses: tasks.map(() => 'unknown'), notice: 'Связь с источником данных потеряна. Актуальность запуска неизвестна.' },
  done: { label: 'Завершено', detail: 'Все гейты закрыты', statuses: tasks.map(() => 'done') },
  idle: { label: 'Ожидание', detail: 'Цикл готов к запуску', statuses: tasks.map(() => 'pending') },
};
const states = {
  done: ['✓', 'Готово'], running: ['▶', 'В работе'], pending: ['○', 'Ожидание'],
  approval: ['!', 'Решение'], blocked: ['×', 'Блокировка'], unknown: ['–', 'Нет данных'],
};
const media = matchMedia('(prefers-reduced-motion: reduce)');
const chat = byId('chat');
const messages = byId('messages');
const chatTrigger = byId('open-chat');
let current = 'running';
let selected = 'test';
let chatView = 'closed';
let scrollPosition = 0;
let unread = false;
let streaming = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function statusIcon(status) {
  const icon = element('span', states[status][0], 'status-icon');
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}
function preference(key, fallback) {
  try { return localStorage.getItem(`dsh.holographic.demo.${key}`) ?? fallback; }
  catch { return fallback; }
}
function remember(key, value) {
  try { localStorage.setItem(`dsh.holographic.demo.${key}`, value); }
  catch { /* Private file previews may disable storage. */ }
}
function reflectControls() {
  const operational = document.body.classList.contains('operational');
  byId('mode').setAttribute('aria-pressed', operational);
  byId('mode').textContent = operational ? 'Голографический режим' : 'Операционный режим';
  byId('background').setAttribute('aria-pressed', !document.body.classList.contains('no-background'));
  redrawOrb();
  drawEdges();
}

function taskControl(task, status, inGraph) {
  const button = element('button', null, inGraph ? 'graph-node' : '');
  button.type = 'button';
  button.dataset.task = task.id;
  button.dataset.status = status;
  button.setAttribute('aria-label', `${task.name}, ${states[status][1]}`);
  button.append(statusIcon(status), element('span', inGraph ? ` ${task.name}` : task.name));
  button.addEventListener('click', () => choose(task.id));
  return button;
}
function renderGraph(statuses) {
  const ranks = new Map();
  const columns = [];
  for (const task of tasks) {
    const rank = Math.max(0, ...task.dependencies.map(id => ranks.get(id) + 1));
    ranks.set(task.id, rank);
    (columns[rank] ??= []).push(task);
  }
  const grid = byId('graph-grid');
  grid.replaceChildren(byId('edges'));
  const rowCount = Math.max(...columns.map(column => column.length));
  grid.style.gridTemplateColumns = `repeat(${columns.length}, minmax(0,1fr))`;
  grid.style.gridTemplateRows = `repeat(${rowCount}, minmax(39px,1fr))`;
  for (const [columnIndex, column] of columns.entries()) {
    for (const [rowIndex, task] of column.entries()) {
      const button = taskControl(task, statuses[tasks.indexOf(task)], true);
      button.style.gridColumn = columnIndex + 1;
      button.style.gridRow = column.length === 1 ? `1 / span ${rowCount}` : rowIndex + 1;
      grid.append(button);
    }
  }
  drawEdges();
}
function drawEdges() {
  const canvas = byId('edges');
  const bounds = canvas.getBoundingClientRect();
  const ctx = canvas.getContext('2d');
  if (!ctx || !bounds.width || !bounds.height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(bounds.width * scale);
  canvas.height = Math.ceil(bounds.height * scale);
  ctx.scale(scale, scale);
  const positions = new Map([...byId('graph-grid').querySelectorAll('[data-task]')].map(node => [node.dataset.task, node.getBoundingClientRect()]));
  for (const task of tasks) {
    const to = positions.get(task.id);
    for (const id of task.dependencies) {
      const from = positions.get(id);
      if (!from || !to) continue;
      const lineColor = current === 'offline' ? '#8496aa' : '#71d8ee';
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 1.5;
      if (!document.body.classList.contains('operational')) {
        ctx.shadowColor = lineColor;
        ctx.shadowBlur = 7;
      }
      const start = from.right - bounds.left;
      const end = to.left - bounds.left;
      const y1 = from.top + from.height / 2 - bounds.top;
      const y2 = to.top + to.height / 2 - bounds.top;
      const mid = (start + end) / 2;
      ctx.beginPath();
      ctx.moveTo(start, y1);
      ctx.bezierCurveTo(mid, y1, mid, y2, end, y2);
      ctx.stroke();
    }
  }
}
function choose(id) {
  selected = id;
  const task = tasks.find(item => item.id === id);
  const status = scenarios[current].statuses[tasks.indexOf(task)];
  for (const button of document.querySelectorAll('button[data-task]')) button.setAttribute('aria-pressed', button.dataset.task === id);
  const dependencies = task.dependencies.map(dep => tasks.find(item => item.id === dep).name).join(', ');
  byId('graph-detail').replaceChildren(element('strong', task.name), element('span', `${task.role} · ${states[status][1]}`), element('span', dependencies ? `После: ${dependencies}` : 'Начальная задача'));
}
function rows(target, items) {
  target.replaceChildren(...items.map(([label, status]) => {
    const row = element('li');
    row.dataset.status = status;
    const name = element('span');
    name.append(statusIcon(status), document.createTextNode(` ${label}`));
    row.append(name, element('span', states[status][1]));
    return row;
  }));
}
function renderScenario() {
  const { label, detail, statuses, notice } = scenarios[current];
  const hasData = current !== 'offline';
  const count = Object.fromEntries(Object.keys(states).map(status => [status, statuses.filter(value => value === status).length]));
  const percent = Math.round(count.done / tasks.length * 100);
  byId('reactor').dataset.state = current;
  chat.dataset.state = current;
  byId('core-state').textContent = label;
  byId('core-detail').textContent = detail;
  byId('cycle-state').textContent = label;
  byId('cycle-count').textContent = hasData ? `${count.done} из ${tasks.length} задач` : 'Актуальность неизвестна';
  byId('cycle-bar').style.width = `${hasData ? percent : 0}%`;
  byId('progress-ring').style.setProperty('--progress', `${hasData ? percent : 0}%`);
  byId('progress-value').textContent = hasData ? `${percent}%` : '—';
  byId('progress-label').textContent = hasData ? `${count.done} из ${tasks.length}` : 'Нет данных';
  byId('agent-count').textContent = hasData ? `${count.running} в работе` : 'Нет данных';
  byId('agent-total').textContent = hasData ? `Создано агентов: ${current === 'idle' ? 0 : 3}` : 'Актуальность неизвестна';
  byId('run-state').textContent = label;
  byId('footer-state').textContent = `${label} · Демо`;
  byId('queue').replaceChildren(...tasks.map((task, index) => taskControl(task, statuses[index], false)));
  renderGraph(statuses);
  choose(selected);
  rows(byId('gate-list'), [['Контракт проекта', statuses[0]], ['Статический анализ', statuses[3]], ['Независимое ревью', statuses[4]], ['Допуск к завершению', statuses[5]]]);
  rows(byId('checks'), [['Контракт заполнения', statuses[3]], ['Ревью изменений', statuses[4]]]);
  byId('agents').replaceChildren(...tasks.slice(2, 5).map((task, index) => {
    const card = element('div', null, 'agent');
    const status = statuses[index + 2];
    card.dataset.status = status;
    const title = element('strong');
    title.append(statusIcon(status), document.createTextNode(` ${task.role}`));
    card.append(title, element('small', states[status][1]));
    return card;
  }));
  const noticeNode = byId('chat-notice');
  noticeNode.hidden = !notice;
  noticeNode.textContent = notice ?? '';
  updateIndicator();
  redrawOrb();
}

function updateIndicator() {
  const indicator = byId('chat-indicator');
  const requiresDecision = current === 'approval' || current === 'blocked';
  indicator.hidden = !requiresDecision && !unread;
  indicator.textContent = requiresDecision ? '· !' : '· новое';
  indicator.setAttribute('aria-label', requiresDecision ? scenarios[current].label : 'Есть новое сообщение');
}
function setChat(view) {
  if (chatView !== 'closed') scrollPosition = messages.scrollTop;
  chatView = view;
  chat.dataset.view = view;
  chat.hidden = view === 'closed';
  byId('dashboard').inert = view === 'full';
  chatTrigger.setAttribute('aria-expanded', view !== 'closed');
  const expand = byId('expand-chat');
  const label = view === 'full' ? 'Вернуть поверх обзора' : 'На весь экран';
  expand.setAttribute('aria-label', label);
  expand.title = label;
  expand.textContent = view === 'full' ? '↙' : '↗';
  if (view === 'closed') chatTrigger.focus({ preventScroll: true });
  else {
    unread = false;
    const focusTarget = document.activeElement === expand ? expand : byId('draft');
    focusTarget.focus({ preventScroll: true });
    messages.scrollTop = scrollPosition;
  }
  updateIndicator();
}
function addMessage(author, text, own = false) {
  const article = element('article', null, own ? 'message user' : 'message');
  const body = element('p', text);
  article.append(element('p', author, 'message-author'), body);
  messages.append(article);
  return body;
}
byId('composer').addEventListener('submit', event => {
  event.preventDefault();
  const input = byId('draft');
  const text = input.value.trim();
  if (!text || streaming) return;
  streaming = true;
  byId('send').disabled = true;
  addMessage('Вы', text, true);
  input.value = '';
  const body = addMessage('Оркестратор · Демо', '');
  const chunks = ['Учебный ответ ', 'продолжает поступать, ', 'пока окно чата свёрнуто. ', 'Граф и статусы относятся к сценарию демо.'];
  messages.scrollTop = messages.scrollHeight;
  const timer = setInterval(() => {
    const pinned = !chat.hidden && messages.scrollHeight - messages.clientHeight - messages.scrollTop < 12;
    body.textContent += chunks.shift();
    if (pinned) messages.scrollTop = messages.scrollHeight;
    if (chunks.length) return;
    clearInterval(timer);
    streaming = false;
    byId('send').disabled = false;
    if (chat.hidden) unread = true;
    updateIndicator();
  }, 390);
});

// Draw the same globe in motion and in its static state. The state and labels also work without canvas.
const globe = byId('orb');
const points = Array.from({ length: 112 }, (_, i) => {
  const y = 1 - (2 * (i + .5) / 112);
  const radius = Math.sqrt(1 - y ** 2);
  const angle = i * 2.39996323;
  return { x: radius * Math.cos(angle), y, z: radius * Math.sin(angle) };
});
const connections = points.flatMap((a, i) => points.slice(i + 1).flatMap((b, j) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z) < .39 ? [[i, i+j+1]] : []));
let orbFrame = 0;
let lastFrame = 0;
function orbPaint(time, active) {
  const ctx = globe.getContext('2d');
  if (!ctx) return;
  const colors = { running: '70,212,255', idle: '101,194,230', approval: '255,194,105', blocked: '255,112,131', offline: '155,177,200', done: '98,241,173' };
  const rgb = colors[current];
  const cx = 260, cy = 183, radius = 134;
  ctx.clearRect(0, 0, globe.width, globe.height);
  const gradient = ctx.createRadialGradient(cx-34, cy-42, 5, cx, cy, radius);
  gradient.addColorStop(0, 'rgba(3,21,43,.9)');
  gradient.addColorStop(.75, `rgba(${rgb},.08)`);
  gradient.addColorStop(1, `rgba(${rgb},.44)`);
  ctx.fillStyle = gradient;
  ctx.strokeStyle = `rgba(${rgb},.82)`;
  ctx.lineWidth = 2.6;
  ctx.shadowColor = `rgb(${rgb})`;
  ctx.shadowBlur = active ? 29 : 0;
  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
  ctx.shadowBlur = 0;
  const theta = .4 + (active ? time / 6200 : 0);
  const projected = points.map(({x,y,z}) => ({x: cx + radius * (x*Math.cos(theta)-z*Math.sin(theta)), y: cy + radius*y, z: x*Math.sin(theta)+z*Math.cos(theta)}));
  for (const [i,j] of connections) {
    const a = projected[i], b = projected[j];
    const strength = (a.z + b.z) / 2;
    if (strength < -.18) continue;
    ctx.strokeStyle = `rgba(${rgb},${.21 + .39*strength})`;
    ctx.lineWidth = 1 + strength * .9;
    ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y); ctx.stroke();
  }
  for (const p of projected) {
    if (p.z < .05) continue;
    ctx.fillStyle = `rgba(${rgb},${.38 + p.z*.5})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, 1.2+p.z*1.4, 0, 2*Math.PI); ctx.fill();
  }
  ctx.save();
  ctx.translate(cx, cy + 23); ctx.rotate(-.25);
  ctx.strokeStyle = `rgba(${rgb},.72)`; ctx.lineWidth = 1.8;
  ctx.shadowColor = `rgb(${rgb})`; ctx.shadowBlur = active ? 16 : 0;
  ctx.beginPath(); ctx.ellipse(0, 0, 194, 40, 0, .1, Math.PI + .22); ctx.stroke();
  if (active) {
    ctx.fillStyle = '#d1fbff';
    ctx.beginPath(); ctx.arc(Math.cos(theta * 2) * 194, Math.sin(theta * 2) * 40, 4, 0, 2*Math.PI); ctx.fill();
  }
  ctx.restore();
}
function redrawOrb() {
  if (orbFrame) cancelAnimationFrame(orbFrame);
  orbFrame = 0;
  const active = !media.matches && !document.hidden && !document.body.classList.contains('operational') && current === 'running';
  orbPaint(performance.now(), active);
  if (!active) return;
  function frame(time) {
    if (time - lastFrame > 32) { orbPaint(time, true); lastFrame = time; }
    orbFrame = requestAnimationFrame(frame);
  }
  orbFrame = requestAnimationFrame(frame);
}

byId('scenario').addEventListener('change', event => { current = event.target.value; renderScenario(); });
const demoProjects = [
  {title:'Бизнес-логика',chats:['Проверка заполнения договора','Ревью расчёта']},
  {title:'Стенд проверок',chats:['Сценарии QA','Разбор результатов']},
];
const projectDialog = byId('project-dialog');
function openDemoChat(project, title) {
  byId('project-title').textContent = project.title;
  byId('project-picker').title = title;
  document.querySelector('.chat-header .muted').textContent = `${title} · Демо`;
  projectDialog.close();
}
function pickDemoProject(index) {
  const project = demoProjects[index];
  byId('demo-projects').replaceChildren(...demoProjects.map((row,i) => {
    const item = element('button',row.title);
    item.setAttribute('aria-pressed',i === index);
    item.onclick = () => pickDemoProject(i);
    return item;
  }));
  byId('demo-chats').replaceChildren(...project.chats.map(title => {
    const item = element('button',title);
    item.onclick = () => openDemoChat(project, title);
    return item;
  }));
  byId('demo-new-chat').onclick = () => {
    const number = project.chats.filter(title => title.startsWith('Новая сессия')).length + 1;
    const title = `Новая сессия ${number}`;
    project.chats.push(title);
    openDemoChat(project,title);
  };
}
byId('project-picker').onclick = () => {
  pickDemoProject(Math.max(0,demoProjects.findIndex(row => row.title === byId('project-title').textContent)));
  projectDialog.showModal();
};
byId('project-dialog-close').onclick = () => projectDialog.close();
projectDialog.addEventListener('close',() => byId('project-picker').focus({preventScroll:true}));
byId('mode').addEventListener('click', () => { remember('operational', String(document.body.classList.toggle('operational'))); reflectControls(); });
byId('background').addEventListener('click', () => { remember('no-background', String(document.body.classList.toggle('no-background'))); reflectControls(); });
chatTrigger.addEventListener('click', () => setChat(chatView === 'closed' ? 'overlay' : 'closed'));
byId('close-chat').addEventListener('click', () => setChat('closed'));
byId('expand-chat').addEventListener('click', () => setChat(chatView === 'full' ? 'overlay' : 'full'));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || projectDialog.open || chatView === 'closed') return;
  event.preventDefault();
  setChat(chatView === 'full' ? 'overlay' : 'closed');
});
media.addEventListener('change', redrawOrb);
document.addEventListener('visibilitychange', redrawOrb);
new ResizeObserver(drawEdges).observe(byId('graph-grid'));
document.body.classList.toggle('operational', preference('operational', 'false') === 'true');
document.body.classList.toggle('no-background', preference('no-background', 'false') === 'true');
reflectControls();
renderScenario();
