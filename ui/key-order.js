'use strict';

// 目录与搜索共用中文自然排序。同名时分组在前，键按原始字节区分。
const keyOrder=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'variant'});
function compareKeys(nameA,nameB,hexA,hexB) {
  const byName=keyOrder.compare(nameA,nameB);
  if(byName || hexA===hexB) return byName;
  if(hexA===undefined) return -1;
  if(hexB===undefined) return 1;
  return hexA<hexB?-1:1;
}
function compareNodes(a,b) {return compareKeys(a.name,b.name,a.hex,b.hex);}
function compareHits(a,b) {return a.db.db-b.db.db || keyOrder.compare(a.name,b.name);}

// 工作线程只接收排序字段。传回下标，保留原节点的父子关系、展开状态和选中项。
if(typeof document==='undefined') {
  self.onmessage=({data:{names,keys,search}})=>{
    const order=new Uint32Array(names.length);
    for(let i=0;i<order.length;i++) order[i]=i;
    order.sort(search
      ? (i,j)=>keys[i]-keys[j] || keyOrder.compare(names[i],names[j])
      : (i,j)=>compareKeys(names[i],names[j],keys[i],keys[j]));
    self.postMessage(order,[order.buffer]);
  };
}

const directSortLimit=2048;
async function sortLargeList(owner,rows,search=false) {
  const worker=new Worker('key-order.js');
  try {
    // 等待排序时仍允许浏览、编辑。只对同一批数据应用下标，收起库或取消搜索会结束任务。
    const order=await new Promise((resolve,reject)=>{
      owner.cancelSort=()=>resolve(null);
      worker.onmessage=event=>resolve(event.data);
      worker.onerror=event=>reject(new Error(event.message || '键名排序失败'));
      worker.postMessage({names:rows.map(row=>row.name),keys:rows.map(row=>search?row.db.db:row.hex),search});
    });
    return order;
  } finally {
    owner.cancelSort=null;
    worker.terminate();
  }
}

function applyOrder(rows,order) {
  const before=rows.slice();
  for(let i=0;i<order.length;i++) rows[i]=before[order[i]];
}
