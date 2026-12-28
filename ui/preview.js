'use strict';

// 表格保持单行高度。选中项始终使用已加载数组的下标，和当前视口的行号无关。
function createValuePreview() {
  const list=$('values'), article=list.closest('article'), body=$('previewBody');
  const columnHead=$('columnHead');
  const columnLabels={list:['索引','值预览'],hash:['字段','值预览'],set:['成员'],zset:['成员','分数']};
  const space=element('div',''), rowHeight=31;
  const toggle=$('previewToggle'), buttons=$('format').querySelectorAll('[data-format]');
  let selected=-1, preferred, collapsed=false;
  space.className='value-space';
  list.replaceChildren(space);

  // 仅给原始词元上色。键名、数字和转义序列不反序列化后写回，也不拼接成 HTML。
  function colorize(container,text) {
    const tokens=/("(?:\\.|[^"\\])*")(?=\s*:)|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(true|false|null)\b/g;
    let start=0;
    for(const match of text.matchAll(tokens)) {
      const token=match[0], part=element('span',token);
      part.className=match[1]?'prop':match[2]?'literal':token[0]==='"'?'str':'num';
      if(start<match.index) container.append(text.slice(start,match.index));
      container.append(part);
      start=match.index+token.length;
    }
    if(start<text.length) container.append(text.slice(start));
  }

  function valueColumn() { return valueKind==='list' || valueKind==='hash' ? 1 : 0; }
  function makeRow(index) {
    const row=element('div','');
    row.className='value-row';
    row.id='value-row-'+index;
    row.dataset.index=index;
    row.setAttribute('role','option');
    row.setAttribute('aria-selected',index===selected);
    row.style.top=index*rowHeight+'px';
    valueRows[index].forEach((text,column)=>{
      const cell=element('span','');
      // 仅截取屏幕摘要，避免滚动时解析整条大值。下方预览和编辑仍读原始数据。
      const brief=(text.length>320 ? text.slice(0,320)+'…' : text).replace(/[\r\n]+/g,' ');
      if(column===valueColumn() && /^\s*[\[{]/.test(brief)) colorize(cell,brief);
      else cell.textContent=brief;
      row.append(cell);
    });
    return row;
  }

  // 滚动只补进视口两端的新行，翻页时不必重画已加载的记录。
  function drawRows() {
    if(selected<0 || valueKind==='string') return;
    const first=Math.max(0,Math.floor(list.scrollTop/rowHeight)-2);
    const end=Math.min(valueRows.length,Math.ceil((list.scrollTop+list.clientHeight)/rowHeight)+2);
    while(space.firstChild && Number(space.firstChild.dataset.index)<first) space.firstChild.remove();
    while(space.lastChild && Number(space.lastChild.dataset.index)>=end) space.lastChild.remove();
    if(space.firstChild) {
      for(let i=Number(space.firstChild.dataset.index)-1;i>=first;i--) space.prepend(makeRow(i));
    }
    for(let i=first+space.childElementCount;i<end;i++) space.append(makeRow(i));
    if(selected>=first && selected<end) list.setAttribute('aria-activedescendant','value-row-'+selected);
    else list.removeAttribute('aria-activedescendant');
  }
  list.addEventListener('scroll',drawRows,{passive:true});
  new ResizeObserver(drawRows).observe(list);

  let lineObserver;
  function stopDrawingLines() {
    lineObserver?.disconnect();
    lineObserver=null;
  }
  function showLines(length,lineAt,json) {
    stopDrawingLines();
    function draw(start,end) {
      const content=document.createDocumentFragment();
      for(let i=start;i<end;i++) {
        const block=element('div',''), code=element('code','');
        block.className='line';
        const line=lineAt(i);
        if(json) colorize(code,line);
        else code.textContent=line;
        block.append(element('span',i+1),code);
        content.append(block);
      }
      return content;
    }
    // 短预览直接显示。长预览只为首屏及滚动位置附近的块创建行号和高亮节点。
    const pageSize=64;
    if(length<=pageSize*2) {
      body.replaceChildren(draw(0,length));
      return;
    }
    lineObserver=new IntersectionObserver((entries,observer)=>{
      if(observer!==lineObserver) return;
      const height=parseFloat(getComputedStyle(body).getPropertyValue('--line-height'));
      const top=body.getBoundingClientRect().top;
      for(const {target,isIntersecting,boundingClientRect:rect} of entries) {
        if(isIntersecting && !target.firstChild) {
          target.append(draw(target.start,Math.min(length,target.start+pageSize)));
          // 反向滚动时，上方刚排版的长行可能折行，保持当前阅读位置。
          if(rect.bottom<=top) body.scrollTop+=target.offsetHeight-rect.height;
        } else if(!isIntersecting && target.firstChild && rect.height) {
          // 回收离屏节点时记住折行数，窗口变化后占位高度仍随行高变化。
          target.style.setProperty('--rows',Math.round(rect.height/height));
          target.replaceChildren();
        }
      }
    },{root:body,rootMargin:'600px 0px'});
    const content=document.createDocumentFragment();
    for(let start=0;start<length;start+=pageSize) {
      const page=element('div','');
      page.className='line-page';
      page.start=start;
      page.style.setProperty('--rows',Math.min(pageSize,length-start));
      if(start===0) page.append(draw(0,pageSize));
      content.append(page);
      lineObserver.observe(page);
    }
    body.replaceChildren(content);
  }

  // 后端只对非 UTF-8 单元格返回带原始 hex 的占位文本。用原始字节比对以区分同前缀的正常文本。
  function binaryCell(i,column) {
    const text=valueRows[i][column];
    return text.startsWith('[hex] ') && text==='[hex] '+valueRawRows[i][column];
  }
  function originalText() {
    return valueKind==='string' ? valueRows.map(row=>row[0]).join('') : valueRows[selected][valueColumn()];
  }

  const loadEntry=$('loadEntry');
  let pending=null, summary=null;
  // 只保留所选行的完整值。切换后恢复摘要，避免逐条浏览时累积原文和 HEX。
  function releaseEntry() {
    pending=null;
    if(summary && valueDeferred[selected]===summary.item) {
      valueRows[selected]=summary.cells;
      valueRawRows[selected]=[];
    }
    summary=null;
    loadEntry.hidden=true;
  }
  async function loadSelected() {
    const item=valueDeferred[selected];
    if(!item?.loadable || pending || summary) return;
    const request={};
    pending=request;
    loadEntry.hidden=true;
    $('formatNote').textContent='正在读取完整值…';
    try {
      const page=await call('inspect',{profile:activeDb.profile.id,db:activeDb.db,key:valueKey.hex,
        cursor:item.cursor,detail:{kind:valueKind,stamp:item.stamp}});
      if(pending!==request) return;
      if(!page) throw new Error('该键已删除或过期，请刷新。');
      summary={item,cells:valueRows[selected]};
      valueRows[selected]=page.rows[0];
      valueRawRows[selected]=page.rawRows[0];
      if(!collapsed) paintPreview();
    } catch(error) {
      if(pending===request) {
        $('formatNote').textContent=error.message || String(error);
        loadEntry.hidden=false;
      }
    } finally {
      if(pending===request) pending=null;
    }
  }
  loadEntry.onclick=loadSelected;

  function paintPreview() {
    const string=valueKind==='string', partial=string && valueHasMore;
    const column=valueColumn(), title=$('previewTitle');
    title.hidden=string;
    title.textContent=valueKind==='list'?'索引 '+valueRows[selected][0]:
      valueKind==='hash'?'字段 '+valueRows[selected][0]:'成员 '+(selected+1);
    title.title=title.textContent;
    const item=valueDeferred[selected];
    if(item && !summary) {
      stopDrawingLines();
      for(const button of buttons) {
        button.disabled=true;
        button.setAttribute('aria-pressed',false);
      }
      $('copyValue').disabled=$('editValue').disabled=$('valueMenu').disabled=true;
      $('copyValue').title=$('editValue').title='仅显示摘要，无法操作原值';
      $('encoding').textContent='单项 '+formatMemory(item.bytes);
      $('formatNote').textContent=item.loadable?'当前仅显示摘要，加载完整值后可操作。':'单项超过 8 MiB，仅显示摘要。';
      loadEntry.hidden=!item.loadable || !!pending;
      body.replaceChildren(element('code',valueRows[selected][column]));
      if(item.bytes<=64*1024) void loadSelected();
      return;
    }
    loadEntry.hidden=true;
    const binary=string ? valueRows.some((_,i)=>binaryCell(i,0)) : binaryCell(selected,column);
    const binaryField=valueKind==='hash' && binaryCell(selected,0);
    const limited=string && stringAtLimit();
    $('copyValue').disabled=partial || binary;
    $('copyValue').title=partial?'加载完整字符串后复制':binary?'二进制值无法复制为文本':'复制原始值';
    $('editValue').disabled=binary || binaryField || limited;
    $('editValue').title=limited?'超出编辑大小限制':$('editValue').disabled?'非 UTF-8 数据无法用文本编辑器修改':'编辑原始值';
    $('valueMenu').disabled=false;

    let format=binary?'hex':preferred, note='', length, lineAt;
    if(format==='hex') {
      // HEX 使用 Redis 原始字节，包括跨页字符串，不能对显示文本重新编码。
      const raw=string?valueRawRows.map(row=>row[0]).join(''):valueRawRows[selected][column];
      // 与虚拟行同步生成 HEX，未进入视口的行不拆字节、不创建文本。
      length=Math.max(1,Math.ceil(raw.length/32));
      lineAt=i=>raw.slice(i*32,i*32+32).match(/../g)?.join(' ') ?? '';
      if(binary) note='非 UTF-8 数据，已按原始字节显示。';
    } else {
      let text=originalText();
      if(!partial && ((!format && text.length<=256*1024) || format==='json') && text.length<=1024*1024) {
        try {text=prettyJson(text);format='json';}
        catch(error) {
          if(error instanceof RangeError) note='格式化内容过大，已显示原文。';
          else if(format==='json') note='无法识别为 JSON、Python 字典或列表，已显示原文。';
          format='string';
        }
      } else {
        if(format==='json' && !partial) note='内容过大，已显示原文。';
        format='string';
      }
      const lines=text.split(/\r\n?|\n/);
      length=lines.length;
      lineAt=i=>lines[i];
    }
    if(partial) note='当前仅显示已读取的部分，加载完整字符串后可查看 JSON 和复制值。';
    if(limited) note='字符串超过 8 MiB，仅预览已读取的部分，不能复制或编辑。';
    $('formatNote').textContent=note;
    for(const button of buttons) {
      const mode=button.dataset.format;
      button.setAttribute('aria-pressed',mode===format);
      button.disabled=(binary && mode!=='hex') || (partial && mode==='json');
    }
    showLines(length,lineAt,format==='json');
    const size=string?length.toLocaleString()+' 行':(valueRawRows[selected][column].length/2).toLocaleString()+' 字节';
    $('encoding').textContent=(binary?'二进制':'UTF-8')+'  ·  '+size;
  }

  function setCollapsed(next) {
    collapsed=next;
    article.classList.toggle('collapsed',next);
    toggle.title=next?'展开预览':'收起预览';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-expanded',!next);
    if(selected<0) return;
    const hints=$('valueHints');
    if(valueKind==='string') hints.textContent='只读预览';
    else hints.replaceChildren(element('kbd','↑'),element('kbd','↓'),'切换行',element('kbd','空格'),toggle.title);
    if(next) {
      stopDrawingLines();
      $('encoding').textContent='';
    } else paintPreview();
  }
  toggle.onclick=()=>{
    setCollapsed(!collapsed);
    list.focus({preventScroll:true});
  };

  function select(index) {
    if(index<0 || index>=valueRows.length || index===selected) return;
    $('value-row-'+selected)?.setAttribute('aria-selected',false);
    releaseEntry();
    selected=index;
    const top=index*rowHeight;
    if(top<list.scrollTop) list.scrollTop=top;
    else if(top+rowHeight>list.scrollTop+list.clientHeight) list.scrollTop=top+rowHeight-list.clientHeight;
    drawRows();
    $('value-row-'+selected).setAttribute('aria-selected',true);
    body.scrollTop=body.scrollLeft=0;
    if(!collapsed) paintPreview();
  }
  list.onclick=event=>{
    const row=event.target.closest('.value-row');
    if(!row) return;
    list.focus({preventScroll:true});
    select(Number(row.dataset.index));
  };
  list.onkeydown=event=>{
    if(event.metaKey || event.ctrlKey || selected<0) return;
    if(event.key==='ArrowDown') select(selected+1);
    else if(event.key==='ArrowUp') select(selected-1);
    else if(event.key===' ') setCollapsed(!collapsed);
    else return;
    event.preventDefault();
  };
  for(const button of buttons) button.onclick=()=>{
    preferred=button.dataset.format;
    body.scrollTop=body.scrollLeft=0;
    paintPreview();
  };
  $('copyValue').onclick=()=>copy(originalText());
  $('editValue').onclick=()=>openMutation('edit',activeDb,valueKey,selected);
  $('valueMenu').onclick=event=>openValueMenu(event.currentTarget,selected);

  function reset(restoredFormat) {
    releaseEntry();
    selected=-1;
    preferred=restoredFormat;
    setCollapsed(false);
    list.scrollTop=body.scrollTop=body.scrollLeft=0;
    list.removeAttribute('aria-activedescendant');
    space.replaceChildren();
    space.style.height='0px';
    stopDrawingLines();
    body.replaceChildren();
    columnHead.replaceChildren();
    for(const button of buttons) button.setAttribute('aria-pressed',false);
    for(const id of ['previewTitle','valueHints','encoding','formatNote']) $(id).textContent='';
    for(const button of [...buttons,$('copyValue'),$('editValue'),$('valueMenu'),toggle]) button.disabled=true;
  }
  function render() {
    const string=valueKind==='string';
    if(!string) {
      // 切键时清空表头，加载后续页时沿用已有列。
      if(!columnHead.childElementCount) columnHead.append(...columnLabels[valueKind].map(label=>element('span',label)));
      space.style.height=valueRows.length*rowHeight+'px';
    }
    // HSCAN / SSCAN 返回的中间页可以没有记录；第一次读到成员时才允许操作。
    if(!valueRows.length) {
      body.textContent=valueHasMore?'本页没有成员，请加载更多。':'暂无成员';
      return;
    }
    if(selected<0) {
      selected=0;
      toggle.disabled=string;
      setCollapsed(false);
    } else if(string) paintPreview();
    if(!string) drawRows();
  }
  return {reset,render,format:()=>preferred};
}
