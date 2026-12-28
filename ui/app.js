'use strict';
const $ = id => document.getElementById(id);
class RequestError extends Error {
  constructor({message,kind,uncertain}) {
    super(message);
    this.kind=kind;
    this.uncertain=uncertain;
  }
  toString() {return this.message;}
}

// 只把当前会话实际发出的 Redis 请求用于更新状态，忽略切换、断开前的旧响应。
async function call(name,args={}) {
  const node=args.profile && profiles.get(args.profile);
  const tracked=node?.hasSession && (args.db!==undefined || ['databases','counts','server_metrics'].includes(name));
  const version=node?.version;
  let failure;
  try {
    return await window.__TAURI__.core.invoke(name,args);
  } catch(error) {
    failure=error?.kind ? new RequestError(error) : error;
    throw failure;
  } finally {
    if(tracked && node.version===version && node.hasSession && !node.busy) {
      if(failure?.kind==='auth' || failure?.kind==='transport') node.issue=failure;
      else if(!failure || failure.kind==='permission') node.issue=null;
      if(name==='server_metrics') node.metricsIssue=failure;
      if(metricsSession?.node===node) {
        updateConnectionStatus(node,true);
        if(node.issue) displayMetrics();
      }
    }
  }
}
const say = (message,complete=false) => {
  const status=$('status');
  status.classList.toggle('complete',complete);
  status.title=status.textContent=String(message);
};
const appearance = $('appearance');
const systemDark = matchMedia('(prefers-color-scheme: dark)');
let preferredTheme = localStorage.getItem('appearance') || 'auto';
// 跟随系统时即时响应 macOS 外观变化，手动选择优先。
function applyAppearance() {
  const theme = preferredTheme === 'auto' ? (systemDark.matches ? 'dark' : 'light') : preferredTheme;
  document.documentElement.dataset.theme = theme;
  const dark=theme==='dark';
  appearance.querySelector('use').setAttribute('href',dark?'#icon-moon':'#icon-sun');
  appearance.title=dark?'切换到浅色模式':'切换到暗色模式';
  appearance.setAttribute('aria-label',appearance.title);
}
function updateWindowAppearance() {
  applyAppearance();
  call('set_appearance',{theme:preferredTheme==='auto' ? null : preferredTheme}).catch(say);
}
appearance.onclick = () => {
  preferredTheme=document.documentElement.dataset.theme==='dark'?'light':'dark';
  localStorage.setItem('appearance',preferredTheme);
  updateWindowAppearance();
};
systemDark.addEventListener('change',applyAppearance);
updateWindowAppearance();
const sidebar = $('sidebar'), splitter = $('splitter');
const savedWidth = localStorage.getItem('sidebarWidth');
if(savedWidth) sidebar.style.width = savedWidth;
// 使用整条分隔线捕获指针，拖出侧栏后仍可连续调整。
splitter.onpointerdown = event => {
  if(event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  const startX = event.clientX, startWidth = sidebar.offsetWidth;
  splitter.setPointerCapture(event.pointerId);
  splitter.classList.add('dragging');
  splitter.onpointermove = move => {
    if(move.pointerId === event.pointerId) sidebar.style.width = Math.max(160, startWidth + move.clientX - startX) + 'px';
  };
};
function rememberSidebarWidth() {
  sidebar.style.width = sidebar.offsetWidth + 'px';
  localStorage.setItem('sidebarWidth',sidebar.style.width);
}
splitter.onlostpointercapture = () => {
  splitter.onpointermove = null;
  splitter.classList.remove('dragging');
  rememberSidebarWidth();
};
splitter.onkeydown = event => {
  if(event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  sidebar.style.width = sidebar.offsetWidth + (event.key === 'ArrowRight' ? 16 : -16) + 'px';
  rememberSidebarWidth();
};
const sidebarObserver = new ResizeObserver(() => {
  document.documentElement.style.setProperty('--rail',sidebar.offsetWidth+'px');
  splitter.setAttribute('aria-valuenow',sidebar.offsetWidth);
  splitter.setAttribute('aria-valuemin',160);
  splitter.setAttribute('aria-valuemax',Math.min(Math.floor(sidebar.parentElement.clientWidth * .6), sidebar.parentElement.clientWidth-420));
});
sidebarObserver.observe(sidebar);
sidebarObserver.observe(sidebar.parentElement);
const element = (tag, value) => {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
};
const compactWindow=matchMedia('(max-width: 1000px)');
let rowHeight=compactWindow.matches?24:27;
compactWindow.addEventListener('change',()=>{
  rowHeight=compactWindow.matches?24:27;
  render();
});
const profiles = new Map();
const histories = new Map();
const root = node('root', '', null);
root.open = true;
let activeDb = null;
let selected = null;
let valueKey = null;
let valueVersion = 0;
let nextValue = '0';
let renderPending = false;
let loadingKeyTypes = false;
const countedTypes = new Set(['list','set','hash','zset']);
let currentMenu = null;
let editingProfile = null;
let savingProfile = false;
let pendingDeletion = null;
let deleting = false;
const textDecoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});

let metricsSession = null;
let metricsTimer;
const metricIds = ['metricCpu','metricOps','metricMemory','metricKeys','metricClients'];
function displayMetrics(values=[]) {
  metricIds.forEach((id,i)=>{$(id).textContent=values[i] ?? '—';});
  $('clientCount').textContent=$('metricClients').textContent;
}
function formatMemory(bytes) {
  if(bytes==null) return null;
  const units=['B','KiB','MiB','GiB','TiB','PiB'];
  let unit=0;
  while(bytes>=1024 && unit<units.length-1) { bytes/=1024; unit++; }
  return bytes.toLocaleString(undefined,{maximumFractionDigits:1})+' '+units[unit];
}
function scheduleMetrics() {
  clearTimeout(metricsTimer);
  const seconds=Number($('metricsInterval').value);
  if(metricsSession?.node.issue?.kind==='auth' || metricsSession?.node.metricsIssue?.kind==='permission') return;
  if(metricsSession && !metricsSession.busy && !document.hidden && seconds>0)
    metricsTimer=setTimeout(fetchMetrics,seconds*1000);
}
async function fetchMetrics() {
  clearTimeout(metricsTimer);
  const session=metricsSession;
  if(!session || session.busy || document.hidden) return;
  session.busy=true;
  $('metricsRefresh').disabled=true;
  try {
    const data=await call('server_metrics',{profile:session.profile});
    if(session!==metricsSession) return;
    const time=performance.now(), previous=session.previous;
    let cpu=null;
    // 用同一 Redis 进程的两次采样计算核占用率；首次和重启后的首个样本留空。
    if(previous && data.runId && previous.id===data.runId && data.cpuSeconds!=null &&
       previous.cpu!=null && data.cpuSeconds>=previous.cpu && time>previous.time) {
      cpu=((data.cpuSeconds-previous.cpu)*100000/(time-previous.time)).toFixed(2)+'%';
    }
    session.previous={id:data.runId,cpu:data.cpuSeconds,time};
    displayMetrics([cpu,data.opsPerSecond==null?null:data.opsPerSecond.toLocaleString()+'/s',
      formatMemory(data.usedMemory),data.totalKeys?.toLocaleString(),data.connectedClients?.toLocaleString()]);
    $('metricsRefresh').title='立即刷新连接指标';
  } catch(error) {
    if(session!==metricsSession) return;
    displayMetrics();
    session.previous=null;
    $('metricsRefresh').title='指标读取失败：'+String(error);
  } finally {
    if(session===metricsSession) {
      session.busy=false;
      $('metricsRefresh').disabled=false;
      scheduleMetrics();
    }
  }
}
function showMetricsPanel(open) {
  $('metricsPanel').hidden=!open;
  $('metricsToggle').setAttribute('aria-expanded',open);
}
$('metricsToggle').onclick=()=>showMetricsPanel($('metricsPanel').hidden);
document.addEventListener('pointerdown',event=>{
  if(!$('metricsPanel').hidden && !event.target.closest('#metrics')) showMetricsPanel(false);
});

function transportHint(tls) {
  return tls?'TLS 加密，校验服务器证书和主机名。':'明文 TCP，密码和数据均未加密。';
}
function showTransport(element,tls) {
  element.classList.toggle('tls',tls);
  element.textContent=transportHint(tls);
}

function updateConnectionStatus(node,connected) {
  const dot=$('connectionDot'), notice=$('connectionNotice');
  const issue=node.issue;
  const metric=connected && node.metricsIssue;
  const label=issue ? (issue.kind==='auth'?'认证失败':connected?'连接中断':'连接失败') :
    metric ? (metric.kind==='permission'?'无指标权限':'指标不可用') : '';
  dot.classList.toggle('offline',!connected || !!issue);
  dot.title=label || (connected?'已连接':'未连接');
  notice.hidden=!label;
  notice.textContent=label;
  notice.title=String(issue || metric || '');
  notice.classList.toggle('error',!!issue);
}

// 树的键盘焦点可以移到别的连接，当前详情、指标和搜索必须指向同一来源。
function syncContext() {
  let owner=valueKey ? activeDb : selected;
  while(owner && owner.kind!=='profile' && owner.kind!=='db') owner=owner.parent;
  const db=owner?.kind==='db'?owner:null;
  const node=db?db.parent:owner;
  const connected=node?.metricsReady && !node.busy && node.hasSession;
  const profile=connected?node.profile.id:null;
  const available=node?.open && node.children.length ? node : null;
  keySearch.select(available,available ? db : null);
  // 收起连接时搜索不可用，空白页的入口跟随左侧搜索框切换。
  if ($('startGuide').hidden !== !!available) {
    $('startGuide').hidden = !!available;
    $('browseGuide').hidden = !available;
  }
  $('location').hidden=!node;
  $('browseAll').hidden=!activeDb || activeDb!==db || (!db.partial && db.pattern==='*');
  if(node) {
    $('location').dataset.color=node.color;
    updateConnectionStatus(node,connected);
    const tls=node.profile.tls, transport=$('transport');
    const mode=tls?'TLS':'明文 TCP';
    if(transport.textContent!==mode) {
      transport.textContent=mode;
      transport.title=transportHint(tls);
      transport.classList.toggle('tls',tls);
    }
    $('currentDb').hidden=!db;
    const label=db ? db.name+(db.note?' · '+db.note:'') : '';
    if($('connectionName').textContent!==node.name) {
      $('connectionName').title=$('connectionName').textContent=node.name;
      $('metricsName').textContent=node.name;
    }
    if($('databaseName').textContent!==label) $('databaseName').title=$('databaseName').textContent=label;
  }
  if((metricsSession?.profile ?? null)===profile) return;
  clearTimeout(metricsTimer);
  metricsSession=profile ? {profile,node,previous:null,busy:false} : null;
  showMetricsPanel(false);
  $('metrics').hidden=!profile;
  $('metricsRefresh').title='立即刷新连接指标';
  displayMetrics();
  if(profile && node.issue?.kind!=='auth') void fetchMetrics();
}
$('metricsRefresh').onclick=fetchMetrics;
$('metricsInterval').onchange=scheduleMetrics;
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) clearTimeout(metricsTimer);
  else if(Number($('metricsInterval').value)>0) void fetchMetrics();
});

