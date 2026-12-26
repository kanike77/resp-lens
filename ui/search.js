'use strict';

// 每次提交持有独立的结果集。输入、范围或连接变化后，旧请求不能再追加结果或发下一批。
function createKeySearch() {
  const input=$('pattern'), scope=$('searchScope'), clearButton=$('clearSearch');
  const results=$('searchResults'), summary=$('searchSummary');
  const viewport=$('resultViewport'), space=$('resultSpace');
  let connection, currentDb, preferredScope, active, framePending=false;

  function cancel() {
    active?.cancelSort?.();
    active=null;
    viewport.scrollTop=0;
    space.replaceChildren();
    space.style.height='0px';
    results.hidden=true;
    clearButton.hidden=!input.value;
  }
  function clear() {
    input.value='';
    cancel();
  }
  function setScope(value) {
    scope.value=value;
    input.setAttribute('aria-label',value==='current'?'搜索 '+currentDb.name+' 的键名':'搜索当前连接的全部库');
  }
  function select(profile,db) {
    if(connection===profile && currentDb===db) return;
    if(connection!==profile) {
      clear();
      connection=profile;
      if(profile) filterChoices(profile);
      else $('history').replaceChildren();
    } else if(active?.scope==='current') cancel();
    currentDb=db;
    input.disabled=scope.disabled=!profile;
    scope.querySelector('[value="current"]').disabled=!db;
    // 从全部库命中项打开某个库时，保留这次搜索的范围和其余命中项。
    setScope(db ? active?.scope ?? preferredScope ?? 'current' : 'all');
  }

  function labelResult(button) {
    const {db,name}=button.hit, label=db.name+(db.note?' · '+db.note:'');
    button.title=label+' / '+name;
    button.querySelector('small').textContent=label;
  }
  function noteChanged(db) {
    for(const button of space.children) if(button.hit.db===db) labelResult(button);
  }

  function draw() {
    if(!active) return;
    const {hits}=active;
    space.style.height=hits.length*rowHeight+'px';
    const start=Math.max(0,Math.floor(viewport.scrollTop/rowHeight));
    const end=Math.min(hits.length,start+Math.ceil(viewport.clientHeight/rowHeight)+2);
    // 后续批次只在末尾追加，保留可见按钮的焦点和正在进行的点击。
    while(space.childElementCount>Math.max(0,end-start)) space.lastElementChild.remove();
    for(let i=start;i<end;i++) {
      const previous=space.children[i-start];
      if(previous?.hit===hits[i] && previous.rowIndex===i && previous.style.height===rowHeight+'px') continue;
      const {db,hex,name}=hits[i];
      const button=element('button','');
      button.hit=hits[i];
      button.rowIndex=i;
      button.className='search-result';
      button.style.top=i*rowHeight+'px';
      button.style.height=rowHeight+'px';
      button.append(element('span',name),element('small',''));
      labelResult(button);
      button.onclick=()=>{
        if(active?.hits[i]===button.hit) openSearchHit(db,hex);
      };
      if(previous) previous.replaceWith(button);
      else space.append(button);
    }
  }
  function update() {
    if(framePending) return;
    framePending=true;
    requestAnimationFrame(()=>{
      framePending=false;
      if(!active) return;
      const {hits,dbs,finished,errors}=active;
      const target=active.scope==='current'?dbs[0].name:'全部库';
      const progress=finished<dbs.length?' · 搜索中 '+finished+'/'+dbs.length:'';
      const failure=errors.length?' · '+errors.length+' 个库失败，'+errors[0]:'';
      summary.textContent=target+' · '+hits.length.toLocaleString()+' 个匹配键'+progress+failure+(active.sortError?' · '+active.sortError:'');
      summary.title=errors.join('\n') || summary.textContent;
      draw();
    });
  }

  async function sortResults(job) {
    try {
      while(active===job) {
        const {hits}=job;
        if(hits.length<=directSortLimit) {hits.sort(compareHits);break;}
        const order=await sortLargeList(job,hits,true);
        if(active!==job) return;
        // 刷新分组或写入更改了命中集时，旧下标失效，按最新结果排序。
        if(!order) continue;
        applyOrder(hits,order);
        break;
      }
    } catch(error) {
      if(active===job) job.sortError=String(error);
    }
    update();
  }

  function submit(event) {
    event.preventDefault();
    cancel();
    const pattern=input.value;
    if(!connection || !pattern) return;
    const id=connection.profile.id;
    const recent=[pattern,...histories.get(id).filter(item=>item!==pattern)];
    histories.set(id,recent);
    localStorage.setItem('filters-'+id,JSON.stringify(recent));
    filterChoices(connection);
    const dbs=scope.value==='current'?[currentDb]:connection.children.slice();
    const seen=new Map(dbs.map(db=>[db,new Set()]));
    const job={matches:keyMatcher(pattern),dbs,seen,scope:scope.value,hits:[],finished:0,errors:[]};
    active=job;
    results.hidden=false;
    update();
    // 普通键名直接查 TYPE。最多四个库并发，每个库按自己的 SCAN 游标顺序读取。
    const literal=Array.from(pattern).some(c=>'*?[\\'.includes(c))?null:toHex(pattern);
    let next=0;
    async function worker() {
      while(active===job && next<dbs.length) {
        const db=dbs[next++], keys=seen.get(db), args={profile:id,db:db.db};
        try {
          if(literal!==null) {
            const [kind]=await call('key_types',{...args,keys:[literal]});
            if(active!==job) return;
            if(kind!=='none' && !keys.has(literal)) job.hits.push({db,hex:literal,name:pattern});
          } else {
            for await(const [,keysInPage] of scanKeys(db,pattern)) {
              if(active!==job) return;
              for(const hex of keysInPage) {
                if(keys.has(hex)) continue;
                keys.add(hex);
                job.hits.push({db,hex,name:keyText(hex)});
              }
              if(keysInPage.length) update();
            }
          }
        } catch(error) {
          if(active!==job) return;
          job.errors.push(db.name+'：'+String(error));
        }
        seen.delete(db);
        job.finished++;
        // 扫描期间优先让命中项可点击，仅在所有库结束时统一按库号、键名归位。
        if(job.finished===dbs.length) void sortResults(job);
        update();
      }
    }
    for(let i=0;i<Math.min(4,dbs.length);i++) void worker();
  }

  // 分组刷新一次性合并增删项，不能为每个键重新遍历命中集。
  function changed(db,removed,added=[],prefix=null) {
    const job=active;
    if(!job || !job.dbs.includes(db)) return;
    const {hits,seen,matches,finished,dbs}=job;
    const deleted=new Set(removed), incoming=new Set(added);
    // 跨库搜索后目录可能只展开过一个命中项。搜索中其余同组键也要按本次刷新范围核对。
    const kept=hits.filter(hit=>{
      if(hit.db!==db) return true;
      if(incoming.delete(hit.hex)) return true;
      if(prefix!==null && hit.name.startsWith(prefix) && db.matches(hit.hex)) deleted.add(hit.hex);
      return !deleted.has(hit.hex);
    });
    const pending=seen.get(db);
    for(const hex of deleted) pending?.add(hex);
    const fresh=[];
    for(const hex of incoming) {
      if(!matches(hex)) continue;
      pending?.add(hex);
      fresh.push({db,hex,name:db.seen?.get(hex)?.full ?? keyText(hex)});
    }
    if(kept.length===hits.length && !fresh.length) return;
    job.hits=kept;
    // 已完成搜索的单键变动仍按原顺序插入，不重排大结果集。
    if(finished===dbs.length && !job.cancelSort && fresh.length===1) {
      let start=0,end=kept.length;
      while(start<end) {
        const mid=Math.floor((start+end)/2);
        if(compareHits(kept[mid],fresh[0])<0) start=mid+1;
        else end=mid;
      }
      kept.splice(start,0,fresh[0]);
    } else {
      for(const hit of fresh) kept.push(hit);
      if(job.cancelSort) job.cancelSort();
      else if(finished===dbs.length && fresh.length) void sortResults(job);
    }
    update();
  }

  $('search').onsubmit=submit;
  input.oninput=cancel;
  input.onkeydown=event=>{if(event.key==='Escape' && !event.isComposing) clear();};
  clearButton.onclick=()=>{clear();input.focus();};
  scope.onchange=()=>{
    preferredScope=scope.value;
    cancel();
    setScope(preferredScope);
    input.focus();
  };
  viewport.addEventListener('scroll',draw,{passive:true});
  new ResizeObserver(draw).observe(viewport);
  function clearDb(db) {
    if(active?.dbs.includes(db)) clear();
  }
  return {select,clearDb,changed,noteChanged};
}
