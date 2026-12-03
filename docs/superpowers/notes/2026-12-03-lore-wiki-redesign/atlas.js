/* atlas.js v3 —— 设计稿交互（纯静态，无依赖） */
(function(){
  // ── 外观：主题 + 强调色（URL 参数 > localStorage > 默认深色 + 蓝）──
  var root=document.documentElement, STORE='lore-atlas-prefs';
  var q=new URLSearchParams(location.search);
  var prefs={theme:'dark',accent:'blue'};
  try{ var saved=JSON.parse(localStorage.getItem(STORE)||'null'); if(saved) prefs=Object.assign(prefs,saved); }catch(e){}
  if(q.get('theme')) prefs.theme=q.get('theme');
  if(q.get('accent')) prefs.accent=q.get('accent');
  function apply(){
    root.dataset.theme=prefs.theme; root.dataset.accent=prefs.accent; root.style.colorScheme=prefs.theme;
    document.querySelectorAll('[data-set-theme]').forEach(function(b){ b.classList.toggle('on',b.dataset.setTheme===prefs.theme); });
    document.querySelectorAll('[data-set-accent]').forEach(function(b){ b.classList.toggle('on',b.dataset.setAccent===prefs.accent); });
  }
  function save(){ try{ localStorage.setItem(STORE,JSON.stringify(prefs)); }catch(e){} }
  document.querySelectorAll('[data-set-theme]').forEach(function(b){ b.addEventListener('click',function(){ prefs.theme=b.dataset.setTheme; apply(); save(); }); });
  document.querySelectorAll('[data-set-accent]').forEach(function(b){ b.addEventListener('click',function(){ prefs.accent=b.dataset.setAccent; apply(); save(); }); });
  apply();
  var ap=document.querySelector('[data-appear]'), po=document.querySelector('[data-popover]');
  if(ap&&po){
    ap.addEventListener('click',function(e){ e.stopPropagation(); po.classList.toggle('open'); });
    document.addEventListener('click',function(e){ if(!po.contains(e.target)) po.classList.remove('open'); });
  }

  // ── 路线带：点击 / 键盘 ← → ──
  var stops=[].slice.call(document.querySelectorAll('.stop'));
  var legs=[].slice.call(document.querySelectorAll('.leg'));
  function setStep(i){
    if(!stops.length) return;
    i=Math.max(0,Math.min(stops.length-1,i));
    stops.forEach(function(s,k){ s.classList.toggle('now',k===i); s.classList.toggle('done',k<i); });
    legs.forEach(function(l,k){ l.classList.toggle('done',k<i); });
    var cur=stops[i].dataset.title;
    document.querySelectorAll('[data-step-label]').forEach(function(el){ el.textContent=cur; });
  }
  stops.forEach(function(s,i){ s.addEventListener('click',function(){ setStep(i); }); });
  var prev=document.querySelector('[data-route="-1"]'), next=document.querySelector('[data-route="1"]');
  function cur(){ return stops.findIndex(function(s){ return s.classList.contains('now'); }); }
  if(prev) prev.addEventListener('click',function(){ setStep(cur()-1); });
  if(next) next.addEventListener('click',function(){ setStep(cur()+1); });
  var search=document.querySelector('.search input');
  document.addEventListener('keydown',function(e){
    if(e.target.tagName==='INPUT'||e.target.tagName==='TEXTAREA'){
      if(e.key==='Escape'){ e.target.value=''; e.target.dispatchEvent(new Event('input')); e.target.blur(); }
      return;
    }
    if(e.key==='ArrowRight') setStep(cur()+1);
    if(e.key==='ArrowLeft') setStep(cur()-1);
    if(e.key==='/'&&search){ e.preventDefault(); search.focus(); }
  });

  // ── 概览 / 深入 ──
  document.querySelectorAll('[data-mode]').forEach(function(b){
    b.addEventListener('click',function(){
      document.body.classList.toggle('deep', b.dataset.mode==='deep');
      document.querySelectorAll('[data-mode]').forEach(function(x){ x.classList.toggle('on',x===b); });
    });
  });

  // ── 右栏收起 ──
  var rt=document.querySelector('[data-rail-toggle]');
  if(rt) rt.addEventListener('click',function(){
    document.body.classList.toggle('norail');
    rt.textContent=document.body.classList.contains('norail')?'展开侧栏':'收起侧栏';
  });

  // ── 目录高亮 ──
  var toc=[].slice.call(document.querySelectorAll('.toc a'));
  if(toc.length && 'IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){
      es.forEach(function(en){
        if(en.isIntersecting) toc.forEach(function(a){ a.classList.toggle('on', a.getAttribute('href')==='#'+en.target.id); });
      });
    },{rootMargin:'-20% 0px -70% 0px'});
    toc.forEach(function(a){ var el=document.querySelector(a.getAttribute('href')); if(el) io.observe(el); });
  }

  // ── 术语气泡 ──
  var pop=document.createElement('div'); pop.className='pop'; document.body.appendChild(pop);
  document.querySelectorAll('.term').forEach(function(t){
    t.addEventListener('mouseenter',function(){
      pop.innerHTML='<b>'+t.dataset.term+'</b><br>'+t.dataset.plain;
      pop.style.display='block';
      var r=t.getBoundingClientRect();
      pop.style.top=(r.bottom+8)+'px';
      pop.style.left=Math.min(window.innerWidth-350,Math.max(10,r.left-10))+'px';
    });
    t.addEventListener('mouseleave',function(){ pop.style.display='none'; });
  });

  // ── 决策时间线 ──
  var items=[].slice.call(document.querySelectorAll('.tl-i'));
  var detail=document.querySelector('[data-tl-detail]');
  items.forEach(function(it){
    it.addEventListener('click',function(){
      items.forEach(function(x){ x.classList.toggle('on',x===it); });
      if(detail) detail.innerHTML='<div class="hd">'+it.dataset.date+' · '+it.dataset.sha+'</div>'+it.dataset.why;
    });
  });

  // ── 分层地图：连线 + 边标签 + 点选 + 搜索高亮 ──
  var mw=document.querySelector('.mapwrap');
  if(mw){
    var svg=mw.querySelector('svg'), nodes=[].slice.call(mw.querySelectorAll('.node'));
    var edges=JSON.parse(mw.dataset.edges||'[]');
    var info=mw.querySelector('[data-mapinfo]');
    var meta={}; try{ meta=JSON.parse(mw.dataset.meta||'{}'); }catch(e){}
    function draw(){
      var m=mw.querySelector('.strata').getBoundingClientRect();
      svg.setAttribute('viewBox','0 0 '+m.width+' '+m.height);
      var h='';
      edges.forEach(function(e){
        var na=mw.querySelector('[data-id="'+e[0]+'"]'), nb=mw.querySelector('[data-id="'+e[1]+'"]');
        if(!na||!nb) return;
        var ra=na.getBoundingClientRect(), rb=nb.getBoundingClientRect();
        var same=na.closest('.band')===nb.closest('.band');
        var x1=ra.left+ra.width/2-m.left, y1=ra.bottom-m.top, x2=rb.left+rb.width/2-m.left, y2=rb.top-m.top;
        var tag=' data-a="'+e[0]+'" data-b="'+e[1]+'"';
        if(same){
          var yy=y1+1;
          h+='<path class="e"'+tag+' d="M'+x1+','+yy+' C'+x1+','+(yy+10)+' '+x2+','+(yy+10)+' '+x2+','+yy+'" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="3 3"/>';
        }else{
          var dy=Math.max(18,(y2-y1)/2);
          h+='<path class="e"'+tag+' d="M'+x1+','+y1+' C'+x1+','+(y1+dy)+' '+x2+','+(y2-dy)+' '+x2+','+y2+'" fill="none" stroke="currentColor" stroke-width="1.3"/>';
          h+='<circle class="e"'+tag+' cx="'+x2+'" cy="'+y2+'" r="2.8" fill="currentColor"/>';
          h+='<text class="e"'+tag+' x="'+((x1+x2)/2+6)+'" y="'+((y1+y2)/2)+'">用</text>';
        }
      });
      svg.innerHTML=h;
    }
    function isNeighbor(a,id){ return edges.some(function(e){ return (e[0]===id&&e[1]===a)||(e[1]===id&&e[0]===a); }); }
    function select(id){
      var on=id&&mw.querySelector('[data-id="'+id+'"]');
      nodes.forEach(function(n){ n.classList.toggle('sel',n===on); n.classList.toggle('dim',!!on&&n!==on&&!isNeighbor(n.dataset.id,id)); });
      [].slice.call(svg.querySelectorAll('.e')).forEach(function(p){
        var hot=!!on&&(p.dataset.a===id||p.dataset.b===id);
        p.classList.toggle('hot',hot); p.classList.toggle('dim',!!on&&!hot);
      });
      if(info){
        if(!on){ info.innerHTML='<span class="note">点任意一个方框：只看它用谁、谁用它。</span>'; return; }
        var m=meta[id]||{};
        info.innerHTML='<span><b>'+id+'</b></span><span>层：'+m.layer+'</span><span>路线第 '+(m.step||'—')+' 步</span>'
          +'<span>它用：'+(m.uses||[]).map(function(x){return '<code>'+x+'</code>';}).join(' ')+'</span>'
          +'<span>谁用它：'+(m.usedBy||[]).map(function(x){return '<code>'+x+'</code>';}).join(' ')+'</span>';
      }
    }
    nodes.forEach(function(n){ n.addEventListener('click',function(e){ e.stopPropagation(); select(n.classList.contains('sel')?null:n.dataset.id); }); });
    mw.addEventListener('click',function(){ select(null); });
    if(search){
      search.addEventListener('input',function(){
        var v=search.value.trim().toLowerCase();
        nodes.forEach(function(n){
          var hay=(n.dataset.id+' '+n.textContent).toLowerCase();
          n.classList.toggle('hit', !!v && hay.indexOf(v)!==-1);
        });
      });
    }
    draw(); window.addEventListener('resize',draw);
  }

  // ── 术语表筛选 ──
  var fbtns=[].slice.call(document.querySelectorAll('[data-filter]'));
  if(fbtns.length){
    var rows=[].slice.call(document.querySelectorAll('tbody tr'));
    fbtns.forEach(function(b){
      b.addEventListener('click',function(){
        fbtns.forEach(function(x){ x.classList.toggle('on',x===b); });
        var f=b.dataset.filter;
        rows.forEach(function(r){ r.style.display=(f==='all'||r.dataset.src===f)?'':'none'; });
      });
    });
  }
})();