function node(kind, name, parent) {
  return {kind, name, parent, open:false, children:[], groups:new Map(), size:1};
}
// size 只统计已展开的可见行，视口以外的节点不创建 DOM。
function grow(start, delta) {
  for (let n = start; n && n.open; n = n.parent) n.size += delta;
}
function append(parent, child) {
  parent.children.push(child);
  grow(parent, child.size);
}
function toggle(n, open) {
  if (n.open === open) return;
  const expandedSize = open ? 1 + n.children.reduce((v,c) => v+c.size, 0) : 1;
  grow(n.parent, expandedSize-n.size);
  n.size = expandedSize;
  n.open = open;
}
function clearChildren(n) {
  grow(n, 1-n.size);
  n.children = [];
  n.groups.clear();
}
// 类型仅随可见 key 批量读取。滚动或切库期间只保留一个在途请求，结束后重新取当前视口。
async function loadVisibleTypes(db, nodes) {
  if(!db || loadingKeyTypes || nodes.length===0) return;
  loadingKeyTypes=true;
  const epoch=db.epoch;
  try {
    const types=await call('key_types',{profile:db.profile.id,db:db.db,keys:nodes.map(n=>n.hex)});
    if(activeDb===db && db.epoch===epoch) {
      const missing=[];
      nodes.forEach((n,i)=>{
        if(db.seen.get(n.hex)!==n || n===valueKey) return;
        if(types[i]==='none') missing.push(n.hex);
        else {n.redisType=types[i]; n.typeError='';}
      });
      if(missing.length) forgetMissing(db,missing);
    }
  } catch(e) {
    if(activeDb===db && db.epoch===epoch) {
      // 失败结果同样属于本次扫描，禁止渲染循环反复请求同一批 key。
      for(const n of nodes) {n.redisType=''; n.typeError=String(e);}
    }
  } finally {
    loadingKeyTypes=false;
    render();
  }
}
// 仅为当前打开的集合取总数；翻页复用该结果，切换或刷新后丢弃旧响应。
async function showKeySize(db,n,kind,version,label) {
  try {
    const size=await call('key_size',{profile:db.profile.id,db:db.db,key:n.hex,kind});
    if(version===valueVersion) label.textContent=size.toLocaleString()+' 项';
  } catch(error) {
    if(version===valueVersion) {
      label.textContent='数量未知';
      label.title=String(error);
    }
  }
}
// 同一个节点在可见范围内复用行和按钮，扫描进度与类型更新不会打断按下到松开之间的点击。
function createTreeRow(n,depth) {
  const row=element('div','');
  row.treeNode=n;
  row.className='row';
  row.setAttribute('role','treeitem');
  row.setAttribute('aria-level',depth+1);
  row.dataset.kind=n.kind;
  row.style.setProperty('--depth',depth);
  const mark=element('span','');
  mark.className=n.kind==='key'?'key-type':'mark';
  row.append(mark);
  if(n.kind!=='key') row.append(lucideIcon(n.kind==='profile'?'server':n.kind==='db'?'db':'folder'));
  const name=element('span',n.name || '(空)');
  name.className='name';
  // 任务号、日期等常在键名末尾，缩窄时优先省略中段。
  if(n.kind==='key' && n.name.length>12) {
    const suffix=n.name.match(/.{8}$/su)?.[0];
    if(suffix) {
      name.classList.add('middle-cut');
      name.replaceChildren(element('span',n.name.slice(0,-suffix.length)),element('span',suffix));
    }
  }
  row.append(name);
  row.title=n.full ?? n.name;
  if(n.kind==='db') {
    const note=element('span','');
    note.className='db-note';
    row.append(note,element('small',''));
  }
  // 保留高频操作，删除与清空只能从带文字的菜单进入。
  const controls=element('span','');
  controls.className='row-actions';
  function inline(icon,label,run) {
    const button=element('button','');
    button.className='icon';
    button.append(lucideIcon(icon));
    button.title=label;
    button.setAttribute('aria-label',label);
    button.onclick=ev=>{ev.stopPropagation();run(ev);};
    controls.append(button);
  }
  if(n.kind==='key'||n.kind==='group') {
    inline('copy',n.kind==='key'?'复制完整键名':'复制分组路径',
      ()=>copy(n.kind==='key'?n.full:n.full+activeDb.profile.separator+'*'));
  }
  if(n.kind==='db') inline('add','新增键',()=>openMutation('create',n));
  if(n.kind!=='profile') inline('refresh',{db:'刷新数据库',group:'刷新分组',key:'刷新值'}[n.kind],()=>refresh(n));
  inline('dots','更多操作',ev=>menuAt(ev,n));
  row.append(controls);
  return row;
}

function updateTreeRow(row,index) {
  const n=row.treeNode,mark=row.firstElementChild;
  const top=index*rowHeight+'px';
  if(row.style.top!==top) row.style.top=top;
  if(row.getAttribute('aria-selected')!==String(n===selected)) row.setAttribute('aria-selected',n===selected);
  if(n.kind==='key') {
    const type=n.redisType || '';
    if(mark.dataset.type!==type) {
      mark.dataset.type=type;
      mark.textContent=type?type.toUpperCase():'·';
    }
    if(mark.title!==(n.typeError || type)) mark.title=n.typeError || type;
    return;
  }
  if(row.getAttribute('aria-expanded')!==String(n.open)) {
    row.setAttribute('aria-expanded',n.open);
    mark.replaceChildren(lucideIcon(n.open?'more':'chevron-right'));
    if(n.kind==='group') mark.nextElementSibling.querySelector('use').setAttribute('href',n.open?'#icon-openfolder':'#icon-folder');
  }
  if(n.kind==='profile') {
    if(row.dataset.color!==n.color) row.dataset.color=n.color;
    if(row.title!==n.name) {
      row.title=n.name;
      row.querySelector('.name').textContent=n.name;
    }
  } else if(n.kind==='db') {
    const note=row.querySelector('.db-note'), count=row.querySelector('small');
    if(note.hidden!==!n.note) note.hidden=!n.note;
    if(note.textContent!==n.note) note.title=note.textContent=n.note;
    if(count.hidden!==(n.count==null)) count.hidden=n.count==null;
    const label=n.count?.toLocaleString() ?? '';
    if(count.textContent!==label) count.textContent=label;
  }
}
function render() {
  syncContext();
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    renderPending = false;
    const view = $('viewport'), space = $('space');
    space.style.height = (root.size-1)*rowHeight+'px';
    const first = Math.max(0, Math.floor(view.scrollTop/rowHeight)-3);
    const end = first + Math.ceil(view.clientHeight/rowHeight)+7;
    const previous=new Map(Array.from(space.children,row=>[row.treeNode,row]));
    const rows=[],missingTypes=[];
    const viewportTop=view.scrollTop-space.offsetTop;
    const viewportBottom=viewportTop+view.clientHeight;
    function draw(parent, index, depth) {
      const flat = parent.size === 1 + parent.children.length;
      const skip = flat ? Math.min(parent.children.length,Math.max(0,first-index)) : 0;
      index += skip;
      for (let i = skip; i < parent.children.length && index < end; i++) {
        const n = parent.children[i];
        if (index+n.size <= first) { index += n.size; continue; }
        if (index >= first) {
          const row=previous.get(n) ?? createTreeRow(n,depth);
          previous.delete(n);
          updateTreeRow(row,index);
          rows.push(row);
          if(n.kind==='key' && n.redisType===undefined && n!==valueKey && missingTypes.length<64) {
            const top=index*rowHeight;
            if(top<viewportBottom && top+rowHeight>viewportTop) missingTypes.push(n);
          }
        }
        if (n.open) draw(n,index+1,depth+1);
        index += n.size;
      }
    }
    draw(root,0,0);
    for(const row of previous.values()) row.remove();
    // 仅补入新行和移动排序发生变化的行，保持键盘顺序与视觉顺序一致。
    rows.forEach((row,i)=>{
      if(space.children[i]!==row) space.insertBefore(row,space.children[i] ?? null);
    });
    void loadVisibleTypes(activeDb,missingTypes);
  });
}
function inTree(n, ancestor) {
  for (;n;n=n.parent) if(n===ancestor) return true;
  return false;
}
function resetValue() {
  valueVersion++;
  valueKey = null;
  pageBusy = false;
  valueRows = [];
  valueRawRows = [];
  valueDeferred = [];
  valueRowsSeen.clear();
  valueKind='';
  preview.reset();
  $('empty').hidden = false;
  document.querySelector('article').hidden = true;
}
function stopDb() {
  if(activeDb) {
    activeDb.epoch++;
    activeDb.cancelSort?.();
    toggle(activeDb,false);
    clearChildren(activeDb);
    activeDb.seen = null;
    activeDb.changes = activeDb.dirty = activeDb.pendingReveal = null;
    activeDb.scanning = false;
  }
  activeDb=null;
  resetValue();
  say('');
}
async function loadProfiles() {
  for(const p of await call('profiles')) {
    if(profiles.has(p.id)) continue;
    const n = node('profile',p.name,root);
    n.profile=p;
    n.color=localStorage.getItem('profile-color:'+p.id) || '';
    n.version=0;
    profiles.set(p.id,n);
    // 搜索历史只读取当前应用中这个连接的本地记录。
    histories.set(p.id,JSON.parse(localStorage.getItem('filters-'+p.id) || '[]'));
    append(root,n);
  }
  document.body.classList.toggle('welcome',profiles.size===0);
  render();
}
let passwordTarget=null;
async function connectTemporary(n) {
  const {id,host,port,tls,username}=n.profile;
  const dialog=$('passwordDialog'), input=$('sessionPassword');
  const submitting=passwordTarget===n;
  n.busy=true;
  if(submitting) {
    $('passwordError').textContent='';
    $('cancelPassword').disabled=$('connectPassword').disabled=input.disabled=true;
  }
  render();
  try {
    // 首次打开时先用后端已有的临时密码，断开后才需要再次输入。
    const pending=call('connect_temporary',{profile:id,host,port,tls,username,password:submitting?input.value:null});
    if(submitting) input.value='';
    if(await pending) {
      if(submitting) dialog.close();
      return true;
    }
    if(selected===n && !document.querySelector('dialog[open]')) {
      passwordTarget=n;
      showTransport($('sessionTransport'),tls);
      $('passwordTarget').textContent=n.name+'\n'+(username?username+'@':'')+host+':'+port;
      $('passwordError').textContent='';
      dialog.showModal();
    }
  } catch(e) {
    if(submitting) $('passwordError').textContent=String(e);
    else say(e);
  } finally {
    n.pendingPassword=false;
    n.busy=false;
    if(submitting) {
      $('cancelPassword').disabled=$('connectPassword').disabled=input.disabled=false;
      if(dialog.open) input.focus();
    }
    render();
  }
  return false;
}
$('passwordForm').onsubmit=ev=>{
  ev.preventDefault();
  void openProfile(passwordTarget);
};
$('cancelPassword').onclick=()=>$('passwordDialog').close();
$('passwordDialog').oncancel=ev=>{if(passwordTarget?.busy) ev.preventDefault();};
$('passwordDialog').onclose=()=>{
  passwordTarget=null;
  $('passwordForm').reset();
};
async function openProfile(n) {
  if(n.busy) return;
  if(n.profile.prompt_password && !n.hasSession && !await connectTemporary(n)) return;
  const version = ++n.version;
  n.hasSession=true;
  n.metricsReady=false;
  n.issue=n.metricsIssue=null;
  toggle(n,true);
  render();
  say('正在读取数据库列表…');
  const profile = n.profile.id;
  const [limit,counts] = await Promise.allSettled([call('databases',{profile}),call('counts',{profile})]);
  if (n.version!==version || !n.open) return;
  n.metricsReady=limit.status==='fulfilled' || counts.status==='fulfilled';
  const totals = new Map(counts.status==='fulfilled'?counts.value:[]);
  const ids = new Set(totals.keys());
  if(limit.status==='fulfilled') for(let i=0;i<limit.value;i++) ids.add(i);
  if(!ids.size && counts.status==='fulfilled') ids.add(0);
  for(const db of [...ids].sort((a,b)=>a-b)) {
    const d = node('db','db'+db,n);
    Object.assign(d,{profile:n.profile,db,epoch:0,countRevision:0,count:counts.status==='fulfilled'?(totals.get(db)||0):undefined});
    d.note=localStorage.getItem(dbNoteKey(d)) || '';
    append(n,d);
  }
  const errors=[limit,counts].filter(x=>x.status==='rejected').map(x=>String(x.reason));
  if(inTree(selected,n)) say(errors.length ? [...new Set(errors)].join(' · ') : n.profile.name+' · '+ids.size+' 个数据库');
  render();
}
function keyText(hex) {
  const bytes = Uint8Array.from(hex.match(/../g)||[],x=>parseInt(x,16));
  try { return textDecoder.decode(bytes); }
  catch { return '0x'+hex; }
}
async function sortKeyGroups(db,epoch) {
  const dirty=db.dirty;
  let start=performance.now();
  for(const parent of dirty) {
    dirty.delete(parent);
    const rows=parent.children;
    if(rows.length>directSortLimit) {
      const order=await sortLargeList(db,rows);
      if(db.epoch!==epoch) return;
      // 排序期间本组发生增删时会重新进入 dirty，跳过旧下标。
      if(!dirty.has(parent)) applyOrder(rows,order);
      start=performance.now();
    } else {
      rows.sort(compareNodes);
      // 多个小分组也不能持续占用一整帧。
      if(performance.now()-start>6) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(db.epoch!==epoch) return;
        start=performance.now();
      }
    }
  }
}
function insertNode(parent,child,changedParents) {
  if(changedParents) {
    append(parent,child);
    changedParents.add(parent);
    return;
  }
  // 扫描完成后的单键写入只在同级有序列表中二分定位。
  let start=0,end=parent.children.length;
  while(start<end) {
    const mid=Math.floor((start+end)/2);
    if(compareNodes(parent.children[mid],child)<0) start=mid+1;
    else end=mid;
  }
  parent.children.splice(start,0,child);
  grow(parent,child.size);
}
function indexKey(db,hex,changedParents) {
  if(db.seen.has(hex)) return db.seen.get(hex);
  const full=keyText(hex), sep=db.profile.separator;
  const parts=sep?full.split(sep):[full];
  let parent=db;
  for(const part of parts.slice(0,-1)) {
    let branch=parent.groups.get(part);
    if(!branch) {
      branch=node('group',part,parent);
      branch.full=parent===db ? part : parent.full+sep+part;
      branch.open=db.expanded.has(branch.full);
      parent.groups.set(part,branch);
      insertNode(parent,branch,changedParents);
    }
    parent=branch;
  }
  const leaf=node('key',parts[parts.length-1],parent);
  leaf.full=full;
  leaf.hex=hex;
  db.seen.set(hex,leaf);
  insertNode(parent,leaf,changedParents);
  return leaf;
}
function removeIndexedKey(db,hex) {
  let item=db.seen.get(hex);
  if(!item) return;
  db.seen.delete(hex);
  if(valueKey===item) resetValue();
  // 只回收已空的上级分组，其他分组的展开状态与滚动位置不动。
  while(item!==db) {
    const parent=item.parent;
    if(selected===item) selected=parent;
    if(currentMenu===item) hideMenu();
    if(item.kind==='group') {
      parent.groups.delete(item.name);
      db.expanded.delete(item.full);
    }
    parent.children.splice(parent.children.indexOf(item),1);
    if(db.cancelSort) db.dirty.add(parent);
    grow(parent,-item.size);
    if(parent.children.length) break;
    item=parent;
  }
}

// 刷新时复用匹配条件。精确名和普通前缀直接比较原始字节的十六进制编码。
function keyMatcher(pattern) {
  const prefix=pattern.endsWith('*'), text=prefix?pattern.slice(0,-1):pattern;
  if(!/[*?[\\]/.test(text)) {
    const literal=toHex(text);
    return prefix ? hex=>hex.startsWith(literal) : hex=>hex===literal;
  }
  const glob=encoder.encode(pattern);
  return hex=>matchGlob(glob,hex);
}
// Redis 通配符按字节匹配，问号不能按一个汉字计算。
function matchGlob(glob,hex) {
  const key=Uint8Array.from(hex.match(/../g)||[],x=>parseInt(x,16));
  let p=0,k=0,star=-1,restart=0;
  while(k<key.length) {
    const ch=glob[p++];
    if(ch===42) {star=p;restart=k;continue;} // *
    let matched;
    if(ch===91) { // [abc]、[^abc] 和 [a-z]
      const invert=glob[p]===94;
      if(invert) p++;
      let hit=false;
      while(p<glob.length && glob[p]!==93) {
        let left=glob[p++];
        if(left===92 && p<glob.length) left=glob[p++];
        else if(glob[p]===45 && p+1<glob.length) {
          const right=glob[p+1];
          p+=2;
          if(key[k]>=Math.min(left,right) && key[k]<=Math.max(left,right)) hit=true;
          continue;
        }
        if(key[k]===left) hit=true;
      }
      if(p<glob.length) p++;
      matched=invert!==hit;
    } else {
      matched=ch===63 || key[k]===(ch===92 && p<glob.length ? glob[p++] : ch);
    }
    if(matched) k++;
    else if(star!==-1) {p=star;k=++restart;}
    else return false;
  }
  while(glob[p]===42) p++;
  return p===glob.length;
}

function filterChoices(connection) {
  $('history').replaceChildren(...histories.get(connection.profile.id).map(x=>element('option',x)));
}
const keySearch=createKeySearch();

// 首批小页尽早出结果，按本次往返耗时调节后续批量。每个扫描独立维护游标。
async function* scanKeys(db,pattern) {
  let cursor='0',count=128;
  do {
    const start=performance.now();
    const batch=await call('scan',{profile:db.profile.id,db:db.db,cursor,pattern,count});
    const elapsed=performance.now()-start;
    if(elapsed<32) count=Math.min(count*2,1024);
    else if(elapsed>100) count=Math.max(count/2,128);
    cursor=batch[0];
    yield batch;
  } while(cursor!=='0');
}

function beginDb(db,pattern,expanded,partial=false) {
  stopDb();
  activeDb=db;
  selected=db;
  Object.assign(db,{pattern,matches:keyMatcher(pattern),expanded,seen:new Map(),partial,scanning:!partial,pendingReveal:null,
    changes:partial?null:new Map(),dirty:partial?null:new Set()});
  toggle(db,true);
  return ++db.epoch;
}
function focusLeaf(db,leaf) {
  for(let parent=leaf.parent;parent!==db;parent=parent.parent) {
    toggle(parent,true);
    db.expanded.add(parent.full);
  }
  selected=leaf;
  if(db.dirty) db.pendingReveal=leaf;
  void readKey(leaf);
  render();
  requestAnimationFrame(()=>{if(selected===leaf) reveal(leaf);});
}
// 搜索结果已有原始键名。跨库时只构建命中路径，完整目录由“浏览全部”显式触发。
function openSearchHit(db,hex) {
  if(db!==activeDb || !db.matches(hex)) {
    beginDb(db,'*',new Set(),true);
  }
  const leaf=indexKey(db,hex,db.dirty);
  focusLeaf(db,leaf);
  if(db.partial) say('已定位 '+db.seen.size.toLocaleString()+' 个键');
}
$('browseAll').onclick=()=>openDb(activeDb,true,'*');

async function openDb(db,refresh=false,pattern=db.pattern || db.profile.pattern || '*') {
  const preserve=refresh && activeDb===db;
  const scroll=preserve ? $('viewport').scrollTop : null;
  const selectedHex=preserve ? valueKey?.hex : null;
  const savedFormat=preview.format();
  const epoch=beginDb(db,pattern,preserve?db.expanded:new Set());
  render();
  let firstBatch=true;
  say(db.name+' · 正在扫描…');
  try {
    for await(const [cursor,keys] of scanKeys(db,pattern)) {
      if(db.epoch!==epoch) return;
      for(const hex of keys) {
        // 在途页可能包含刚删除或更名的旧键，已完成的写入优先。
        if(db.changes.has(hex)) continue;
        const leaf=indexKey(db,hex,db.dirty);
        if(selectedHex===hex && selected===db) {
          selected=leaf;
          void readKey(leaf,false,savedFormat);
        }
      }
      if(firstBatch || cursor==='0') {
        await sortKeyGroups(db,epoch);
        if(db.epoch!==epoch) return;
      }
      firstBatch=false;
      if(cursor==='0') {
        // 整库刷新也更新已有搜索结果。过滤视图只核对过滤范围，不能把匹配数当作库总数。
        if(refresh) keySearch.changed(db,[],db.seen.keys(),'');
        if(pattern==='*') {
          db.countRevision++;
          db.count=db.seen.size;
        } else if(refresh) refreshCount(db);
      }
      const total=db.seen.size.toLocaleString()+(pattern==='*'?' 个键':' 个匹配键');
      say((cursor==='0'?'扫描完成':'扫描中')+' · '+total,cursor==='0');
      render();
    }
    const hit=db.pendingReveal;
    if(hit || scroll!==null) requestAnimationFrame(()=>{
      if(db.epoch!==epoch) return;
      if(hit && selected===hit) reveal(hit);
      else if(scroll!==null && (selected===db || selected?.hex===selectedHex)) $('viewport').scrollTop=scroll;
    });
  } catch(e) {
    if(db.epoch===epoch) {
      await sortKeyGroups(db,epoch);
      if(db.epoch!==epoch) return;
      say(e);
      render();
    }
  } finally {
    if(db.epoch===epoch) {
      db.scanning=false;
      db.changes=db.dirty=db.pendingReveal=null;
    }
  }
}
let valueRowsSeen = new Set();
let valueRows = [];
let valueRawRows = [];
let valueDeferred = [];
const maxValueBytes=8*1024*1024;
let valueKind = '';
let valueHasMore = false;
let pageBusy = false;
const encoder = new TextEncoder();
const hexPairs = Array.from({length:256}, (_,i) => i.toString(16).padStart(2,'0'));

// 仅识别 Python 字典和列表中的数据字面量。逐个读取词元，字符串内的标点和关键字不参与转换。
function pythonJsonTokens(source) {
  const token = /[ \t\r\n]*('(?:[^'\\\r\n]|\\[^\r\n])*'|"(?:[^"\\\r\n]|\\[^\r\n])*"|(True|False|None|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|[{}\[\],:])[ \t\r\n]*/y;
  const literals = {True:'true', False:'false', None:'null'};
  const escapes = {"'":"'", '"':'"', '\\':'\\', a:'\x07', b:'\b', f:'\f', n:'\n', r:'\r', t:'\t', v:'\v'};
  function unescapeChar(_, code) {
    if (code in escapes) return escapes[code];
    if (/^[0-7]/.test(code)) return String.fromCodePoint(parseInt(code, 8));
    if (code.length > 1) return String.fromCodePoint(parseInt(code.slice(1), 16));
    throw new SyntaxError('不支持的 Python 转义');
  }

  const tokens = [];
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match) throw new SyntaxError('无效的 Python 字面量');
    let text = match[1];
    const next = source[token.lastIndex];
    if (text[0] === "'" || text[0] === '"') {
      const value = text.slice(1,-1).replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|[\s\S])/g, unescapeChar);
      text = JSON.stringify(value);
    } else if (match[2]) {
      text = literals[text] ?? text;
      // JSON 的对象键只能是字符串，数值型的值仍保留原始精度。
      if (next === ':') text = JSON.stringify(text);
    } else if (text === ',' && (next === '}' || next === ']') && !['{','['].includes(tokens[tokens.length-1])) {
      continue; // Python 容器允许最后一项后面有逗号。
    }
    tokens.push(text);
  }
  // 复用 JSON 语法校验，保留词元间隔，避免把两个相邻数字拼成一个值。
  JSON.parse(tokens.join(' '));
  return tokens;
}

// 标准 JSON 只调整空白，数字、键顺序、重复字段和字符串转义保持原样。
function prettyJson(source) {
  let tokens;
  try {
    JSON.parse(source);
    tokens = source.match(/"(?:\\[\s\S]|[^"\\])*"|[\[\]{},:]|[^\s\[\]{},:"]+/g);
  } catch (error) {
    if (!/^\s*[\[{]/.test(source)) throw error;
    tokens = pythonJsonTokens(source);
  }
  const output = [];
  let depth = 0;
  let indentation=0;
  const line = () => {
    // 极深的容器会让缩进体积远超原文，超出预算时由预览区展示原文。
    indentation+=depth*2;
    if(indentation>maxValueBytes) throw new RangeError('缩进过多');
    return '\n' + '  '.repeat(depth);
  };
  for (let i=0; i<tokens.length; i++) {
    const t=tokens[i];
    if(t==='{' || t==='[') {
      output.push(t);
      depth++;
      if(tokens[i+1]!=='}' && tokens[i+1]!==']') output.push(line());
    } else if(t==='}' || t===']') {
      depth--;
      if(tokens[i-1]!=='{' && tokens[i-1]!=='[') output.push(line());
      output.push(t);
    } else if(t===',') output.push(',',line());
    else output.push(t===':' ? ': ' : t);
  }
  return output.join('');
}

const preview=createValuePreview();
const article=$('values').closest('article');
const previewSplitter=$('previewSplitter');

// 预览面板随窗口高度收缩。拖动或使用方向键都保留至少两行集合数据。
function resizePreview(height) {
  const maximum=article.clientHeight-article.querySelector('.detail-head').offsetHeight-
    article.querySelector('.list-head').offsetHeight-62;
  const next=Math.max(116,Math.min(maximum,height));
  article.style.setProperty('--preview-height',next+'px');
}
previewSplitter.onpointerdown=event=>{
  if(event.button!==0 || !event.isPrimary) return;
  event.preventDefault();
  const origin=event.clientY, height=$('previewPanel').offsetHeight;
  previewSplitter.setPointerCapture(event.pointerId);
  previewSplitter.onpointermove=move=>resizePreview(height+origin-move.clientY);
};
previewSplitter.onlostpointercapture=()=>{previewSplitter.onpointermove=null;};
previewSplitter.onkeydown=event=>{
  if(!['ArrowUp','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  resizePreview($('previewPanel').offsetHeight+(event.key==='ArrowUp'?16:-16));
};
function ttlText(ttl) {
  if(ttl===-1) return '永不过期';
  const units=[[86400,'天'],[3600,'小时'],[60,'分'],[1,'秒']];
  const parts=[];
  for(const [seconds,label] of units) {
    const n=Math.floor(ttl/seconds);
    if(n>0) parts.push(n+' '+label);
    ttl%=seconds;
  }
  return parts.join(' ') || '0 秒';
}

async function readKey(n, continuation=false, restoredFormat) {
  if(continuation && pageBusy) return;
  const db=activeDb;
  if(!db) return;
  if(!continuation) {
    preview.reset(restoredFormat ?? (valueKey===n ? preview.format() : undefined));
    valueVersion++;
    valueKey=n;
    valueRowsSeen=new Set();
    valueRows=[];
    valueRawRows=[];
    valueDeferred=[];
    valueKind='';
    valueHasMore=false;
    nextValue='0';
    article.dataset.kind='';
    $('addEntry').hidden=true;
    $('key').textContent=n.full || '(空键)';
    $('key').title=$('key').textContent+' · 双击重命名';
    $('key').ondblclick=()=>openMutation('rename',db,n);
    $('detailType').hidden=$('detailTtl').hidden=true;
    $('detailSize').textContent='正在读取…';
    $('detailSize').removeAttribute('title');
    $('empty').hidden=true;
    article.hidden=false;
  }
  const version=valueVersion;
  pageBusy=true;
  $('more').disabled=true;
  $('more').hidden=!continuation;
  try {
    const result=await call('inspect',{profile:db.profile.id,db:db.db,key:n.hex,cursor:nextValue});
    if(version!==valueVersion) return;
    if(result===null) {
      forgetMissing(db,[n.hex]);
      say('该键已删除或过期');
      return;
    }
    if(continuation && valueKind!==result.kind) {
      $('more').hidden=true;
      $('formatNote').textContent='值的类型已变化，请刷新值。';
      return;
    }
    if(n.redisType!==result.kind) {
      n.redisType=result.kind;
      render();
    }
    article.dataset.kind=valueKind=result.kind;
    valueHasMore=result.more;
    if(!continuation) {
      const badge=$('detailType');
      badge.textContent=result.kind.toUpperCase();
      badge.hidden=false;
      badge.dataset.type=result.kind;
      $('detailSize').textContent='';
      if(countedTypes.has(result.kind)) {
        $('addEntry').querySelector('span').textContent={list:'追加元素',hash:'添加字段',set:'添加成员',zset:'添加成员'}[result.kind];
        $('addEntry').title=$('addEntry').querySelector('span').textContent;
        $('addEntry').hidden=false;
        void showKeySize(db,n,result.kind,version,$('detailSize'));
      }
    }
    const ttl=$('detailTtl');
    ttl.hidden=false;
    ttl.querySelector('span').textContent='TTL '+ttlText(result.ttl);
    ttl.title=(result.ttl===-1?'永不过期':result.ttl+' 秒')+' · 修改过期时间';
    ttl.onclick=()=>openTtlEditor(db,n,result.ttl);
    for(const [i,cells] of result.rows.entries()) {
      const raw=result.rawRows[i];
      const deferred=result.deferred[i];
      if(result.kind==='hash'||result.kind==='set') {
        const identity=deferred?.identity ?? raw[0];
        if(valueRowsSeen.has(identity)) continue;
        valueRowsSeen.add(identity);
      }
      valueRows.push(cells);
      valueRawRows.push(raw);
      valueDeferred.push(deferred);
    }
    if(valueKind==='string') {
      const bytes=valueRawRows.reduce((size,row)=>size+row[0].length/2,0);
      $('detailSize').textContent=(valueHasMore?'已读取 ':'')+bytes.toLocaleString()+' 字节';
    }
    $('loadedCount').textContent=valueKind==='string'?'':'已加载 '+valueRows.length.toLocaleString()+' 项';
    nextValue=result.next;
    const limited=valueKind==='string' && stringAtLimit();
    $('more').hidden=!result.more || limited;
    article.classList.toggle('partial-string',valueKind==='string' && result.more && !limited);
    preview.render();
  } catch(e) {
    if(version===valueVersion) {
      if(continuation) $('formatNote').textContent=String(e);
      else $('detailSize').textContent=String(e);
    }
  } finally {
    if(version===valueVersion) {pageBusy=false; $('more').disabled=false;}
  }
}
function stringAtLimit() {
  // GETRANGE 每页最多读取 64 KiB，UTF-8 字符可能跨页。
  return valueHasMore && valueRawRows.reduce((n,row)=>n+row[0].length/2,0)>=maxValueBytes-3;
}
// 超时或断流时 Redis 可能已经执行了写入。锁住本次提交，保留输入供用户核对。
function writeError(error,output) {
  if(!error.uncertain) {
    output.textContent=String(error);
    return false;
  }
  output.textContent='写入结果未确认，可能已生效。请关闭此对话框并刷新核对，避免重复提交。'+String(error);
  return true;
}

// 弹窗始终保存打开时的连接、DB 和原始 key；取消不发送请求。
let ttlTarget=null;
let savingTtl=false;
function openTtlEditor(db,key,seconds) {
  if(savingTtl || $('ttlDialog').open) return;
  ttlTarget={db,key};
  $('ttlTarget').textContent=db.profile.name+' / '+db.name+' / '+(key.full||'(空 key)');
  $('ttlSeconds').value=String(seconds);
  $('ttlError').textContent='';
  $('saveTtl').disabled=false;
  $('ttlDialog').showModal();
  $('ttlSeconds').select();
}
$('cancelTtl').onclick=()=>$('ttlDialog').close();
$('ttlDialog').addEventListener('cancel',ev=>{if(savingTtl) ev.preventDefault();});
$('ttlDialog').addEventListener('keydown',ev=>{if(ev.metaKey) ev.stopPropagation();});
$('ttlDialog').addEventListener('close',()=>{ttlTarget=null;});
$('ttlForm').onsubmit=async ev=>{
  ev.preventDefault();
  if(!ttlTarget || savingTtl || $('saveTtl').disabled) return;
  const input=$('ttlSeconds').value.trim();
  const seconds=Number(input);
  if(!/^(?:-1|[0-9]+)$/.test(input) || !Number.isSafeInteger(seconds) || (seconds!==-1 && seconds<=0)) {
    $('ttlError').textContent='请输入正整数秒数，或输入 -1 取消过期。';
    $('ttlSeconds').focus();
    return;
  }
  const {db,key}=ttlTarget;
  let uncertain=false;
  savingTtl=true;
  $('cancelTtl').disabled=$('saveTtl').disabled=true;
  $('ttlError').textContent='';
  try {
    await call('set_ttl',{profile:db.profile.id,db:db.db,key:key.hex,seconds});
    $('ttlDialog').close();
    if(activeDb===db && valueKey===key) void readKey(key);
  } catch(e) { uncertain=writeError(e,$('ttlError')); }
  finally {savingTtl=false;$('cancelTtl').disabled=false;$('saveTtl').disabled=uncertain;}
};
function closeProfile(n) {
  n.version++;
  if(inTree(selected,n)) {
    selected=n;
    say('');
  }
  if(inTree(currentMenu,n)) hideMenu();
  if(inTree(activeDb,n)) {
    stopDb();
  }
  toggle(n,false);
  clearChildren(n);
}
// 收起只改变树；断开同时关闭后端为这个连接保存的会话。
function refreshConnection(n) {
  if(n.busy) return;
  selected=n;
  if(activeDb && activeDb.parent!==n) stopDb();
  closeProfile(n);
  return openProfile(n);
}
async function disconnectProfile(n) {
  if(n.busy) return;
  closeProfile(n);
  n.busy=true;
  render();
  try {
    await call('disconnect',{profile:n.profile.id});
    say(n.pendingPassword?'已清除 '+n.name+' 的临时密码':n.name+' 已断开');
    n.hasSession=n.pendingPassword=false;
    n.issue=n.metricsIssue=null;
  } catch(e) {say(e);}
  finally {n.busy=false;render();}
}
function connectionActions(n) {
  return [
    {icon:'refresh',title:'刷新连接',run:()=>refreshConnection(n),disabled:!!n.busy},
    {icon:'disconnect',title:n.pendingPassword?'清除临时密码':'断开连接',run:()=>disconnectProfile(n),
      disabled:!!n.busy||(!n.hasSession && !n.pendingPassword)},
    {icon:'edit',title:'编辑连接',run:()=>profileDialog(n),disabled:!!n.busy},
    {icon:'delete',title:'删除连接',run:()=>confirmDeletion(n),disabled:!!n.busy},
  ];
}
async function activate(n) {
  selected=n;
  switch(n.kind) {
    case 'profile':
      if(n.open) closeProfile(n);
      else {
        if(activeDb && activeDb.parent!==n) stopDb();
        await openProfile(n);
      }
      break;
    case 'db':
      if(n===activeDb) stopDb(); else await openDb(n);
      break;
    case 'group':
      toggle(n,!n.open);
      if(n.open) activeDb.expanded.add(n.full); else activeDb.expanded.delete(n.full);
      break;
    case 'key':
      await readKey(n);
      break;
  }
  render();
}
function refresh(n) {
  if(n?.kind==='profile') return refreshConnection(n);
  if(n?.kind==='db') return openDb(n,n===activeDb);
  if(n?.kind==='group') return refreshGroup(n);
  if(n?.kind==='key') {
    selected=n;
    render();
    return readKey(n);
  }
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // WKWebView 未提供剪贴板权限时，保留系统复制操作。
    const temp=document.createElement('textarea');
    temp.value=text;
    document.body.append(temp);
    temp.select();
    const copied=document.execCommand('copy');
    temp.remove();
    if(!copied) say('复制失败');
  }
}
// 备注仅保存在本机，使用连接 ID 和 DB 编号区分同名数据库。
function dbNotePrefix(profileId) { return 'db-note:'+profileId+':'; }
function dbNoteKey(db) { return dbNotePrefix(db.profile.id)+db.db; }
let noteTarget=null;
function openDbNote(db) {
  noteTarget=db;
  $('dbNoteTarget').textContent=db.profile.name+' / '+db.name;
  $('dbNoteInput').value=db.note;
  $('dbNoteDialog').showModal();
  $('dbNoteInput').select();
}
$('cancelDbNote').onclick=()=>$('dbNoteDialog').close();
$('dbNoteForm').onsubmit=ev=>{
  ev.preventDefault();
  const note=$('dbNoteInput').value.trim();
  if(note) localStorage.setItem(dbNoteKey(noteTarget),note);
  else localStorage.removeItem(dbNoteKey(noteTarget));
  noteTarget.note=note;
  keySearch.noteChanged(noteTarget);
  $('dbNoteDialog').close();
  render();
};
const menu=$('menu');
let menuAnchor;
function hideMenu() {
  menu.hidden=true;
  currentMenu=null;
  menu.replaceChildren();
}
function showMenu(n,anchor,items,point) {
  currentMenu=n;
  menuAnchor=anchor;
  menu.replaceChildren();
  for(const {icon,title,run,disabled} of items) {
    const item=element('button',title);
    item.setAttribute('role','menuitem');
    item.disabled=!!disabled;
    item.prepend(lucideIcon(icon));
    if(icon==='delete') item.className='destructive';
    item.onclick=()=>{hideMenu();run();};
    menu.append(item);
  }
  const box=anchor.getBoundingClientRect();
  menu.hidden=false;
  const x=point ? point.clientX : box.right-menu.offsetWidth;
  const y=point ? point.clientY : box.bottom+4;
  menu.style.left=Math.max(4,Math.min(x,innerWidth-menu.offsetWidth-4))+'px';
  menu.style.top=Math.max(4,Math.min(y,innerHeight-menu.offsetHeight-4))+'px';
  menu.querySelector('button:enabled')?.focus({preventScroll:true});
}
function menuAt(ev,n) {
  ev.preventDefault();
  selected=n;
  render();
  let items;
  if(n.kind==='key') {
    items=[
      {icon:'refresh',title:'刷新值',run:()=>refresh(n)},
      {icon:'copy',title:'复制完整键名',run:()=>copy(n.full)},
      {icon:'edit',title:'重命名键…',run:()=>openMutation('rename',activeDb,n)},
      {icon:'delete',title:'删除键…',run:()=>confirmDeletion(n)}
    ];
    if(n!==valueKey) items.unshift({icon:'view',title:'查看值',run:()=>activate(n)});
  } else if(n.kind==='group') {
    const prefix=n.full+activeDb.profile.separator;
    items=[
      {icon:'refresh',title:'刷新分组',run:()=>refreshGroup(n)},
      {icon:'copy',title:'复制分组路径',run:()=>copy(prefix+'*')},
      {icon:'filter',title:'按此分组过滤',run:()=>openDb(activeDb,true,escapeGlob(prefix)+'*')}
    ];
  } else if(n.kind==='db') {
    items=[
      {icon:'add',title:'新增键…',run:()=>openMutation('create',n)},
      {icon:'edit',title:'编辑备注…',run:()=>openDbNote(n)},
      {icon:'refresh',title:'刷新数据库',run:()=>refresh(n)},
      {icon:'delete',title:'清空 '+n.name+'…',run:()=>confirmDeletion(n)}
    ];
  } else items=connectionActions(n);
  showMenu(n,ev.currentTarget,items,ev.type==='contextmenu' ? ev : null);
}
function openValueMenu(button,index) {
  const key=valueKey, db=activeDb;
  const what={list:'元素',hash:'字段',set:'成员',zset:'成员',string:'键'}[valueKind];
  showMenu(key,button,[
    {icon:'copy',title:'复制值',disabled:$('copyValue').disabled,run:()=>$('copyValue').click()},
    {icon:'edit',title:'编辑值…',disabled:$('editValue').disabled,run:()=>openMutation('edit',db,key,index)},
    {icon:'delete',title:'删除'+what+'…',run:()=>valueKind==='string'?confirmDeletion(key):openMutation('delete',db,key,index)}
  ]);
}
$('keyMenu').onclick=event=>menuAt(event,valueKey);
menu.onkeydown=event=>{
  const buttons=[...menu.querySelectorAll('button:enabled')];
  const index=buttons.indexOf(document.activeElement);
  if(event.key==='ArrowDown' || event.key==='ArrowUp') {
    event.preventDefault();
    buttons[(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
  } else if(event.key==='Escape' || event.key==='Tab') {
    event.preventDefault();
    hideMenu();
    (menuAnchor.isConnected?menuAnchor:$('viewport')).focus({preventScroll:true});
  }
};
// 分组刷新只替换此分组下的键；保留同一数据库中其他已展开的分组。
async function refreshGroup(group) {
  const db=activeDb;
  if(!db || db.scanning) {say('请等当前数据库扫描完成再刷新分组');return;}
  const epoch=db.epoch;
  const prefix=group.full+db.profile.separator;
  const pattern=db.pattern==='*'?escapeGlob(prefix)+'*':db.pattern;
  const found=new Set();
  db.scanning=true;
  db.changes=new Map();
  say('正在刷新 '+group.full+'…');
  try {
    for await(const [,keys] of scanKeys(db,pattern)) {
      if(db.epoch!==epoch) return;
      for(const hex of keys) if(keyText(hex).startsWith(prefix)) found.add(hex);
    }
    if(group.parent.groups.get(group.name)!==group) return;
    for(const [hex,exists] of db.changes) {
      if(!exists) found.delete(hex);
      else if(keyText(hex).startsWith(prefix)) found.add(hex);
    }
    // 刷新期间用户可能已打开某个命中项；仅移除确实消失的键，不接管新的详情或焦点。
    const pending=[group], removed=[];
    while(pending.length) {
      const current=pending.pop();
      for(const child of current.children) {
        if(child.kind==='group') pending.push(child);
        else if(!found.has(child.hex)) removed.push(child.hex);
        else if(child!==valueKey) child.redisType=undefined;
      }
    }
    db.dirty=new Set();
    for(const hex of found) indexKey(db,hex,db.dirty);
    for(const hex of removed) removeIndexedKey(db,hex);
    keySearch.changed(db,removed,found,prefix);
    // 过滤或跨库定位时，已加载的键只是子集，库总数必须取自实例。
    const counts=updateDbCount(db);
    render();
    await sortKeyGroups(db,epoch);
    if(db.epoch!==epoch) return;
    db.dirty=null;
    const warning=await counts;
    if(db.epoch!==epoch) return;
    say(group.full+' · '+found.size.toLocaleString()+' 个匹配键'+warning);
    render();
    const hit=db.pendingReveal;
    if(hit) requestAnimationFrame(()=>{if(db.epoch===epoch && selected===hit) reveal(hit);});
  } catch(e) {if(db.epoch===epoch) say(e);}
  finally {
    if(db.epoch===epoch) {
      db.scanning=false;
      db.changes=db.dirty=db.pendingReveal=null;
    }
  }
}
function escapeGlob(s) { return Array.from(s, c=>['*','?','[',']','\\'].includes(c)?'\\'+c:c).join(''); }
function move(n,down) {
  if(!n) return root.children[0];
  if(down && n.open && n.children.length) return n.children[0];
  let cur=n;
  while(cur.parent) {
    const siblings=cur.parent.children;
    const i=siblings.indexOf(cur);
    if(down && i+1<siblings.length) return siblings[i+1];
    if(!down) {
      if(i===0) return cur.parent===root?n:cur.parent;
      let previous=siblings[i-1];
      while(previous.open && previous.children.length) previous=previous.children[previous.children.length-1];
      return previous;
    }
    cur=cur.parent;
  }
  return n;
}
function reveal(n) {
  if(!n) return;
  let i=-1;
  for(let c=n;c.parent;c=c.parent) {
    i++;
    const p=c.parent;
    const pos=p.children.indexOf(c);
    if(p.size===1+p.children.length) i+=pos;
    else for(let j=0;j<pos;j++) i+=p.children[j].size;
  }
  const view=$('viewport'), y=i*rowHeight;
  if(y<view.scrollTop) view.scrollTop=y;
  else if(y+rowHeight>view.scrollTop+view.clientHeight) view.scrollTop=y+rowHeight-view.clientHeight;
}
$('viewport').addEventListener('scroll',render,{passive:true});
new ResizeObserver(render).observe($('viewport'));
$('viewport').onclick=ev=>{
  const n=ev.target.closest('.row')?.treeNode;
  if(n) {activate(n); render();}
};
$('viewport').oncontextmenu=ev=>{
  const n=ev.target.closest('.row')?.treeNode;
  if(n) menuAt(ev,n);
};
document.addEventListener('pointerdown',ev=>{if(currentMenu && !$('menu').contains(ev.target)) hideMenu();});
$('viewport').onkeydown=ev=>{
  if(ev.metaKey||ev.ctrlKey||ev.target.closest('button')) return;
  const n=selected;
  if(ev.key==='ArrowDown'||ev.key==='ArrowUp') selected=move(n,ev.key==='ArrowDown');
  else if(ev.key==='ArrowLeft' && n) {
    if(n.open) activate(n);
    else if(n.parent!==root) selected=n.parent;
  } else if(ev.key==='ArrowRight' && n) {
    if(!n.open && n.kind!=='key') activate(n);
    else if(n.open && n.children.length) selected=n.children[0];
  } else if(ev.key==='Enter' && n) activate(n);
  else return;
  ev.preventDefault();
  reveal(selected);
  render();
};
document.addEventListener('keydown',ev=>{
  if(ev.key==='Escape') {hideMenu();showMetricsPanel(false);}
  if(!ev.metaKey || document.querySelector('dialog[open]') || currentMenu) return;
  if(ev.key.toLowerCase()==='f' && !$('pattern').disabled) {ev.preventDefault();$('pattern').focus();$('pattern').select();}
  if(ev.key.toLowerCase()==='r') {
    ev.preventDefault();
    refresh($('viewport').contains(document.activeElement) ? selected : valueKey ?? selected);
  }
  if(ev.key.toLowerCase()==='c' && selected?.kind==='key' && document.activeElement===$('viewport')) {
    ev.preventDefault();copy(selected.full);
  }
});
$('copy').onclick=()=>valueKey && copy(valueKey.full);
$('reloadValue').onclick=()=>valueKey && refresh(valueKey);
$('more').onclick=()=>valueKey && readKey(valueKey,true);
function lucideIcon(icon) {
  const svg=$('actionIcon').content.cloneNode(true);
  svg.querySelector('use').setAttribute('href','#icon-'+icon);
  return svg;
}
function confirmDeletion(n) {
  if(deleting || $('deleteDialog').open) return;
  let db=n;
  while(db && db.kind!=='db') db=db.parent;
  const profile=db ? db.parent : n;
  pendingDeletion={node:n,db,profile};
  const title=n.kind==='profile'?'删除连接':n.kind==='db'?'清空 '+db.name:'删除 key';
  const message=n.kind==='profile'
    ? '将从本机删除此连接的配置、已保存的密码、数据库备注和搜索历史。Redis 数据保持原样。'
    : n.kind==='db'?'将删除整个数据库中的所有 key，包括当前过滤条件以外的 key。':'将从此数据库删除下面的完整 key。';
  $('deleteTitle').textContent=title;
  $('deleteMessage').textContent=message;
  const details=$('deleteTarget');
  details.replaceChildren();
  function detail(label,value) {
    details.append(element('dt',label),element('dd',value));
  }
  detail('连接',profile.name);
  detail('地址',profile.profile.host+':'+profile.profile.port);
  if(db) detail('数据库',db.name);
  if(n.kind==='key') {
    detail('完整 key',n.full || '(空 key)');
    if(n.full.startsWith('0x') || /[\u0000-\u001f\u007f]/.test(n.full)) detail('原始字节',n.hex);
  }
  const confirmButton=$('confirmDelete');
  confirmButton.disabled=false;
  confirmButton.textContent=title;
  $('deleteError').textContent='';
  $('deleteDialog').showModal();
  $('cancelDelete').focus();
}
// TYPE 或详情读取确认键已消失后，同时移除目录和命中项，避免旧扫描页把键加回来。
function forgetMissing(db,keys) {
  keySearch.changed(db,keys);
  for(const hex of keys) {
    db.changes?.set(hex,false);
    removeIndexedKey(db,hex);
  }
  refreshCount(db);
  render();
}
function refreshCount(db) {
  const epoch=db.epoch;
  void updateDbCount(db).then(warning=>{
    if(db.epoch!==epoch) return;
    if(warning) say('已刷新'+warning);
    render();
  });
}
// 写入成功后只维护相关路径。树、在途扫描和搜索结果共用本次变更。
function applyKeyChange(db,removedHex,addedHex) {
  keySearch.changed(db,removedHex===null?[]:[removedHex],addedHex===null?[]:[addedHex]);
  if(activeDb!==db) {
    if(addedHex!==null) openSearchHit(db,addedHex);
  } else {
    if(removedHex!==null) {
      db.changes?.set(removedHex,false);
      removeIndexedKey(db,removedHex);
    }
    if(addedHex!==null && db.matches(addedHex)) {
      db.changes?.set(addedHex,true);
      focusLeaf(db,indexKey(db,addedHex,db.dirty));
    }
  }
  // 重命名不影响总量。新增或删除只取一次库统计，不重新读取所有键。
  if(removedHex===null || addedHex===null) {
    const version=db.parent.version;
    void updateDbCount(db).then(warning=>{
      render();
      if(warning && db.parent.version===version) say('已写入'+warning);
    });
  }
  render();
}
function clearDbView(db) {
  keySearch.clearDb(db);
  db.countRevision++;
  db.count=0;
  if(activeDb!==db) return;
  db.epoch++;
  db.cancelSort?.();
  db.scanning=db.partial=false;
  db.changes=db.dirty=db.pendingReveal=null;
  db.seen.clear();
  db.expanded.clear();
  clearChildren(db);
  selected=db;
  resetValue();
}
// 只更新发起查询的连接和当前批次的库计数。
async function updateDbCount(db) {
  const profile=db.parent, expectedVersion=profile.version;
  const revision=++db.countRevision;
  try {
    const totals=await call('counts',{profile:profile.profile.id});
    if(profile.version===expectedVersion && db.countRevision===revision) db.count=new Map(totals).get(db.db) ?? 0;
  } catch(e) {
    if(profile.version===expectedVersion && db.countRevision===revision) {
      db.count=undefined;
      return '；读取 DB 数量失败：'+String(e);
    }
  }
  return '';
}
async function performDeletion() {
  if(!pendingDeletion || deleting || $('confirmDelete').disabled) return;
  deleting=true;
  $('cancelDelete').disabled=$('confirmDelete').disabled=true;
  const {node:n,db,profile}=pendingDeletion;
  const id=profile.profile.id;
  let status, uncertain=false;
  try {
    if(n.kind==='profile') {
      await call('delete_profile',{profile:id});
      closeProfile(profile);
      if(selected===profile) selected=null;
      root.children.splice(root.children.indexOf(profile),1);
      grow(root,-1);
      profiles.delete(id);
      document.body.classList.toggle('welcome',profiles.size===0);
      histories.delete(id);
      localStorage.removeItem('filters-'+id);
      localStorage.removeItem('profile-color:'+id);
      // 直接按连接 ID 清理本地备注，涵盖未展开的数据库。
      const prefix=dbNotePrefix(id);
      for(const key of Object.keys(localStorage)) {
        if(key.startsWith(prefix)) localStorage.removeItem(key);
      }
      status='已删除本地连接 '+profile.name;
    } else {
      if(n.kind==='db') {
        await call('clear_db',{profile:id,db:db.db});
        clearDbView(db);
        status='已清空 '+profile.name+' / '+db.name;
      } else {
        const removed=await call('delete_key',{profile:id,db:db.db,key:n.hex});
        applyKeyChange(db,n.hex,null);
        status=removed?'已删除 '+n.full:'该键已不存在';
      }
    }
    say(status);
    $('deleteDialog').close();
  } catch(e) { uncertain=writeError(e,$('deleteError')); }
  finally {
    deleting=false;
    $('cancelDelete').disabled=false;
    $('confirmDelete').disabled=uncertain;
    render();
  }
}
$('cancelDelete').onclick=()=>$('deleteDialog').close();
$('confirmDelete').onclick=performDeletion;
$('deleteDialog').addEventListener('cancel',ev=>{if(deleting) ev.preventDefault();});
$('deleteDialog').addEventListener('close',()=>{pendingDeletion=null;});
function updatePasswordOptions() {
  const profile=editingProfile?.profile;
  const {host,port,username,password}=$('profileForm').elements;
  const remember=$('rememberPassword'), clear=$('clearPassword').checked;
  const protectedProfile=profile?.authenticated || profile?.prompt_password;
  const changed=protectedProfile && (host.value.trim()!==profile.host ||
    Number(port.value)!==profile.port || $('tls').checked!==profile.tls || username.value!==profile.username);
  const removing=profile?.authenticated && (clear || !remember.checked);
  const needsPassword=!!username.value && !protectedProfile;
  const clearUsername=clear && !!username.value;
  username.setCustomValidity(clearUsername?'免密连接请清空用户名。':'');
  remember.disabled=clear;
  password.disabled=clear;
  password.required=!clear && (needsPassword || changed || (profile?.prompt_password && remember.checked));
  password.placeholder=clear?'':needsPassword?'请输入密码':changed?'请重新输入密码':password.required?'请输入要记住的密码':
    removing?'留空则连接时询问':protectedProfile?'留空不更改密码':'可选';
  const hint=$('passwordHint'), reenter=changed && !clear && !password.value;
  hint.classList.toggle('warning',!!(removing || reenter || clearUsername));
  hint.textContent=clearUsername?'免密连接请清空用户名。':needsPassword && !password.value?'指定用户名后需要密码。免密连接请清空用户名。':
    reenter?'连接信息已更改，请重新输入密码。'+(removing?'保存后将移除钥匙串原密码。':''):
    removing?'保存后将从 macOS 钥匙串移除原密码。':clear?'此连接将不使用密码。':
    remember.checked?'密码保存在 macOS 钥匙串。':'密码仅用于本次连接，断开后自动清除。';
}
function connectionData(form) {
  const data=Object.fromEntries(new FormData(form));
  data.port=Number(data.port);
  data.tls=$('tls').checked;
  data.remember_password=$('rememberPassword').checked;
  return data;
}

// 修改连接参数或关闭弹窗后，旧测试结果不得覆盖新状态。
const testButton=$('testConnection'), saveButton=$('profileForm').querySelector('button.primary');
let pendingTest=null;
function resetConnectionTest() {
  pendingTest=null;
  testButton.disabled=saveButton.disabled=savingProfile;
  testButton.textContent='测试连接';
  $('testResult').textContent='';
  $('formError').textContent='';
}
testButton.onclick=async()=>{
  if(editingProfile || savingProfile || pendingTest) return;
  resetConnectionTest();
  const form=$('profileForm'), {host,port,username,password}=form.elements;
  // 连接名称仅在保存时必填。
  for(const field of [host,port,username,password]) if(!field.reportValidity()) return;
  const request={};
  pendingTest=request;
  testButton.disabled=saveButton.disabled=true;
  testButton.textContent='测试中…';
  try {
    await call('test_connection',{data:connectionData(form)});
    if(pendingTest===request) $('testResult').textContent='连接成功';
  } catch(e) {
    if(pendingTest===request) $('formError').textContent=String(e);
  } finally {
    if(pendingTest===request) {
      pendingTest=null;
      testButton.disabled=saveButton.disabled=false;
      testButton.textContent='测试连接';
    }
  }
};
function profileDialog(n=null) {
  if(savingProfile || n?.busy) return;
  editingProfile=n;
  const form=$('profileForm');
  form.reset();
  const profile=n?.profile;
  $('profileColor').value=n?.color || '';
  $('dialogTitle').textContent=profile?'编辑连接':'新建连接';
  testButton.hidden=$('testResult').hidden=!!profile;
  resetConnectionTest();
  $('clearPasswordRow').hidden=!(profile?.authenticated || profile?.prompt_password);
  $('rememberPassword').checked=!!profile?.authenticated;
  $('tls').checked=!!profile?.tls;
  showTransport($('transportHint'),$('tls').checked);
  if(profile) for(const field of ['name','host','port','username']) {
    form.elements[field].value=profile[field];
  }
  updatePasswordOptions();
  $('dialog').showModal();
}
$('add').onclick=$('startConnection').onclick=()=>profileDialog();
$('startSearch').onclick=()=>{ $('pattern').focus(); $('pattern').select(); };
$('rememberPassword').onchange=updatePasswordOptions;
$('tls').onchange=ev=>{
  resetConnectionTest();
  // 切到明文时不携带输入框中已有的密码。
  if(!ev.target.checked) $('profileForm').elements.password.value='';
  showTransport($('transportHint'),ev.target.checked);
  updatePasswordOptions();
};
$('profileForm').elements.password.oninput=()=>{
  resetConnectionTest();
  updatePasswordOptions();
};
$('clearPassword').onchange=ev=>{
  if(ev.target.checked) $('profileForm').elements.password.value='';
  $('rememberPassword').checked=!ev.target.checked && !!editingProfile?.profile.authenticated;
  updatePasswordOptions();
};
// 在粘贴前拦截连接串，避免凭据出现在明文输入框中，也保留原主机和密码。
$('profileForm').elements.host.onpaste=ev=>{
  if(!/[/@?#]/.test(ev.clipboardData.getData('text/plain'))) return;
  ev.preventDefault();
  resetConnectionTest();
  $('formError').textContent='主机仅支持主机名或 IP 地址，请单独填写用户名和密码。';
};
for(const field of ['host','port','username']) {
  $('profileForm').elements[field].oninput=()=>{
    resetConnectionTest();
    const profile=editingProfile?.profile;
    // 新建和编辑连接时，切换主机或端口都不能沿用上一个目标的密码。
    if(field==='host' || field==='port' || profile?.authenticated || profile?.prompt_password) {
      $('profileForm').elements.password.value='';
    }
    updatePasswordOptions();
  };
}
$('cancel').onclick=()=>$('dialog').close();
$('dialog').addEventListener('cancel',ev=>{if(savingProfile) ev.preventDefault();});
$('dialog').addEventListener('close',()=>{
  editingProfile=null;
  resetConnectionTest();
  $('profileForm').reset();
});
$('profileForm').onsubmit=async ev=>{
  ev.preventDefault();
  if(savingProfile || pendingTest) return;
  const data=connectionData(ev.target);
  const n=editingProfile, clearPassword=$('clearPassword').checked;
  const hasTemporary=n?.profile.prompt_password && (n.hasSession || n.pendingPassword);
  const color=$('profileColor').value;
  savingProfile=true;
  resetConnectionTest();
  $('cancel').disabled=true;
  try {
    let saved=n;
    if(n) {
      const profile=await call('update_profile',{profile:n.profile.id,data,clearPassword});
      closeProfile(n);
      n.name=profile.name;
      n.profile=profile;
      n.hasSession=false;
      n.issue=n.metricsIssue=null;
      render();
    } else {
      const added=await call('add_profile',{data});
      if(!added) {$('formError').textContent='同名连接已存在';return;}
      await loadProfiles();
      // add_profile 返回是否成功，新增配置按后端追加顺序位于连接树末尾。
      saved=root.children[root.children.length-1];
    }
    // 保存后尚未打开连接时也可以清除临时密码。界面只记录是否可清除。
    saved.pendingPassword=saved.profile.prompt_password && !!(data.password || hasTemporary);
    // 标识色跟随本机连接 ID，不写入连接凭据或 Redis。
    saved.color=color;
    if(color) localStorage.setItem('profile-color:'+saved.profile.id,color);
    else localStorage.removeItem('profile-color:'+saved.profile.id);
    render();
    $('dialog').close();
    say('连接已保存');
  } catch(e) {$('formError').textContent=String(e);}
  finally {savingProfile=false;testButton.disabled=saveButton.disabled=$('cancel').disabled=false;}
};
// 系统 WebKit 可独立更新。缺少原生对话框时直接说明要求，避免显示无法使用的连接入口。
if(typeof $('dialog').showModal!=='function') {
  const guide=$('startGuide');
  guide.replaceChildren(guide.querySelector('img'),guide.querySelector('h1'),
    element('p','系统 WebKit 不支持连接对话框，请将 Safari 更新至 15.4 或更高版本。'));
  document.querySelectorAll('dialog').forEach(dialog=>{dialog.hidden=true;});
  document.body.classList.replace('opening','welcome');
} else {
  // 连接列表返回前不闪现空侧栏，加载失败时保留状态栏中的具体错误。
  loadProfiles().then(()=>say(profiles.size?'选择连接以打开数据库':'新建连接以浏览数据库'))
    .catch(say).finally(()=>document.body.classList.remove('opening'));
}

// 编辑器保留 Redis 的原始字节快照；格式化视图只用于展示。
let mutation=null;
let writingValue=false;

function decodeRawText(hex) {
  const bytes=new Uint8Array(hex.length/2);
  for(let i=0;i<bytes.length;i++) bytes[i]=parseInt(hex.slice(i*2,i*2+2),16);
  return textDecoder.decode(bytes);
}
const toHex = text => Array.from(encoder.encode(text),byte=>hexPairs[byte]).join('');

function setEditorText(id, value) {
  const input=$(id);
  // textarea 会折叠回车；含回车或 NUL 的字段采用可逆 JSON 字符串字面量。
  if(/[\r\u0000]/.test(value)) {
    input.dataset.quoted='true';
    input.value=JSON.stringify(value);
  } else {
    delete input.dataset.quoted;
    input.value=value;
  }
}
function editorText(id) {
  const input=$(id);
  if(!input.dataset.quoted) return input.value;
  const value=JSON.parse(input.value);
  if(typeof value!=='string') throw new Error('请输入 JSON 字符串字面量');
  return value;
}
function updateMutationFields() {
  const {action}=mutation;
  const kind=action==='create'?$('newKind').value:mutation.kind;
  const writable=!['rename','delete'].includes(action);
  $('newNameRow').hidden=action!=='create' && action!=='rename';
  $('newKindRow').hidden=action!=='create';
  $('entryRow').hidden=!writable;
  $('fieldRow').hidden=!writable || kind!=='hash';
  $('scoreRow').hidden=!writable || kind!=='zset';
  $('entryLabel').textContent=(kind==='set'||kind==='zset')?'成员':'值';
}
async function openMutation(action,db,key=null,index=null) {
  if(writingValue || !db || $('mutationDialog').open) return;
  const kind=action==='create'||action==='rename'?null:valueKind;
  const ctx={action,db,key,kind,original:[],ready:false};
  mutation=ctx;
  $('mutationForm').reset();
  for(const id of ['newName','entryField','entryText']) setEditorText(id,'');
  $('mutationError').textContent='';
  $('mutationNote').textContent='';
  $('commitMutation').disabled=true;
  const what=kind==='hash'?'字段':kind==='list'?'元素':kind==='string'?'字符串':'成员';
  const titles={create:'新增 key',rename:'重命名 key',add:'添加'+what,edit:'编辑'+what,delete:'删除'+what};
  $('mutationTitle').textContent=titles[action];
  $('mutationTarget').textContent=db.profile.name+' / '+db.name+(key?' / '+(key.full||'(空 key)'):'');
  $('commitMutation').textContent=action==='delete'?'确认'+titles.delete:'保存';
  $('commitMutation').classList.toggle('destructive',action==='delete');
  updateMutationFields();
  $('mutationDialog').showModal();
  try {
    if(action==='rename') {
      // 二进制旧名只作重命名源，写入目标必须由用户输入。
      try {setEditorText('newName',decodeRawText(key.hex));}
      catch {$('mutationNote').textContent='原键名为二进制，请输入新的键名。';}
    } else if(action==='delete') {
      ctx.original=valueRawRows[index];
      const row=valueRows[index];
      const identity=(kind==='hash'?'字段：':kind==='list'?'索引：':'成员：')+row[0];
      $('mutationTarget').textContent+='\n'+identity;
      $('mutationNote').textContent='如果这是最后一项，Redis 会同时移除整个 key。';
    } else if(action==='edit') {
      if(kind==='string') {
        const rawPages=valueRawRows.map(row=>row[0]);
        let bytes=rawPages.reduce((n,text)=>n+text.length/2,0);
        let cursor=nextValue;
        if(cursor!=='0') $('mutationNote').textContent='正在读取完整字符串…';
        while(cursor!=='0') {
          const page=await call('inspect',{profile:db.profile.id,db:db.db,key:key.hex,cursor});
          if(mutation!==ctx || !$('mutationDialog').open) return;
          if(page===null) {
            if(activeDb===db && db.seen.get(key.hex)===key) forgetMissing(db,[key.hex]);
            throw new Error('该键已删除或过期');
          }
          if(page.kind!=='string') throw new Error('键类型已变化，请刷新后编辑。');
          for(const row of page.rawRows) {
            bytes+=row[0].length/2;
            if(bytes>maxValueBytes) throw new Error('字符串超过 8 MiB，无法在文本编辑器中完整加载。');
            rawPages.push(row[0]);
          }
          cursor=page.next;
        }
        ctx.original=[rawPages.join('')];
        $('mutationNote').textContent='';
        setEditorText('entryText',decodeRawText(ctx.original[0]));
      } else {
        const raw=valueRawRows[index];
        ctx.original=raw;
        setEditorText('entryText',decodeRawText(raw[kind==='hash'||kind==='list'?1:0]));
        if(kind==='hash') setEditorText('entryField',decodeRawText(raw[0]));
        if(kind==='zset') $('entryScore').value=raw[1];
        if(kind==='list') $('mutationTarget').textContent+='\n索引：'+raw[0];
      }
    }
    const escaped=['newName','entryField','entryText'].filter(id=>$(id).dataset.quoted);
    if(escaped.length) {
      const labels={newName:'键名',entryField:'字段',entryText:$('entryLabel').textContent};
      $('mutationNote').textContent=escaped.map(id=>labels[id]).join('、')+'含有控制字符，请按 JSON 字符串字面量编辑。';
    }
    ctx.ready=true;
    $('commitMutation').disabled=false;
    if(action==='delete') $('cancelMutation').focus();
    else $(action==='create'||action==='rename'?'newName':kind==='hash'?'entryField':'entryText').focus();
  } catch(e) {
    if(mutation===ctx) $('mutationError').textContent=e instanceof TypeError?'原始值包含非 UTF-8 字节，无法用文本编辑器写回。':String(e);
  }
}

$('addEntry').onclick=()=>openMutation('add',activeDb,valueKey);
$('newKind').onchange=updateMutationFields;
$('cancelMutation').onclick=()=>$('mutationDialog').close();
$('mutationDialog').addEventListener('cancel',ev=>{if(writingValue) ev.preventDefault();});
$('mutationDialog').addEventListener('close',()=>{mutation=null;});
$('mutationForm').onsubmit=async ev=>{
  ev.preventDefault();
  if(!mutation?.ready || writingValue || $('commitMutation').disabled) return;
  const {action,db,key,kind,original}=mutation;
  const target={profile:db.profile.id,db:db.db};
  let keyExists=true, focusHex=null, uncertain=false;
  writingValue=true;
  $('cancelMutation').disabled=$('commitMutation').disabled=true;
  $('mutationError').textContent='';
  try {
    if(action==='create'||action==='rename') {
      const name=editorText('newName');
      focusHex=toHex(name);
      if(action==='create') {
        await call('create_key',{...target,key:name,kind:$('newKind').value,value:editorText('entryText'),field:editorText('entryField'),score:$('entryScore').value});
      } else await call('rename_key',{...target,key:key.hex,name});
    } else {
      let entry=[];
      if(action!=='delete') {
        const text=editorText('entryText');
        entry=kind==='hash'?[editorText('entryField'),text]:kind==='zset'?[text,$('entryScore').value]:[text];
      }
      keyExists=await call('change_value',{...target,key:key.hex,kind,action,original,entry});
    }
  } catch(e) {
    uncertain=writeError(e,$('mutationError'));
    return;
  } finally {
    $('cancelMutation').disabled=false;
    $('commitMutation').disabled=uncertain;
    writingValue=false;
  }
  $('mutationDialog').close();
  if(focusHex!==null || !keyExists) {
    applyKeyChange(db,key?.hex ?? null,focusHex);
  } else if(activeDb===db && valueKey===key) {
    void readKey(key);
  }
  if(focusHex!==null && !db.seen.has(focusHex)) say('已保存，键名不符合当前过滤条件');
  else say(keyExists?'已保存':'已删除最后一项，键已移除');
};
