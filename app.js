(function(){
"use strict";
const D = window.RINH_DATA;
if (!D){
  if (window.START_HASH) return;   // a home's own page keeps its own text
  const m = document.getElementById("app");
  m.innerHTML = '<section><h2>The data file did not load</h2><p class="lede">This page needs a file named <strong>data.js</strong> in the same place as index.html. Upload data.js from the out/dashboard folder in Google Drive to the same GitHub repository, next to index.html, then reload.</p></section>';
  return;
}
const M = D.months;                       // 'YYYY-MM'
const LATEST = D.meta.latest;
const LI = M.indexOf(LATEST);
const FAC = D.facilities;
// Mailing addresses often name a village, not the town or city it is in. Group homes by town so a
// search for East Providence also finds Riverside, and show the village in parentheses.
const VILLAGE_TOWN = {"Riverside":"East Providence","Wakefield":"South Kingstown","Greenville":"Smithfield",
  "Greene":"Coventry","Manville":"Lincoln","Pascoag":"Burrillville","North Scituate":"Scituate"};
// West Kingston mail goes to homes in more than one town, so these are set one by one (checked Nov 2026).
const TOWN_BY_CCN = {"415107":"Exeter","415054":"South Kingstown"};
FAC.forEach(f => {
  if (!f.city) return;
  f.town = TOWN_BY_CCN[f.ccn] || VILLAGE_TOWN[f.city] || f.city;
  f.place = f.town !== f.city ? f.town + " (" + f.city + ")" : f.city;
});
// CMS lists owners and operators in capitals ("GELLIS, LOUIS"). Show them in normal case ("Gellis, Louis").
const KEEP_UP = new Set(["LLC","LLP","LP","PC","PA","PLLC","II","III","IV","RI","USA","US","DBA","NH","SNF","ALF","CT","MA","NY","NJ","PACE","UFCW","SEIU","RN","IRA","UBS","JP","LTC","HCR","CCH","NHS","OHI","REIT","MD","CEO","CFO"]);
const KEEP_LOW = new Set(["of","and","the","at","for","in","on","by","to","a","an"]);
function nameCase(s){
  if (!s || /[a-z]/.test(s)) return s;
  return String(s).replace(/[A-Z0-9][A-Z0-9'\.&]*/g, (w, i) => {
    if (KEEP_UP.has(w.replace(/\.$/,""))) return w;
    if (/^\d/.test(w)) return w.toLowerCase();
    const lw = w.toLowerCase();
    if (i > 0 && KEEP_LOW.has(lw)) return lw;
    let t = lw.charAt(0).toUpperCase() + lw.slice(1);
    t = t.replace(/^(Mc|O')([a-z])/, (m, a, b) => a + b.toUpperCase());
    return t;
  }).replace(/-([a-z])/g, (m, c) => "-" + c.toUpperCase());
}
Object.values(D.owners || {}).forEach(rows => rows.forEach(o => { o[1] = nameCase(o[1]); }));
Object.values(D.names || {}).forEach(rows => rows.forEach(r => { r[1] = nameCase(r[1]); }));
FAC.forEach(f => { if (f.cms_chain) f.cms_chain = nameCase(f.cms_chain); if (f.legal_business_name) f.legal_business_name = nameCase(f.legal_business_name); });
const byCCN = {}; FAC.forEach(f => { if (f.ccn) byCCN[f.ccn] = f; });

/* ---------- map: list/map toggle, "near me" and ZIP search ---------- */
const RI_BOUNDS = [[41.12,-71.92],[42.03,-71.08]];
let ZIPS = null;
try { const zel = document.getElementById("zip-centers"); if (zel) ZIPS = JSON.parse(zel.textContent); } catch(e) { ZIPS = null; }
function hasCoords(f){ return typeof f.lat === "number" && typeof f.lon === "number" && isFinite(f.lat) && isFinite(f.lon); }
function milesBetween(lat1,lng1,lat2,lng2){
  const R=3958.8, rad=Math.PI/180, dLat=(lat2-lat1)*rad, dLng=(lng2-lng1)*rad;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*rad)*Math.cos(lat2*rad)*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.min(1, Math.sqrt(a)));
}
function fmtMiles(d){ return (d<10 ? d.toFixed(1) : String(Math.round(d))) + " mi"; }
function escapeHtml(s){ return String(s==null?"":s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

function makeMap(root, cb){
  const TILE=256, MIN_Z=8, MAX_Z=18, CLUSTER_PX=40;
  const view = {lat:41.68, lng:-71.52, z:9};
  let w=0, h=0, raf=0;
  let items=[], shown=[], tiles={};
  let me=null, meEl=null;
  let popupAnchor=null, activeKey=null;
  function mk(tag,cls){ const e=document.createElement(tag); if (cls) e.className=cls; return e; }
  root.innerHTML="";
  root.setAttribute("tabindex","0");
  root.setAttribute("role","region");
  root.setAttribute("aria-label","Map of Rhode Island nursing homes. Use the arrow keys to move the map and the plus and minus keys to zoom.");
  const tilePane = mk("div","tm-tiles");
  const markerPane = mk("div","tm-markers");
  const ctl = mk("div","tm-ctl");
  const zin = mk("button","tm-zbtn"); zin.type="button"; zin.textContent="+"; zin.setAttribute("aria-label","Zoom in");
  const zout = mk("button","tm-zbtn"); zout.type="button"; zout.textContent="−"; zout.setAttribute("aria-label","Zoom out");
  ctl.append(zin, zout);
  const attr = mk("div","tm-attr");
  attr.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const hint = mk("div","tm-hint"); hint.textContent="Use Ctrl + scroll to zoom the map"; hint.setAttribute("aria-hidden","true");
  const popupEl = mk("div","tm-popup"); popupEl.hidden=true; popupEl.setAttribute("role","group");
  [tilePane, markerPane, ctl, attr, hint, popupEl].forEach(e => root.appendChild(e));
  /* Hover label: a pin's name and rating when a mouse points to it or the keyboard focuses it.
     The same facts are in the box that opens when a pin is clicked or tapped, so touch screens get them too. */
  var tipEl = mk("div","tm-tip"); tipEl.hidden = true; tipEl.setAttribute("aria-hidden","true"); root.appendChild(tipEl);
  var tipFor = null;
  function tipLines(s){
    if (s.item) return s.item.tip || [];
    var m = s.members, out = [{t: m.length + " homes close together", c: "tm-tip-name"}];
    m.slice(0, 6).forEach(function(it){
      var t = it.tip || [];
      out.push({t: t.length > 1 ? t[0].t + " \u00b7 " + t[1].t : it.label});
    });
    if (m.length > 6) out.push({t: "and " + (m.length - 6) + " more"});
    out.push({t: view.z >= MAX_Z ? "Click to see the list." : "Click to zoom in.", c: "tm-tip-note"});
    return out;
  }
  function hideTip(){ tipFor = null; tipEl.hidden = true; }
  function positionTip(){
    if (!tipFor || tipEl.hidden) return;
    var o = origin(), sx = tipFor.wx - o.x, sy = tipFor.wy - o.y;
    var pw = tipEl.offsetWidth, ph = tipEl.offsetHeight, r = tipFor.members ? 19 : 12;
    var left = Math.max(4, Math.min(w - pw - 4, sx - pw / 2));
    var top = sy - r - 8 - ph; if (top < 4) top = sy + r + 8;
    tipEl.style.transform = "translate(" + Math.round(left) + "px," + Math.round(top) + "px)";
  }
  function showTip(s){
    if (s.item && s.item.key === activeKey && !popupEl.hidden){ hideTip(); return; }
    var lines = tipLines(s); if (!lines.length){ hideTip(); return; }
    tipEl.innerHTML = lines.map(function(l){ return '<div' + (l.c ? ' class="' + l.c + '"' : '') + '>' + escapeHtml(l.t) + '</div>'; }).join("");
    tipFor = s; tipEl.hidden = false; positionTip();
  }
  function tipTarget(e){ var b = e.target && e.target.closest ? e.target.closest("button") : null; return b && b._s ? b : null; }
  markerPane.addEventListener("pointerover", function(e){ if (e.pointerType === "touch") return; var b = tipTarget(e); if (b) showTip(b._s); });
  markerPane.addEventListener("pointerout", function(e){ var b = tipTarget(e); if (b && !(e.relatedTarget && b.contains(e.relatedTarget))) hideTip(); });
  markerPane.addEventListener("focusin", function(e){
    var b = tipTarget(e); if (!b) return;
    var kb = true; try { kb = b.matches(":focus-visible"); } catch (err) {}
    if (kb) showTip(b._s);
  });
  markerPane.addEventListener("focusout", hideTip);


  function projX(lng,z){ return (lng+180)/360*TILE*Math.pow(2,z); }
  function projY(lat,z){ const s=Math.sin(lat*Math.PI/180); return (0.5 - Math.log((1+s)/(1-s))/(4*Math.PI))*TILE*Math.pow(2,z); }
  function unprojLng(x,z){ return x/(TILE*Math.pow(2,z))*360-180; }
  function unprojLat(y,z){ const n=Math.PI-2*Math.PI*y/(TILE*Math.pow(2,z)); return 180/Math.PI*Math.atan(0.5*(Math.exp(n)-Math.exp(-n))); }
  function origin(){ return {x:Math.round(projX(view.lng,view.z)-w/2), y:Math.round(projY(view.lat,view.z)-h/2)}; }
  function clampZ(z){ return Math.max(MIN_Z, Math.min(MAX_Z, z)); }
  function schedule(){ if (!raf) raf = requestAnimationFrame(render); }
  function measure(){ const r=root.getBoundingClientRect(); w=Math.round(r.width); h=Math.round(r.height); schedule(); }

  function render(){
    raf=0; if (!w||!h) return;
    const o=origin(), z=view.z, n=Math.pow(2,z);
    const x0=Math.floor(o.x/TILE), x1=Math.floor((o.x+w-1)/TILE);
    const y0=Math.floor(o.y/TILE), y1=Math.floor((o.y+h-1)/TILE);
    const need={};
    for (let ty=y0; ty<=y1; ty++){ if (ty<0||ty>=n) continue;
      for (let tx=x0; tx<=x1; tx++){ if (tx<0||tx>=n) continue;
        const key = z+"/"+tx+"/"+ty; need[key]=true;
        let img = tiles[key];
        if (!img){ img=document.createElement("img"); img.className="tm-tile"; img.alt=""; img.draggable=false; img.width=TILE; img.height=TILE;
          img.addEventListener("load", function(){ this.classList.add("loaded"); });
          img.src = "https://tile.openstreetmap.org/"+key+".png";
          tilePane.appendChild(img); tiles[key]=img; }
        img.style.transform = "translate("+(tx*TILE-o.x)+"px,"+(ty*TILE-o.y)+"px)";
      }
    }
    for (const k in tiles){ if (!need[k]){ tilePane.removeChild(tiles[k]); delete tiles[k]; } }
    for (let i=0;i<shown.length;i++){ shown[i].el.style.transform = "translate("+(shown[i].wx-o.x)+"px,"+(shown[i].wy-o.y)+"px)"; }
    if (meEl && me){ meEl.style.transform = "translate("+(Math.round(projX(me.lng,z))-o.x)+"px,"+(Math.round(projY(me.lat,z))-o.y)+"px)"; }
    positionPopup(); positionTip();
  }

  function addShown(g,z){
    let s,b;
    if (g.length===1){
      const it=g[0].it;
      b=mk("button","tm-pin"); b.type="button";
      b.setAttribute("aria-label", it.label);
      b.setAttribute("data-key", it.key);
      if (it.key===activeKey) b.classList.add("active");
      s = {el:b, wx:Math.round(g[0].x), wy:Math.round(g[0].y), item:it};
    } else {
      let sx=0, sy=0; g.forEach(p => { sx+=p.x; sy+=p.y; });
      b=mk("button","tm-cluster"); b.type="button";
      b.textContent = String(g.length);
      b.setAttribute("aria-label", g.length+" homes close together. Activate to zoom in.");
      s = {el:b, wx:Math.round(sx/g.length), wy:Math.round(sy/g.length), members:g.map(p=>p.it)};
    }
    b._s = s; markerPane.appendChild(b); shown.push(s);
  }

  function rebuildMarkers(){
    markerPane.innerHTML=""; if (meEl) markerPane.appendChild(meEl); hideTip();
    shown=[]; const z=view.z;
    const pts = items.map(it => ({it, x:projX(it.lng,z), y:projY(it.lat,z), used:false}));
    for (let i=0;i<pts.length;i++){
      if (pts[i].used) continue;
      const g=[pts[i]]; pts[i].used=true;
      for (let j=i+1;j<pts.length;j++){
        if (pts[j].used) continue;
        const dx=pts[j].x-pts[i].x, dy=pts[j].y-pts[i].y;
        if (dx*dx+dy*dy <= CLUSTER_PX*CLUSTER_PX){ g.push(pts[j]); pts[j].used=true; }
      }
      addShown(g,z);
    }
    if (popupAnchor){
      const still = shown.some(s => s.item && s.item.key===popupAnchor.key);
      if (popupAnchor.key && !still && !popupAnchor.members) closePopup(false);
    }
  }

  function setView(lat,lng,z){
    const nz=clampZ(z); const changed = nz!==view.z;
    view.lat = Math.max(-80, Math.min(80, lat)); view.lng=lng; view.z=nz;
    if (changed) rebuildMarkers();
    schedule();
  }
  function panBy(dx,dy){
    const cx=projX(view.lng,view.z)+dx, cy=projY(view.lat,view.z)+dy;
    view.lng = unprojLng(cx,view.z);
    view.lat = Math.max(-80, Math.min(80, unprojLat(cy,view.z)));
    schedule();
  }
  function zoomTo(nz,sx,sy){
    nz=clampZ(nz); if (nz===view.z) return;
    const cx=projX(view.lng,view.z)-w/2+sx, cy=projY(view.lat,view.z)-h/2+sy;
    const lng=unprojLng(cx,view.z), lat=unprojLat(cy,view.z);
    const ncx=projX(lng,nz)-(sx-w/2), ncy=projY(lat,nz)-(sy-h/2);
    setView(unprojLat(ncy,nz), unprojLng(ncx,nz), nz);
  }
  function fitZoom(points,pad,maxZ){
    let minLat=90,maxLat=-90,minLng=180,maxLng=-180;
    points.forEach(p => { minLat=Math.min(minLat,p[0]); maxLat=Math.max(maxLat,p[0]); minLng=Math.min(minLng,p[1]); maxLng=Math.max(maxLng,p[1]); });
    let z;
    for (z=Math.min(maxZ,MAX_Z); z>MIN_Z; z--){
      const sw=projX(maxLng,z)-projX(minLng,z), sh=projY(minLat,z)-projY(maxLat,z);
      if (sw<=w-2*pad && sh<=h-2*pad) break;
    }
    return {z, lat:(minLat+maxLat)/2, lng:(minLng+maxLng)/2, minLat, maxLat, minLng, maxLng};
  }
  function fit(points,maxZ){
    if (!w||!h) measure();
    if (!points.length) points=[RI_BOUNDS[0], RI_BOUNDS[1]];
    const f = fitZoom(points,48,maxZ||15);
    const zz=f.z;
    const cx=(projX(f.minLng,zz)+projX(f.maxLng,zz))/2, cy=(projY(f.minLat,zz)+projY(f.maxLat,zz))/2;
    setView(unprojLat(cy,zz), unprojLng(cx,zz), zz);
  }

  function positionPopup(){
    if (!popupAnchor || popupEl.hidden) return;
    const o=origin();
    const sx=Math.round(projX(popupAnchor.lng,view.z))-o.x, sy=Math.round(projY(popupAnchor.lat,view.z))-o.y;
    const pw=popupEl.offsetWidth, ph=popupEl.offsetHeight;
    const left=Math.max(8, Math.min(w-pw-8, sx-pw/2));
    let top=sy-ph-22; if (top<8) top=sy+22; if (top+ph>h-8) top=Math.max(8,h-ph-8);
    popupEl.style.transform = "translate("+Math.round(left)+"px,"+Math.round(top)+"px)";
  }
  function closePopup(returnFocus){
    const key = popupAnchor && popupAnchor.key;
    popupEl.hidden=true; popupEl.innerHTML=""; popupAnchor=null;
    if (activeKey){ activeKey=null; const a=markerPane.querySelector(".tm-pin.active"); if (a) a.classList.remove("active"); }
    if (returnFocus && key){
      const pin = markerPane.querySelector('.tm-pin[data-key="'+(window.CSS && CSS.escape ? CSS.escape(key) : String(key).replace(/"/g,'\\"'))+'"]');
      if (pin) pin.focus(); else root.focus();
    }
  }
  function showPopup(html,lat,lng,key,label){ hideTip();
    const prev = markerPane.querySelector(".tm-pin.active"); if (prev) prev.classList.remove("active");
    activeKey = key||null; popupAnchor = {lat,lng,key:key||null};
    popupEl.innerHTML = '<button type="button" class="tm-popup-close" aria-label="Close">×</button>' + html;
    popupEl.setAttribute("aria-label", label||"Details");
    popupEl.hidden=false;
    if (key){ const s=shown.filter(x => x.item && x.item.key===key)[0]; if (s) s.el.classList.add("active"); }
    positionPopup();
    const first = popupEl.querySelector(".pop-btn, .pop-list button") || popupEl.querySelector(".tm-popup-close");
    if (first) first.focus({preventScroll:true});
  }
  function openPopupFor(item){ showPopup(cb.popupHtml(item.key), item.lat, item.lng, item.key, item.label); }

  function clusterClick(s){
    const pts = s.members.map(m => [m.lat, m.lng]);
    if (view.z >= MAX_Z){
      const html = '<div class="pop-name">'+s.members.length+' homes at this spot</div><ul class="pop-list">' +
        s.members.map(m => '<li><button type="button" data-pop-facility="'+escapeHtml(m.key)+'">'+escapeHtml(m.label)+'</button></li>').join('') + '</ul>';
      let lat=0,lng=0; s.members.forEach(m => { lat+=m.lat; lng+=m.lng; });
      showPopup(html, lat/s.members.length, lng/s.members.length, null, "Homes at this spot");
      popupAnchor.members = true;
      return;
    }
    const f = fitZoom(pts,70,MAX_Z);
    const nz = Math.max(view.z+1, f.z);
    const cx=(projX(f.minLng,nz)+projX(f.maxLng,nz))/2, cy=(projY(f.minLat,nz)+projY(f.maxLat,nz))/2;
    closePopup(false);
    setView(unprojLat(cy,nz), unprojLng(cx,nz), nz);
    root.focus({preventScroll:true});
  }

  markerPane.addEventListener("click", e => {
    const b = e.target.closest ? e.target.closest("button") : null;
    if (!b || !b._s) return;
    if (b._s.members) clusterClick(b._s); else openPopupFor(b._s.item);
  });
  popupEl.addEventListener("click", e => {
    const t = e.target;
    if (t.closest(".tm-popup-close")){ closePopup(true); return; }
    const open = t.closest("[data-open-facility]");
    if (open){ cb.open(open.getAttribute("data-open-facility")); return; }
    const one = t.closest("[data-pop-facility]");
    if (one){
      const key = one.getAttribute("data-pop-facility");
      const item = items.filter(x => x.key===key)[0];
      if (item){ closePopup(false); setView(item.lat, item.lng, view.z); openPopupFor(item); }
    }
  });
  zin.addEventListener("click", () => zoomTo(view.z+1, w/2, h/2));
  zout.addEventListener("click", () => zoomTo(view.z-1, w/2, h/2));

  let pointers={}, drag=null, pinch=null;
  function pointerCount(){ return Object.keys(pointers).length; }
  function localXY(e){ const r=root.getBoundingClientRect(); return {x:e.clientX-r.left, y:e.clientY-r.top}; }
  function ignoreTarget(t){ return t.closest && t.closest(".tm-ctl, .tm-popup, .tm-pin, .tm-cluster, .tm-attr"); }
  root.addEventListener("pointerdown", e => {
    if (ignoreTarget(e.target)) return;
    if (e.pointerType==="mouse" && e.button!==0) return; hideTip();
    try { root.setPointerCapture(e.pointerId); } catch(err){}
    pointers[e.pointerId] = {x:e.clientX, y:e.clientY};
    const n = pointerCount();
    if (n===1){ drag={x:e.clientX,y:e.clientY,moved:0}; pinch=null; }
    else if (n===2){ const ids=Object.keys(pointers), a=pointers[ids[0]], b=pointers[ids[1]];
      pinch = {d:Math.hypot(a.x-b.x,a.y-b.y)||1, scale:1}; drag=null; }
  });
  root.addEventListener("pointermove", e => {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = {x:e.clientX, y:e.clientY};
    if (pinch && pointerCount()===2){
      const ids=Object.keys(pointers), a=pointers[ids[0]], b=pointers[ids[1]];
      const d=Math.hypot(a.x-b.x,a.y-b.y)||1;
      pinch.scale *= d/pinch.d; pinch.d=d;
      const r=root.getBoundingClientRect(), mx=(a.x+b.x)/2-r.left, my=(a.y+b.y)/2-r.top;
      if (pinch.scale>1.5){ zoomTo(view.z+1, mx, my); pinch.scale=1; }
      else if (pinch.scale<0.67){ zoomTo(view.z-1, mx, my); pinch.scale=1; }
    } else if (drag){
      const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
      drag.x=e.clientX; drag.y=e.clientY; drag.moved += Math.abs(dx)+Math.abs(dy);
      if (drag.moved>4) root.classList.add("dragging");
      panBy(-dx,-dy);
    }
  });
  function endPointer(e){
    if (!pointers[e.pointerId]) return;
    delete pointers[e.pointerId];
    if (drag && pointerCount()===0){ if (drag.moved<=4 && e.type==="pointerup") closePopup(false); }
    if (pointerCount()<2) pinch=null;
    if (pointerCount()===0){ drag=null; root.classList.remove("dragging"); }
  }
  root.addEventListener("pointerup", endPointer);
  root.addEventListener("pointercancel", endPointer);
  root.addEventListener("dblclick", e => { if (ignoreTarget(e.target)) return; const p=localXY(e); zoomTo(view.z+1, p.x, p.y); });
  let lastWheel=0, hintTimer=0;
  root.addEventListener("wheel", e => {
    if (!(e.ctrlKey || e.metaKey)){ hint.classList.add("show"); clearTimeout(hintTimer); hintTimer=setTimeout(()=>hint.classList.remove("show"),1400); return; }
    e.preventDefault();
    const now=Date.now(); if (now-lastWheel<220) return; lastWheel=now;
    const p=localXY(e); zoomTo(view.z + (e.deltaY<0?1:-1), p.x, p.y);
  }, {passive:false});
  root.addEventListener("keydown", e => {
    if (e.key==="Escape" && popupAnchor){ closePopup(true); e.stopPropagation(); return; }
    if (e.target!==root) return;
    const step=100;
    switch(e.key){
      case "ArrowLeft": panBy(-step,0); break;
      case "ArrowRight": panBy(step,0); break;
      case "ArrowUp": panBy(0,-step); break;
      case "ArrowDown": panBy(0,step); break;
      case "+": case "=": zoomTo(view.z+1, w/2, h/2); break;
      case "-": case "_": zoomTo(view.z-1, w/2, h/2); break;
      default: return;
    }
    e.preventDefault();
  });
  root.addEventListener("scroll", () => { root.scrollLeft=0; root.scrollTop=0; });
  markerPane.addEventListener("focusin", e => {
    const b=e.target; if (!b || !b._s) return;
    const o=origin(), sx=b._s.wx-o.x, sy=b._s.wy-o.y, edge=30;
    if (sx<edge || sx>w-edge || sy<edge || sy>h-edge) panBy(sx-w/2, sy-h/2);
  });
  if (window.ResizeObserver) new ResizeObserver(measure).observe(root);
  else window.addEventListener("resize", measure);
  measure();

  return {
    setMarkers(arr){ items=arr; rebuildMarkers(); schedule(); },
    fit, setView, resize: measure, closePopup,
    setMe(loc){
      me=loc;
      if (loc && !meEl){ meEl=mk("div","tm-me"); meEl.setAttribute("aria-hidden","true"); markerPane.appendChild(meEl); }
      if (!loc && meEl){ meEl.parentNode && meEl.parentNode.removeChild(meEl); meEl=null; }
      schedule();
    }
  };
}
const MET = {}; D.metrics.forEach(m => MET[m.key] = m);
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// ---------- helpers
function h(tag, attrs, ...kids){
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs){
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)){ if (c == null || c === false) continue; el.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return el;
}
const svgNS = "http://www.w3.org/2000/svg";
function s(tag, attrs){ const el = document.createElementNS(svgNS, tag); for (const k in attrs) el.setAttribute(k, attrs[k]); return el; }
const num = v => (v === null || v === undefined || v === "" || isNaN(+v)) ? null : +v;
const mlabel = m => m ? MON[+m.slice(5,7)-1] + " " + m.slice(0,4) : "";
const dlabel = d => { if (!d) return ""; const [y,mo,da] = d.split("-"); return MON[+mo-1] + " " + (+da) + ", " + y; };
const fmt = (v, dp=2) => v == null ? "–" : (+v).toLocaleString("en-US", {minimumFractionDigits:dp, maximumFractionDigits:dp});
const money = v => v == null ? "–" : "$" + Math.round(v).toLocaleString("en-US");
// Sales and changes of control come from the sales site, which follows RIDOH's list of reviews.
// It publishes sales.json: for each home, pending applications and every completed sale, newest first.
const SALES_URL = "https://snfsales.abc-ri.org/";
let SALES = null;
const salesReady = fetch(SALES_URL + "sales.json", {cache:"no-cache"}).then(r => r.ok ? r.json() : null).then(j => (SALES = j)).catch(() => null);
// Property owner from the Facility extras sheet: the owner's name, then a "Source" link
// (property_owner_source, or a web address typed into the owner cell itself).
function propertyOwner(x){
  const raw = String(x.property_owner || "");
  const inText = (raw.match(/https?:\/\/\S+/) || [])[0];
  const src = String(x.property_owner_source || "").trim() || inText;
  const name = raw.replace(/https?:\/\/\S+/, " ").replace(/\s*\($/, "").replace(/\s+/g, " ").trim();
  return [h("span",{text:name}), src ? [" (", h("a",{href:src,target:"_blank",rel:"noopener",text:"Source"}), ")"] : null];
}
function saleLines(ccn){
  const all = ((SALES && SALES.homes) || {})[ccn] || [];
  const done = all.find(e => !e.pending);   // sales.json lists every sale, newest first; show only the newest completed one
  const evs = all.filter(e => e.pending).concat(done ? [done] : []);
  return evs.map(e => {
    const who = e.buyer || "a new owner";
    const when = e.pending ? "Application filed " + dlabel(e.date)
      : e.date_note === "CMS takeover date" ? "New operator from " + dlabel(e.date)
      : e.date_note === "Approximate date" ? "About " + dlabel(e.date)
      : "State decision " + dlabel(e.date);
    return h("div",{class:"sale-line"},
      h("div",{text:(e.pending ? "Pending sale to " : "Sold to ") + who}),
      h("div",{class:"small",text:when}),
      e.mgmt_start ? h("div",{class:"small",text:"Buyer managing the home since " + dlabel(e.mgmt_start)}) : null);
  });
}
// Who was running the home when, from sales.json. Used for the owner headers in the Inspections list
// and the change-of-owner lines on the charts. Same rule as the sales site: an owner's time starts on
// the date it took over management when that came before the sale, otherwise on the sale date. A
// pending sale counts only once the buyer is managing the home, and a sale decided after the newest CMS
// file (with no management date) is not counted yet. Newest first; empty until sales.json loads.
const dayBefore = d => { const [y,m,da] = d.split("-").map(Number); return new Date(Date.UTC(y, m-1, da-1)).toISOString().slice(0,10); };
function ownerEras(ccn){
  const all = ((SALES && SALES.homes) || {})[ccn] || [];
  const starts = [];
  all.forEach(e => {
    if (!e.date) return;
    if (e.pending && !e.mgmt_start) return;
    if (!e.pending && !e.mgmt_start && e.date > LATEST + "-31") return;
    const start = e.pending ? e.mgmt_start : (e.mgmt_start && e.mgmt_start < e.date ? e.mgmt_start : e.date);
    starts.push({buyer: e.buyer || "A new owner", start, e});
  });
  starts.sort((a,b) => a.start < b.start ? 1 : a.start > b.start ? -1 : 0);
  const eras = [];
  starts.forEach(s => {   // two applications for one deal (operations and real estate) are one owner's time
    const prev = eras[eras.length-1];
    if (prev && prev.buyer === s.buyer){ prev.start = s.start; prev.sales.push(s.e); }
    else eras.push({buyer:s.buyer, start:s.start, sales:[s.e]});
  });
  eras.forEach((er,i) => {
    er.end = i ? dayBefore(eras[i-1].start) : null;
    er.approx = er.sales.some(e => e.date_note === "Approximate date" && e.date === er.start);
    er.mgmt = er.sales.some(e => e.mgmt_start && e.mgmt_start === er.start);   // its time starts on a management date
  });
  return eras;
}
function eraTitle(er){
  if (er.approx) return `${er.buyer}, since about ${mlabel(er.start.slice(0,7))}`;
  return er.end ? `${er.buyer}, ${dlabel(er.start)} to ${dlabel(er.end)}` : `${er.buyer}, since ${dlabel(er.start)}`;
}
function eraNotes(er){
  const out = [];
  const mg = er.sales.map(e => e.mgmt_start).filter(Boolean).sort()[0];
  const sale = er.sales.filter(e => !e.pending).slice(-1)[0];
  const pend = er.sales.some(e => e.pending);
  if (mg && (pend || !sale || mg < sale.date)) out.push(`Took over management ${dlabel(mg)}.`);
  if (sale){
    if (sale.date_note === "RIDOH decision date") out.push(`Sale approved by the state ${dlabel(sale.date)}.`);
    else if (sale.date_note === "Approximate date") out.push(`Took over ownership about ${mlabel(sale.date.slice(0,7))}.`);
    else out.push(`Took over ownership ${dlabel(sale.date)}.`);
  }
  if (pend) out.push("Its purchase is pending with the state.");
  return out;
}
// Lines on the "Over time" chart: the owner changes above when sales.json has loaded, otherwise CMS operator name changes.
function ownerMarkers(ccn){
  const eras = ownerEras(ccn);
  if (!eras.length) return null;
  return eras.slice().reverse().map(er => ({month: er.start.slice(0,7), label: er.buyer + (er.mgmt ? " took over management" : " took over ownership")}));
}
// "New owner or manager in the past year": the newest owner change in the sales records, if it began in
// the last 12 months. Counts from the management date when that came first, like the inspection headings.
// (CMS's own records missed most of these: Crystal Lake kept its operating company's name when it sold.)
function recentOwnerChange(ccn){
  const f = byCCN[ccn]; if (!f || f.status !== "Open") return null;
  const er = ownerEras(ccn)[0]; if (!er) return null;
  const cut = new Date(); cut.setFullYear(cut.getFullYear() - 1);
  return er.start >= cut.toISOString().slice(0,10) ? er : null;
}
const NEWOWNER_TAG = "New owner or manager in the past year";
function newOwnerText(er){
  return h("p",{class:"small",style:"margin:6px 0 0;max-width:70ch"},
    h("span",{text:`${NEWOWNER_TAG}: ${er.buyer}${/\.$/.test(er.buyer) ? "" : "."}`}), ...eraNotes(er).flatMap(t => [" ", h("span",{text:t})]));
}
const mi = m => +m.slice(0,4)*12 + (+m.slice(5,7)-1);
// Quarterly quality measures: "2026Q2" <-> "2026-06" (the quarter's last month), and the quarter axis their charts use,
// from the first quarter of 2019 (when the monthly records start) through the newest quarter CMS has published.
const qToM = q => q.slice(0,4) + "-" + String(+q.slice(-1)*3).padStart(2,"0");
const qLabel = m => "Q" + Math.ceil(+m.slice(5,7)/3) + " " + m.slice(0,4);
const QM_AXIS = (() => { let last = "2019Q1"; Object.values(D.qm_ri||{}).forEach(p => p.forEach(([q]) => { if (q > last) last = q; }));
  const out = []; for (let y = 2019; y <= +last.slice(0,4); y++) for (let k = 1; k <= 4; k++){ const q = y + "Q" + k; if (q <= last) out.push(qToM(q)); } return out; })();
const monthsAgo = (ym, n) => { let y = +ym.slice(0,4), mo = +ym.slice(5,7)-1-n; y += Math.floor(mo/12); mo = ((mo%12)+12)%12; return y + "-" + String(mo+1).padStart(2,"0") + "-01"; };
const phone = p => { p = String(p||"").replace(/\D/g,""); return p.length===10 ? `(${p.slice(0,3)}) ${p.slice(3,6)}-${p.slice(6)}` : p; };
const ser = (ccn, key) => (D.series[ccn] && D.series[ccn][key]) || [];
const at = (ccn, key, i) => { const a = ser(ccn,key); return i>=0 && i<a.length ? a[i] : null; };
function lastVal(arr){ for (let i=arr.length-1;i>=0;i--) if (arr[i]!=null) return [arr[i], i]; return [null,-1]; }
function idxMonthsAgo(n){ const t = mi(LATEST)-n; let best=-1; M.forEach((m,i)=>{ if (mi(m)<=t) best=i; }); return best; }
const I12 = idxMonthsAgo(12), I36 = idxMonthsAgo(36);
function riAvg(key){ const a = D.avg.RI && D.avg.RI[key]; const c = D.avg.RI_calc && D.avg.RI_calc[key];
  if (!a) return c || []; return a.map((v,i)=> v!=null ? v : (c ? c[i] : null)); }
function usAvg(key){ return (D.avg.NATION && D.avg.NATION[key]) || []; }
// CMS updates staffing figures once a quarter, and they lag the release by about six months:
// releases in Jan to Mar carry payroll data for Jul to Sep of the year before, Apr to Jun releases carry Oct to Dec,
// Jul to Sep releases carry Jan to Mar, and Oct to Dec releases carry Apr to Jun. (Checked against every release since
// 2023: the staffing figures never change within a release quarter.) staffQ gives the payroll quarter as year*4 + (0 to 3).
function staffQ(m){ const y = +m.slice(0,4), rq = Math.floor((+m.slice(5,7)-1)/3); return rq < 2 ? (y-1)*4 + rq + 2 : y*4 + rq - 2; }
function staffQRange(a, b){ const st = ["Jan","Apr","Jul","Oct"], en = ["Mar","Jun","Sep","Dec"];
  return st[a%4] + " " + Math.floor(a/4) + " to " + en[b%4] + " " + Math.floor(b/4); }
// 12-month average: the simple average of the last 4 quarters of payroll data, ending with the quarter in the latest release.
// Each quarter's figure is taken from the newest release that carries it. n is how many of the 4 quarters CMS has.
function avg12(ccn, key){
  if (LI < 0) return null;
  const arr = ser(ccn, key), lastQ = staffQ(M[LI]), byQ = {};
  for (let i = 0; i <= LI; i++){ if (arr[i] == null) continue; const q = staffQ(M[i]); if (q > lastQ-4) byQ[q] = arr[i]; }
  const vals = Object.values(byQ);
  if (!vals.length) return null;
  return {v: vals.reduce((a,b)=>a+b,0)/vals.length, n: vals.length, from: lastQ-3, to: lastQ};
}
const ADJ12 = {};
let ADJ12_RI = null;
function adj12(ccn){ if (!(ccn in ADJ12)) ADJ12[ccn] = avg12(ccn, "adj_hprd"); return ADJ12[ccn]; }
function adj12RI(){
  if (ADJ12_RI === null){
    const vals = FAC.filter(g => g.ccn && g.status === "Open").map(g => adj12(g.ccn)).filter(a => a && a.n === 4).map(a => a.v);
    ADJ12_RI = vals.length ? vals.reduce((a,b)=>a+b,0)/vals.length : NaN;
  }
  return isNaN(ADJ12_RI) ? null : ADJ12_RI;
}
function pips(r, lg){ const cc = r==null ? "" : r<=2 ? " r-bad" : r===3 ? " r-warn" : " r-good"; const w = h("span",{class:"pips"+(lg?" lg":"")+cc, "aria-hidden":"true"}); for (let i=1;i<=5;i++) w.append(h("i",{class: r!=null && i<=r ? "f":""})); return w; }
// CMS's own words for each star level (Care Compare; HHS: 5 stars is "much above average", 1 star "much below average")
const STAR_WORDS = {5:"Much above average", 4:"Above average", 3:"Average", 2:"Below average", 1:"Much below average"};
function starKey(){
  return h("div",{class:"star-key"}, h("strong",{text:"Star ratings from CMS (5 is best):"}),
    [5,4,3,2,1].map(n => h("span",{class:"rating"}, pips(n), h("span",{text: n + " " + (n===1?"star":"stars") + ": " + STAR_WORDS[n]}))),
    h("span",{text:"Green is above average, yellow is average, and red is below average."}));
}
function ratingEl(r, lg, reason){ return r==null ? h("span",{class:"small",title:reason||undefined,text:"Not rated"}) : h("span",{class:"rating", title: r+" of 5 stars"}, pips(r,lg), h("span",{class:"num", text: r})); }
function notRatedReason(f, i){
  if ((f.x||{}).not_in_cms) return "Not certified by Medicare or Medicaid, so CMS doesn't publish a rating for this home.";
  if ((ser(f.ccn,"sff"))[i]==="SFF") return "Special Focus Facilities don't get a CMS star rating while in the program.";
  if (f.status!=="Open") return "This home is closed; CMS no longer publishes a rating for it.";
  return "CMS hasn't published a rating for this period.";
}
// Overall stars with a Special Focus Facility counted as 0 (CMS gives it no rating; ABC-RI counts it as 0).
function overallStars(f){
  const v = at(f.ccn,"overall",LI);
  return v==null && (ser(f.ccn,"sff"))[LI]==="SFF" ? 0 : v;
}
// The same reasons, short enough to show under "Not rated" in the home list (not only on hover).
function notRatedShort(f){
  if ((f.x||{}).not_in_cms) return "Not certified";
  if ((ser(f.ccn,"sff"))[LI]==="SFF") return "Special Focus";
  if (f.status!=="Open") return "Closed";
  return "No rating this month";
}
function sevClass(c){ if (!c) return "s1"; if ("ABC".includes(c)) return "s1"; if ("DEF".includes(c)) return "s2"; if ("GHI".includes(c)) return "s3"; return "s4"; }
const SEVTXT = {s1:"Minimal harm potential", s2:"Potential for more than minimal harm", s3:"Actual harm", s4:"Immediate jeopardy"};
// CMS's own claims-based measure set (from Medicare claims, not facility-submitted assessments); every other
// quality measure here comes from the MDS, the resident assessment each home's own staff completes.
const QM_CLAIMS_BASED = new Set(["521","551","552"]);
const SFFTXT = {SFF:"Special Focus Facility: one of the few homes CMS has singled out for a long record of serious problems. It is inspected at least every six months and faces tougher penalties until it improves.",
  cand:"Special Focus candidate: on CMS's monthly list of the homes with the worst inspection records in the state. New Special Focus Facilities are chosen from this list."};
// Daily payroll staffing (PBJ): the newest quarter saved in data.js
const PBJ_KEY = Object.keys(D).filter(k => /^pbj_q[1-4]_\d{4}$/.test(k)).sort((a,b) => a.slice(-4)+a[5] < b.slice(-4)+b[5] ? -1 : 1).pop() || "";
const PBJ_Q = PBJ_KEY ? "Q" + PBJ_KEY[5] + " " + PBJ_KEY.slice(-4) : "";
const PBJ_MONTHS = PBJ_KEY ? (q => ["Jan","Apr","Jul","Oct"][q-1] + " " + PBJ_KEY.slice(-4) + " to " + ["Mar","Jun","Sep","Dec"][q-1] + " " + PBJ_KEY.slice(-4))(+PBJ_KEY[5]) : "";
const GAP_HPRD = 1.5;   // a day under this many nurse hours per resident is almost always missing payroll data
const CONTRACT_TXT = `High contract staffing: 10% or more of the home's nurse staff hours came from contract or agency staff, ${PBJ_Q}.`;
const WEEKEND_TXT = `Weekend staffing drop: nurse staffing on weekends was at least 20% lower than on weekdays, ${PBJ_Q}.`;
const SELF_TXT = "Self-reported: from the facility's own resident assessments (MDS), completed by the home's own staff, and not independently verified the way Medicare claims data is.";
function scopeTxt(c){ if (!c) return ""; if ("ADGJ".includes(c)) return "isolated (one or a few residents)"; if ("BEHK".includes(c)) return "a pattern (more than a few residents)"; return "widespread (many residents)"; }
const L = D.links || {};
const pdfUrl = (ccn, kind, d) => (L.pdf||"").replace("{ccn}",ccn).replace("{kind}",kind).replace("{date}",d);
// RIDOH's own inspection reports for homes CMS has no data on (ridoh-reports.js)
// Why a report is most serious: which of the assisted living site's most serious rules applies (rule 1, RIDOH's own list, covers assisted living only)
const RIDOH_BASIS = {2:"Most serious under rule 2: the same kind of failure RIDOH listed as immediate jeopardy level at an assisted living residence.", 3:"Most serious under rule 3: a resident died or was seriously injured, and the report ties it to a failure by the home."};
const RIDOH_TIER = {most_serious:["Most serious","chip bad"], serious:["Serious","chip warn"], minor:["Minor","chip good"]};
function ridohReports(lic){
  const home = ((window.RIDOH_NH_REPORTS||{}).homes||{})[String(lic||"").trim()];
  const sec = h("section",{id:"ridoh-reports"}, h("h2",{text:"State inspection reports"}));
  if (!home || !home.reports.length){
    sec.append(h("p",{class:"small",text:"We have not added RIDOH's inspection reports for this home yet."}));
    return sec;
  }
  const reps = home.reports, cut3 = new Date(Date.now() - 3*365.25*864e5).toISOString().slice(0,10);
  const recent = reps.filter(r => r.date >= cut3), withF = recent.filter(r => !r.no_findings);
  const nTier = t => recent.filter(r => r.tier === t).length;
  const counts = [["most_serious","most serious"],["serious","serious"],["minor","minor"]].filter(([t]) => nTier(t)).map(([t,w]) => nTier(t) + " " + w);
  sec.append(
    h("p",{class:"small",style:"max-width:75ch"}, "RIDOH inspects every licensed nursing home once a year and when someone files a complaint. RIDOH also does off-site reviews, checking documents to confirm that problems it found were fixed. ABC-RI summarizes each report in plain language from the inspectors' findings. Each finding starts with RIDOH's regulation tag (for example M595). Open RIDOH's report for the full text."),
    h("p",{class:"small",style:"max-width:75ch"}, h("span",{text:"Levels are ABC-RI's own judgment, not RIDOH's. RIDOH does not rate its findings by how serious they are, so we rate these reports by the same written rules we use for assisted living inspections. A report gets the level of its most serious finding."}), " ",
      h("a",{href:"https://alinspections.abc-ri.org/#how-we-rate",target:"_blank",rel:"noopener",text:"How we decide most serious, serious, or minor"})),
    h("p",{style:"font-size:14.5px;max-width:75ch"}, h("strong",{text:"Last 3 years: "}),
      `${recent.length} report${recent.length===1?"":"s"}, ${withF.length} with problems found` + (counts.length ? ` (${counts.join(", ")})` : "") + "."));
  const list = h("div",{class:"card"});
  let shown = 0; const PAGE = 8;
  const more = h("button",{class:"morebtn",type:"button"});
  const add = () => {
    reps.slice(shown, shown+PAGE).forEach(r => {
      const tier = RIDOH_TIER[r.tier];
      list.append(h("div",{class:"survey"},
        h("div",{class:"survey-h"}, h("h3",{class:"num",text:dlabel(r.date)}),
          h("span",{class:"small",text: r.type + (r.no_findings ? "" : ` · ${r.paragraphs.length} finding${r.paragraphs.length===1?"":"s"}`)}),
          tier ? h("span",{class:tier[1],text:tier[0]}) : null,
          h("span",{class:"small"}, h("a",{href:r.link,target:"_blank",rel:"noopener",text:"RIDOH's report"}))),
        h("p",{class:"rr-head",text:r.headline}),
        (r.tier === "most_serious" && r.basis && r.basis.length) ? h("p",{class:"small",style:"font-style:italic;margin:4px 0 0",text:r.basis.map(b => RIDOH_BASIS[b] || "").join(" ")}) : null,
        r.paragraphs.length ? h("ul",{class:"rr-list"}, r.paragraphs.map(p => { const i = p.indexOf(" / ");
          return h("li",null, h("strong",{text: i > 0 ? p.slice(0,i) : p}), i > 0 ? ". " + p.slice(i+3) : ""); })) : null));
    });
    shown += PAGE;
    more.hidden = shown >= reps.length;
    more.textContent = `Show more reports (${reps.length - shown} more)`;
  };
  more.addEventListener("click", add);
  add();
  sec.append(list, more, h("p",{class:"small",text:`Reports from RIDOH's public folders. Summaries updated ${dlabel((window.RIDOH_NH_REPORTS||{}).updated)}.`}));
  return sec;
}
function harmSummary(ccn, r){ return (D.harm_summaries||{})[ccn+"|"+r[0]+"|"+r[1]] || null; }
function pbjInfo(ccn){ return (D[PBJ_KEY]||{})[ccn] || null; }

function newOwnerBullet(er){ return `This home has had a new owner or manager since ${dlabel(er.start)}, so its record under current management is short.`; }
function thingsToKnow(f, ccn, overall, st, sffNow, abuseNow, pbj, newOperator){
  const bullets = [];
  if (sffNow==="SFF") bullets.push("This is a Special Focus Facility, selected for a persistent record of serious problems. CMS gives Rhode\u00a0Island one Special Focus Facility slot, filled from the homes with the worst inspection records in the state.");
  else if (sffNow) bullets.push("CMS has flagged this home as a Special Focus Facility candidate, meaning it's on a watch list for poor performance.");
  if (abuseNow) bullets.push("This home carries CMS's abuse icon, meaning it was cited for abuse, neglect, or a related form of harm to a resident.");
  if (st.ij3) bullets.push(`Inspectors found ${st.ij3} immediate jeopardy citation${st.ij3===1?"":"s"} here in the past 3 years. Immediate jeopardy is CMS's most serious level: a resident was seriously harmed, or was likely to be.`);
  if (overall!=null && overall<=2) bullets.push(`Its overall CMS rating is ${overall} of 5 stars, below average.`);
  const harmOnly = (st.harm3||0) - (st.ij3||0);
  if (st.ij3 && harmOnly>0) bullets.push(`Inspectors also found ${harmOnly} citation${harmOnly===1?"":"s"} where a resident was actually harmed in the past 3 years.`);
  else if (!st.ij3 && st.harm3) bullets.push(`Inspectors found ${st.harm3} citation${st.harm3===1?"":"s"} where a resident was actually harmed in the past 3 years.`);
  if (pbj && pbj.contract_pct!=null && pbj.contract_pct>=10) bullets.push(`${fmt(pbj.contract_pct,0)}% of nurse staff hours this quarter came from contract or agency staff rather than the home's own employees, a higher share than most RI homes.`);
  if (pbj && pbj.weekend_drop_pct!=null && pbj.weekend_drop_pct>=20) bullets.push(`Staffing drops sharply on weekends here, about ${fmt(pbj.weekend_drop_pct,0)}% lower than weekdays this quarter.`);
  if (newOperator) bullets.push(newOwnerBullet(newOperator));
  if (st.fines3) bullets.push(`CMS fined this home ${money(st.fines3)} in the past 3 years.`);
  if (!bullets.length){
    bullets.push(overall!=null && overall>=4 ? `Rated ${overall} of 5 stars overall, with no major red flags in the data on this page.` : "No major red flags turned up in the data on this page. See the sections below for the full picture.");
  }
  return bullets.slice(0,5);
}
function citationLink(ccn, r){
  // the official report that contains this citation (health citations Care Compare still lists)
  if (r[5]!=="H" || !r[7] || r[8]) return null;   // r[8]: Care Compare no longer has that inspection's report
  const sv = (D.surveys[ccn]||[]).filter(x=>x[0]===r[0] && x[2]).map(x=>x[1]);
  let kind = null;
  if (r[3] && (sv.includes("C") || !sv.includes("S"))) kind = "complaint-inspection";
  else if (sv.includes("S") || !sv.length) kind = "health-inspection";
  else if (sv.includes("C")) kind = "complaint-inspection";
  if (!kind) return null;
  return [" · ", h("a",{href:pdfUrl(ccn,kind,r[0]),target:"_blank",rel:"noopener",text:"See it in the report"})];
}
function reportLinks(ccn, d, rows){
  const sv = (D.surveys[ccn]||[]).filter(x=>x[0]===d && x[2]);
  let std = sv.some(x=>x[1]==="S"), cmp = sv.some(x=>x[1]==="C");
  if (!sv.length && rows){ const listed = rows.filter(r=>r[5]==="H" && r[7]); std = listed.some(r=>!r[3]); cmp = !std && listed.some(r=>r[3]); }
  const out = [];
  if (std) out.push(h("a",{href:pdfUrl(ccn,"health-inspection",d),target:"_blank",rel:"noopener",text:"Read the inspection report"}));
  if (cmp) out.push(h("a",{href:pdfUrl(ccn,"complaint-inspection",d),target:"_blank",rel:"noopener",text: std ? "Complaint report" : "Read the complaint report"}));
  return out;
}
function delta(now, then, better, dp=0, unit=""){
  if (now==null || then==null) return null;
  const d = now - then; if (Math.abs(d) < (dp? 0.005 : 0.5)) return h("span",{class:"delta same",text:"no change"});
  const good = better==="up" ? d>0 : better==="down" ? d<0 : null;
  return h("span",{class:"delta " + (good==null ? "same" : good ? "up" : "down"), text:(d>0?"▲ +":"▼ ") + fmt(d,dp).replace("-","") + unit});
}

// 3-year counts
const CUT3 = (+LATEST.slice(0,4)-3) + LATEST.slice(4) + "-01";
// Citations from the last three years that CMS's newest release no longer lists (see build.py, November 28, 2026).
// "aged": r[8] is set. Care Compare shows only a home's three newest standard inspections, so it dropped these,
//   but they were never withdrawn and r[7] still counts them. They show with a note.
// "removed": a health citation at an open home that CMS took off while it was still inside that window, which
//   can happen after a dispute. Not counted anywhere; shown grayed with a note in a home's list of inspections.
function dropReason(ccn, r){
  if (r[8]) return "aged";
  if (r[7] || r[5] !== "H" || r[0] < CUT3) return null;
  const f = FAC.find(x => x.ccn === ccn);
  return f && /^Open/.test(f.status) ? "removed" : null;
}
const DROP_NOTE = {
  removed: "CMS no longer lists this citation, which can happen after a dispute. It is not counted on this site.",
  aged: "Care Compare no longer shows this citation, because the home has had three newer standard inspections. It is still counted on this site."
};
const STATS = {};
FAC.forEach(f => {
  if (!f.ccn) return;
  const c = (D.citations[f.ccn]||[]).filter(r => r[0] >= CUT3 && r[5]==="H" && r[7]);
  const p = (D.penalties[f.ccn]||[]).filter(r => r[0] >= CUT3 && r[5]===1);
  STATS[f.ccn] = {
    cit3: c.length, harm3: c.filter(r => "GHIJKL".includes(r[2])).length, ij3: c.filter(r=>"JKL".includes(r[2])).length,
    compl3: c.filter(r=>r[3]).length, fines3: p.filter(r=>r[1]==="Fine").reduce((a,r)=>a+(r[2]||0),0), nfines3: p.filter(r=>r[1]==="Fine").length
  };
});
// Repeat problems: the same kind of problem cited at 3 or more inspections (distinct survey dates) in
// the 3 years counted above, using CMS's citation tags. The assisted living site has the same groups,
// sorted by hand from RIDOH's findings. Every string here has a Spanish entry in i18n-es.js.
const REPEAT_MIN = 3;
const REPEAT_CATS = [
  {k:"med", label:"Medication errors", tags:["F0759","F0760"],
   ask:["How do nurses confirm a resident's identity before giving medications? What does your training around medication administration look like?"]},
  {k:"acc", label:"Accidents and supervision (falls, wandering, elopement)", tags:["F0689"],
   ask:["How are wander alarms checked, and are every exit, stairwell, and elevator covered?",
        "If the care plan says two staff for a transfer, what happens when only one is free?"]},
  {k:"care", label:"Assessments and care plans", tags:["F0636","F0637","F0641","F0655","F0656","F0657"],
   ask:["How do you make sure a resident's care plan is updated when their needs change, and how is the family involved?"]},
  {k:"abuse", label:"Abuse, neglect, and resident-to-resident harm", tags:["F0600","F0602","F0603","F0606","F0607","F0609","F0610"],
   ask:["What do you do to protect residents from a resident who is aggressive or wanders into rooms?",
        "How do you screen and supervise staff, and how quickly do you report suspected abuse?"]},
  {k:"kitchen", label:"Kitchen and food safety", tags:["F0805","F0808","F0812","F0813","F0814"],
   ask:["Who checks that the kitchen is clean and that each resident gets the diet the doctor ordered?"]},
  {k:"infection", label:"Infection control", tags:["F0880"],
   ask:["How do you check that staff wash their hands and use protective gear, and what do you do when an infection spreads?"]},
  {k:"wounds", label:"Pressure sores and wound care", tags:["F0686"],
   ask:["How often is each resident's skin checked, and who makes sure residents who can't move on their own are turned?"]}
];
const REPEAT_HOW = "How we count: a problem is listed when inspectors cited it at 3 or more separate inspections in the last 3 years, counting the citations this site counts (see About the data). Citations from the same inspection date count once. The groups use CMS's citation tags: medication errors F759 and F760; accidents and supervision F689, which covers falls, wandering, and elopement; assessments and care plans F636, F637, F641, and F655 to F657; abuse, neglect, and resident-to-resident harm F600, F602, F603, F606, F607, F609, and F610, which include not reporting or investigating it; kitchen and food safety F805, F808, and F812 to F814, which include diets a doctor ordered; infection control F880; pressure sores F686. A citation can be at any severity level. The inspections are listed below.";
const REPEATS = {};
FAC.forEach(f => {
  if (!f.ccn) return;
  const c = (D.citations[f.ccn]||[]).filter(r => r[0] >= CUT3 && r[5]==="H" && r[7]);
  REPEATS[f.ccn] = REPEAT_CATS.map(cat => {
    const dates = [...new Set(c.filter(r => cat.tags.includes(r[1])).map(r => r[0]))].sort();
    return dates.length >= REPEAT_MIN ? {c:cat, dates} : null;
  }).filter(Boolean).sort((a,b) => b.dates.length - a.dates.length);
});
function repeatBox(ccn){
  const reps = REPEATS[ccn] || [];
  if (!reps.length) return null;
  return h("div",{class:"ttk repeat-box"},
    h("h2",{text:"Repeat problems: questions to ask"}),
    h("p",{style:"margin:0 0 8px",text:"In the last 3 years, inspectors cited this home for the same kind of problem at 3 or more inspections. You might ask the administrator what they are doing about it."}),
    h("ul",null, reps.map(x => h("li",null,
      h("div",null, h("strong",{text:x.c.label}), " ", h("span",{text:"(" + x.dates.length + " inspections)"})),
      h("div",{class:"small rp-dates"}, x.dates.map((d,i) => [i ? " · " : null, h("span",{text:dlabel(d)})])),
      x.c.ask.map(q => h("div",null, h("strong",{text:"Ask:"}), " ", h("span",{text:q})))
    ))),
    h("p",{class:"small",style:"margin:8px 0 0",text:REPEAT_HOW}));
}
// operator-name changes (likely ownership changes)
function operatorChanges(ccn){
  const L = (D.names[ccn]||[]).filter(r=>r[0]==="L").sort((a,b)=>a[2]<b[2]?-1:1);
  return L.slice(1).map(r => ({month:r[2], label:"New operator name: " + r[1]}));
}

// ---------- charts
let tipEl = null;
// "Show as a table" under each chart, so the numbers can be read without hovering and by screen readers.
// The table is built when it is first opened.
function chartTable(caption, heads, rowsFn){
  const d = h("details",{class:"chart-table"}, h("summary",{text:"Show as a table"}));
  let built = false;
  d.addEventListener("toggle", () => {
    if (!d.open || built) return; built = true;
    const rows = rowsFn(), isNum = c => /^[\d$.,%+\u2013\u2212 -]+$/.test(String(c));
    const numCol = heads.map((_,i) => i > 0 && rows.every(r => r[i] === "" || isNum(r[i])));   // numbers right, text left
    const tb = h("tbody"); rows.forEach(r => tb.append(h("tr",null, r.map((c,i) => h("td",{class: numCol[i] ? "r num" : "", text: c})))));
    d.append(h("div",{class:"ct-wrap"}, h("table",null, caption ? h("caption",{class:"sr-only",text:caption}) : null,
      h("thead",null, h("tr",null, heads.map((t,i) => h("th",{class: numCol[i] ? "r" : "", scope:"col", text:t})))), tb)));
  });
  return d;
}
function lineChart(opts){
  // opts: {series:[{name,color,values,width,dash}], dp, height, yMin, yMax, markers:[{month,label}], markerName, fromIdx, unit}
  const AX = opts.axis || M, LAB = opts.label || mlabel;   // opts.axis: months to plot on, when not the CMS release months
  const box = h("div",{class:"chart"});
  const legend = h("div",{class:"legend"});
  if (opts.series.length > 1 || (opts.markers||[]).length){
    opts.series.forEach(sr => legend.append(h("span",null, h("i",{class:"ln", style:`background:${sr.color}`}), sr.name)));
    if ((opts.markers||[]).length) legend.append(h("span",null, h("i",{class:"mk"}), opts.markerName || "New operator name"));
  }
  const lineRows = () => {
    let a = opts.fromIdx != null ? opts.fromIdx : AX.length;
    if (opts.fromIdx == null) opts.series.forEach(sr => sr.values.forEach((v,i) => { if (v != null) a = Math.min(a, i); }));
    const out = [];
    for (let i = AX.length - 1; i >= a; i--){
      if (!opts.series.some(sr => sr.values[i] != null)) continue;
      const note = (opts.markers||[]).filter(mk => mk.month === AX[i]).map(mk => mk.label).join("; ");
      out.push([LAB(AX[i]), ...opts.series.map(sr => { const v = sr.values[i]; if (v == null) return "\u2013";
        const dp = opts.dp==null ? 2 : (opts.dp === 0 && !Number.isInteger(v) ? 1 : opts.dp);   // averages keep a decimal
        return fmt(v, dp) + (opts.unit||""); })]
        .concat((opts.markers||[]).length ? [note] : []));
    }
    return out;
  };
  const table = chartTable(opts.aria, [opts.timeName || "Month", ...opts.series.map(sr => sr.name)].concat((opts.markers||[]).length ? ["Note"] : []), lineRows);
  const wrap = h("div",null, legend, box, table);
  const draw = () => {
    box.textContent = "";
    const W = Math.max(280, box.clientWidth || 600), H = opts.height || 220;
    const pad = {l:40, r:12, t:10, b:24};
    let i0 = opts.fromIdx != null ? opts.fromIdx : AX.length, i1 = 0;
    opts.series.forEach(sr => sr.values.forEach((v,i)=>{ if (v!=null){ if (opts.fromIdx==null) i0 = Math.min(i0,i); i1 = Math.max(i1,i);} }));
    if (i1 <= i0){ box.append(h("div",{class:"small",text:"No data for this measure."})); return; }
    i1 = Math.max(i1, opts.axis ? i1 : LI);
    const t0 = mi(AX[i0]), t1 = mi(AX[i1]);
    let lo = Infinity, hi = -Infinity;
    opts.series.forEach(sr => sr.values.forEach((v,i)=>{ if (v!=null && i>=i0){ lo=Math.min(lo,v); hi=Math.max(hi,v);} }));
    if (opts.yMin!=null) lo = opts.yMin; else lo = Math.min(0, lo);
    if (opts.yMax!=null) hi = Math.max(opts.yMax, hi);
    // nice ticks
    const span = hi - lo || 1, raw = span/4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1,2,2.5,5,10].map(x=>x*mag).find(x => span/x <= 5) || mag*10;
    if (opts.yMax==null) hi = Math.ceil(hi/step)*step;
    lo = Math.floor(lo/step)*step;
    const X = t => pad.l + (W-pad.l-pad.r) * (t - t0) / Math.max(1, (t1 - t0));
    const Y = v => pad.t + (H-pad.t-pad.b) * (1 - (v - lo)/((hi-lo)||1));
    const svg = s("svg",{viewBox:`0 0 ${W} ${H}`, width:"100%", role:"img", "aria-label": opts.aria || "Line chart"});
    const g = s("g",{class:"grid"}), ax = s("g",{class:"axis"});
    for (let v=lo; v<=hi+1e-9; v+=step){
      g.append(s("line",{x1:pad.l, x2:W-pad.r, y1:Y(v), y2:Y(v)}));
      const t = s("text",{x:pad.l-6, y:Y(v)+3.5, "text-anchor":"end"}); t.textContent = (opts.tickFmt||(x=>+x.toFixed(2)))(v); ax.append(t);
    }
    const y0 = +AX[i0].slice(0,4), y1_ = +AX[i1].slice(0,4);
    const every = (y1_-y0) > 6 ? 2 : 1;
    for (let y=y0+ (mi(AX[i0])%12===0?0:1); y<=y1_; y+=every){
      const x = X(y*12); if (x < pad.l-1 || x > W-pad.r+1) continue;
      g.append(s("line",{x1:x,x2:x,y1:pad.t,y2:H-pad.b}));
      const t = s("text",{x:x, y:H-6, "text-anchor":"middle"}); t.textContent = y; ax.append(t);
    }
    svg.append(g, ax);
    (opts.markers||[]).forEach(mk => { const k = mi(mk.month); if (k<t0||k>t1) return;
      const x = X(k); svg.append(s("line",{x1:x,x2:x,y1:pad.t,y2:H-pad.b,stroke:"var(--ink-2)","stroke-width":1}));
    });
    opts.series.forEach(sr => {
      let d = "", prev = null;
      const singles = [];
      sr.values.forEach((v,i) => {
        if (i < i0 || v == null) return;
        const t = mi(AX[i]);
        const gap = prev != null && (t - prev) > 3;
        d += (d === "" || gap ? "M" : "L") + X(t).toFixed(1) + "," + Y(v).toFixed(1);
        prev = t;
      });
      // isolated points (no neighbor within 3 months)
      const pts = sr.values.map((v,i)=> (i>=i0 && v!=null) ? mi(AX[i]) : null);
      pts.forEach((t,i) => { if (t==null) return; const near = pts.some((u,j)=> j!==i && u!=null && Math.abs(u-t)<=3); if (!near) singles.push([t, sr.values[i]]); });
      if (d) svg.append(s("path",{d, fill:"none", stroke:sr.color, "stroke-width":sr.width||2, "stroke-linejoin":"round","stroke-linecap":"round"}));
      singles.forEach(([t,v]) => svg.append(s("circle",{cx:X(t), cy:Y(v), r:3.5, fill:sr.color, stroke:"var(--bg)", "stroke-width":2})));
      const [lv, li] = lastVal(sr.values);
      if (lv!=null && li>=i0 && sr.endDot!==false) svg.append(s("circle",{cx:X(mi(AX[li])), cy:Y(lv), r:4, fill:sr.color, stroke:"var(--bg)","stroke-width":2}));
    });
    // hover layer
    const cross = s("line",{y1:pad.t, y2:H-pad.b, stroke:"var(--ink-2)", "stroke-width":1, opacity:0});
    const dots = opts.series.map(sr => { const c = s("circle",{r:4, fill:sr.color, stroke:"var(--bg)","stroke-width":2, opacity:0}); svg.append(c); return c; });
    svg.append(cross);
    const hit = s("rect",{x:pad.l, y:pad.t, width:W-pad.l-pad.r, height:H-pad.t-pad.b, fill:"transparent"});
    svg.append(hit);
    const tip = h("div",{class:"tip", hidden:true});
    const avail = []; for (let i=i0;i<=i1;i++) if (opts.series.some(sr=>sr.values[i]!=null)) avail.push(i);
    const move = ev => {
      const r = svg.getBoundingClientRect(); const sx = (ev.clientX - r.left) * W / r.width;
      const t = t0 + (sx - pad.l) / (W-pad.l-pad.r) * (t1-t0);
      let best = avail[0]; avail.forEach(i => { if (Math.abs(mi(AX[i])-t) < Math.abs(mi(AX[best])-t)) best = i; });
      const x = X(mi(AX[best])); cross.setAttribute("x1",x); cross.setAttribute("x2",x); cross.setAttribute("opacity",1);
      tip.textContent = ""; tip.append(h("div",{class:"t",text:LAB(AX[best])}));
      opts.series.forEach((sr,k) => { const v = sr.values[best];
        if (v==null){ dots[k].setAttribute("opacity",0); return; }
        dots[k].setAttribute("cx",x); dots[k].setAttribute("cy",Y(v)); dots[k].setAttribute("opacity",1);
        tip.append(h("div",{class:"row"}, h("i",{class:"key",style:`background:${sr.color}`}), h("b",{text:fmt(v, opts.dp==null?2:opts.dp) + (opts.unit||"")}), h("span",{class:"small",text:sr.name})));
      });
      (opts.markers||[]).forEach(mk => { if (Math.abs(mi(mk.month)-mi(AX[best]))<=1) tip.append(h("div",{class:"small",text:mk.label})); });
      tip.hidden = false;
      const bw = box.clientWidth, px = x * r.width / W;
      tip.style.left = Math.min(Math.max(0, px + 12), bw - tip.offsetWidth) + "px";
      tip.style.top = "8px";
      if (px + 12 + tip.offsetWidth > bw) tip.style.left = Math.max(0, px - tip.offsetWidth - 12) + "px";
    };
    const leave = () => { tip.hidden = true; cross.setAttribute("opacity",0); dots.forEach(d=>d.setAttribute("opacity",0)); };
    hit.addEventListener("pointermove", move); hit.addEventListener("pointerleave", leave);
    box.append(svg, tip);
  };
  requestAnimationFrame(draw);
  new ResizeObserver(() => draw()).observe(box);
  return wrap;
}

function barChart(opts){
  // opts: {cats:[], series:[{name,color,values}], stacked:true, height, fmtV}
  const box = h("div",{class:"chart"});
  const legend = h("div",{class:"legend"});
  if (opts.series.length>1) opts.series.forEach(sr => legend.append(h("span",null,h("i",{class:"bx",style:`background:${sr.color}`}), sr.name)));
  const fv = opts.fmtV || (v => Math.round(v).toLocaleString("en-US"));
  const multi = opts.series.length > 1;
  const table = chartTable(opts.aria, [opts.catName || "Year", ...opts.series.map(sr => sr.name)].concat(multi ? ["Total"] : []).concat(opts.extra ? ["Note"] : []),
    () => opts.cats.map((c,i) => [String(c), ...opts.series.map(sr => fv(sr.values[i]||0))]
      .concat(multi ? [fv(opts.series.reduce((a,sr)=>a+(sr.values[i]||0),0))] : []).concat(opts.extra ? [opts.extra(i) || ""] : [])).reverse());
  const wrap = h("div",null,legend,box,table);
  const draw = () => {
    box.textContent = "";
    const W = Math.max(260, box.clientWidth||500), H = opts.height||200, pad={l:44,r:8,t:12,b:24};
    const n = opts.cats.length; if (!n){ box.append(h("div",{class:"small",text:"None on record."})); return; }
    const tot = opts.cats.map((_,i)=> opts.series.reduce((a,sr)=>a+(sr.values[i]||0),0));
    let hi = Math.max(1, ...tot);
    const raw = hi/4, mag = Math.pow(10,Math.floor(Math.log10(raw))); const step = [1,2,2.5,5,10].map(x=>x*mag).find(x=>hi/x<=5);
    hi = Math.ceil(hi/step)*step;
    const bw = (W-pad.l-pad.r)/n, barW = Math.min(24, bw*0.6);
    const Y = v => pad.t + (H-pad.t-pad.b)*(1-v/hi);
    const svg = s("svg",{viewBox:`0 0 ${W} ${H}`,width:"100%",role:"img","aria-label":opts.aria||"Bar chart"});
    const g = s("g",{class:"grid"}), ax = s("g",{class:"axis"});
    for (let v=0; v<=hi+1e-9; v+=step){ g.append(s("line",{x1:pad.l,x2:W-pad.r,y1:Y(v),y2:Y(v)}));
      const t=s("text",{x:pad.l-6,y:Y(v)+3.5,"text-anchor":"end"}); t.textContent = (opts.tickFmt||(x=>x>=1000? (x/1000)+"K": x))(v); ax.append(t); }
    svg.append(g, ax);
    const tip = h("div",{class:"tip",hidden:true});
    // Labels that don't fit side by side ran together on phones ("20252026*"). Measure the widest one and,
    // when needed, label every 2nd (or 3rd...) bar, counting back from the newest so it is always labeled.
    const mctx = (barChart._c = barChart._c || document.createElement("canvas")).getContext("2d");
    mctx.font = "11px " + (getComputedStyle(document.documentElement).getPropertyValue("--f-ui").trim() || "sans-serif");
    const labW = Math.max(...opts.cats.map(c => mctx.measureText(String(c)).width));
    const every = Math.max(1, Math.ceil((labW + 6) / bw));
    opts.cats.forEach((c,i) => {
      const cx = pad.l + bw*i + bw/2;
      if ((n-1-i) % every === 0){ const t=s("text",{x:cx,y:H-6,"text-anchor":"middle"}); t.textContent = c; ax.append(t); }
      let base = 0; const segs = [];
      opts.series.forEach((sr,k) => {
        const v = sr.values[i]||0; if (!v) return;
        const y0 = Y(base), y1 = Y(base+v); base += v;
        const top = k === opts.series.length-1 || opts.series.slice(k+1).every(o=>!(o.values[i]));
        const hgt = Math.max(0, y0-y1 - (base>v?2:0));
        const x = cx-barW/2, y = y1;
        const r = top ? Math.min(4, hgt/2) : 0;
        const p = top
          ? `M${x},${y+hgt}V${y+r}Q${x},${y} ${x+r},${y}H${x+barW-r}Q${x+barW},${y} ${x+barW},${y+r}V${y+hgt}Z`
          : `M${x},${y}H${x+barW}V${y+hgt}H${x}Z`;
        segs.push(s("path",{d:p, fill:sr.color}));
      });
      segs.forEach(p=>svg.append(p));
      const hit = s("rect",{x:pad.l+bw*i, y:pad.t, width:bw, height:H-pad.t-pad.b, fill:"transparent", tabindex:0});
      const show = () => { tip.textContent=""; tip.append(h("div",{class:"t",text:String(c)}));
        opts.series.forEach(sr => tip.append(h("div",{class:"row"},h("i",{class:"key",style:`background:${sr.color}`}),h("b",{text:fv(sr.values[i]||0)}),h("span",{class:"small",text:sr.name}))));
        if (opts.extra) tip.append(h("div",{class:"small",text:opts.extra(i)}));
        tip.hidden=false; const r = svg.getBoundingClientRect(); const px = cx*r.width/W;
        tip.style.left = Math.min(Math.max(0,px+10), box.clientWidth - tip.offsetWidth)+"px"; tip.style.top="4px";
        if (px+10+tip.offsetWidth > box.clientWidth) tip.style.left = Math.max(0, px - tip.offsetWidth - 10)+"px"; };
      hit.addEventListener("pointerenter", show); hit.addEventListener("focus", show);
      hit.addEventListener("pointerleave", ()=>tip.hidden=true); hit.addEventListener("blur", ()=>tip.hidden=true);
      svg.append(hit);
    });
    svg.append(s("line",{class:"base",x1:pad.l,x2:W-pad.r,y1:Y(0),y2:Y(0)}));
    box.append(svg, tip);
  };
  requestAnimationFrame(draw);
  new ResizeObserver(()=>draw()).observe(box);
  return wrap;
}

// ---------- search
const qEl = document.getElementById("q"), sugg = document.getElementById("sugg");
const searchBox = document.getElementById("searchBox");   // shown only in the All homes list
searchBox.remove(); searchBox.hidden = false;
const searchIndex = FAC.map(f => ({f, text:(f.name+" "+(f.former_names||"")+" "+(f.city||"")+" "+(f.town||"")+" "+((f.x||{}).owner_group||"")+" "+(f.cms_chain||"")+" "+(f.legal_business_name||"")).toLowerCase()}));
let suggIdx = -1, suggList = [];
function renderSugg(){
  const q = qEl.value.trim().toLowerCase();
  sugg.textContent = ""; suggIdx = -1;
  if (q.length < 2){ sugg.hidden = true; return; }
  const words = q.split(/\s+/);
  suggList = searchIndex.filter(x => words.every(w => x.text.includes(w))).slice(0,12).map(x=>x.f);
  if (!suggList.length){ sugg.append(h("div",{class:"small",style:"padding:8px 12px",text:"No homes match."})); sugg.hidden=false; return; }
  suggList.forEach((f,i) => sugg.append(h("button",{type:"button", onclick:()=>go(f)}, f.name, h("small",{text:[f.place, f.status!=="Open"?f.status:"", f.former_names? "Formerly: "+f.former_names.split("; ")[0]:""].filter(Boolean).join(" · ")}))));
  sugg.hidden = false;
}
function go(f){ sugg.hidden = true; qEl.value = ""; if (f.ccn) location.hash = "f-" + f.ccn; else { location.hash = "home"; } }
qEl.addEventListener("input", renderSugg);
qEl.addEventListener("keydown", e => {
  const btns = [...sugg.querySelectorAll("button")];
  if (e.key==="ArrowDown"){ suggIdx = Math.min(btns.length-1, suggIdx+1); e.preventDefault(); }
  else if (e.key==="ArrowUp"){ suggIdx = Math.max(0, suggIdx-1); e.preventDefault(); }
  else if (e.key==="Enter"){ if (suggList.length) go(suggList[Math.max(0,suggIdx)]); return; }
  else if (e.key==="Escape"){ sugg.hidden = true; return; } else return;
  btns.forEach((b,i)=>b.classList.toggle("on", i===suggIdx));
});
document.addEventListener("click", e => { if (!e.target.closest(".search")) sugg.hidden = true; });

// ---------- views
const app = document.getElementById("app");
document.getElementById("asof").textContent = "CMS data through the " + D.meta.latest_label + " release";
const state = {sort:"name", dir:1, city:"", group:"", minStars:"", showClosed:false, text:""};
// The home list's filters and sort last only for the current visit. They come back when someone goes from
// this page to another page on the site and returns, or reloads, but start over at the defaults on a new visit.
try { localStorage.removeItem("rinh-state"); } catch(e){}
(function(){
  let keep = false;
  try { const nav = performance.getEntriesByType("navigation")[0]; keep = !!nav && (nav.type==="reload" || nav.type==="back_forward"); } catch(e){}
  try { if (!keep && document.referrer && new URL(document.referrer).origin===location.origin) keep = true; } catch(e){}
  try { if (keep){ const sv = JSON.parse(sessionStorage.getItem("rinh-state")||"null"); if (sv) Object.assign(state, sv); } else sessionStorage.removeItem("rinh-state"); } catch(e){}
})();
function saveState(){ try { sessionStorage.setItem("rinh-state", JSON.stringify(state)); } catch(e){} }

function tile(label, value, sub){ return h("div",{class:"card tile"}, h("div",{class:"label",text:label}), h("div",{class:"val num"}, value), sub ? h("div",{class:"sub"}, sub) : null); }

// "Better than" or "worse than" the U.S. average, in words, with color as a second cue (not color alone).
function vsUS(ri, us, higherBetter, dp, plain){
  if (ri==null || us==null) return null;
  const a = +(+ri).toFixed(dp), b = +(+us).toFixed(dp);
  const better = higherBetter ? a > b : a < b;
  // plain: say "higher" or "lower" instead of "better" or "worse" (staffing hours; kg, November 28, 2026)
  const txt = a===b ? "Same as the U.S. average" : plain ? (a > b ? "Higher than the U.S. average" : "Lower than the U.S. average") : better ? "Better than the U.S. average" : "Worse than the U.S. average";
  return h("div",{class:"vs"}, h("span",{class:"delta " + (a===b ? "same" : better ? "up" : "down"), text:txt}));
}
// Every overall star level, so the counts add up to all the open Medicare-certified homes.
// Every overall star level, so the counts add up to all the open Medicare-certified homes. A Special Focus
// Facility has no CMS star rating, and ABC-RI counts it as 0 stars, as the owner group
// averages and the sales site already do.
function ratingSummary(open, ovr, low, high, unrated, notCert){
  const isSff = f => (ser(f.ccn,"sff"))[LI]==="SFF";
  const sffs = unrated.filter(isSff), other = unrated.filter(f => !isSff(f));
  const n = k => ovr.filter(v=>v===k).length;
  const levels = [1,2,3,4,5].map(k => ({k, c:n(k)}));
  if (sffs.length) levels.unshift({k:0, c:sffs.length});
  const total = open.length, counted = ovr.length + sffs.length, lowAll = low + sffs.length;
  const bar = h("div",{class:"rate-bar","aria-hidden":"true"},
    levels.filter(l=>l.c).map(l => h("i",{class:"b"+(l.k===0?"z":l.k), style:`flex:${l.c}`})), other.length ? h("i",{class:"b0", style:`flex:${other.length}`}) : null);
  const word = k => k===0 ? "Special Focus Facility" : STAR_WORDS[k];
  const cells = h("div",{class:"rate-levels"},
    levels.map(l => h("div",{class:"lv"}, pips(l.k), h("div",{class:"n num",text:String(l.c)}), h("div",{class:"w",text:(l.k===1?"1 star":l.k+" stars")}), h("div",{class:"w",text:word(l.k)}))),
    other.length ? h("div",{class:"lv"}, h("span",{class:"pips","aria-hidden":"true"}, [1,2,3,4,5].map(()=>h("i"))), h("div",{class:"n num",text:String(other.length)}), h("div",{class:"w",text:"Not rated"})) : null);
  const why = [
    ...sffs.map(f => h("p",null, h("strong",{text:"0 stars:"}), " ", h("a",{href:"#f-"+f.ccn,text:f.name}),
      " ", h("span",{text:"is a Special Focus Facility. CMS doesn't give star ratings to homes in that program, so we count it as 0 stars."}))),
    ...other.map(f => h("p",null, h("strong",{text:"Not rated:"}), " ", h("a",{href:"#f-"+f.ccn,text:f.name}), ". ", h("span",{text:notRatedReason(f, LI)})))];
  const pct = x => Math.round(x / counted * 100);
  return h("section",{class:"card rate-card"},
    h("h2",{text:"Overall star ratings"}),
    h("p",{class:"small",style:"margin:2px 0 0",text:`All ${total} Medicare-certified homes open now, from the ${D.meta.latest_label} CMS release. 5 stars is best.`}),
    bar, cells,
    h("p",{text: sffs.length
      ? `${lowAll} of the ${counted} homes (${pct(lowAll)}%) have 0, 1, or 2 stars, below average. ${high} (${pct(high)}%) have 4 or 5 stars, above average.`
      : `${low} of the ${counted} rated homes (${pct(low)}%) have 1 or 2 stars, below average. ${high} (${pct(high)}%) have 4 or 5 stars, above average.`}),
    why,
    notCert ? h("p",null, h("span",{text:`The list below also includes ${notCert} homes that aren't Medicare-certified. CMS doesn't rate them.`})) : null);
}
let LIST_SORT = null;
// What the home list remembers while the page stays open (not between visits): a ZIP code or location,
// the distance limit, and whether the key is open. Going to a home and pressing Back then brings the list
// back the way it was, so the page can return to the same place in it.
const LISTMEM = {loc:null, radius:0, keyOpen:null};   // set by the home list, so a link on the home page can re-sort it

function viewHome(){
  const open = FAC.filter(f=>f.status==="Open");
  const beds = open.reduce((a,f)=>a+(num(f.beds)||0),0), res = open.reduce((a,f)=>a+(num(f.residents)||0),0);
  const riH = riAvg("hprd"), usH = usAvg("hprd");
  const [riHv, riHi] = lastVal(riH), [usHv] = lastVal(usH);
  const ovr = open.map(f=>at(f.ccn,"overall",LI)).filter(v=>v!=null);
  const low = ovr.filter(v=>v<=2).length;
  const high = ovr.filter(v=>v>=4).length;
  const unrated = open.filter(f=>at(f.ccn,"overall",LI)==null);
  const notCert = FAC.filter(f=>f.ccn && (f.x||{}).not_in_cms).length;
  const hrs = open.map(f=>lastVal(ser(f.ccn,"hprd"))[0]).filter(v=>v!=null);
  const turn = riAvg("turnover"), [riT] = lastVal(turn), [usT] = lastVal(usAvg("turnover"));
  const cy = D.statewide.cit_by_year;
  const yrs = Object.keys(cy).filter(y=>+y>=2019).sort();
  const harmRecent = yrs.length ? cy[yrs[yrs.length-1]] : null;

  app.append(
    h("section",null,
      h("h1",{text:"Rhode Island Nursing Home Reports and Data"}),
      h("p",{class:"lede",text:`Nursing homes in Rhode Island are inspected by the state for the federal Centers for Medicare & Medicaid Services (CMS), which rates each home from 1 to 5 stars. This site brings together every home's ratings, staffing, inspections, fines, and owners, with monthly history back to 2019, so you can see how a home has changed over time. Each inspection links to the official report.`}),
      h("p",{class:"updated-line"}, "CMS data through the ", h("strong",{text:D.meta.latest_label}), " release. Updated each month when CMS posts new data."),
      h("p",{class:"hosp-cta"}, h("strong",{text:"Leaving the hospital for rehab?"}), " ", h("a",{href:"#hospital",text:"Know your rights and find highly rated homes"})),
      ombudsBox()
    ),
    h("section",null, h("div",{class:"grid g3 tiles"},
      tile("Medicare-certified homes open now", String(open.length), `${Math.round(beds).toLocaleString()} certified beds, about ${Math.round(res).toLocaleString()} residents a day`),
      tile("Nursing staff hours per resident per day", fmt(riHv), [
        h("div",{text:`Rhode Island average. U.S. average: ${fmt(usHv)}.`}),
        vsUS(riHv, usHv, true, 2, true),
        hrs.length ? h("div",{class:"more"}, h("span",{text:`Homes range from ${fmt(Math.min(...hrs),1)} to ${fmt(Math.max(...hrs),1)} hours.`}), " ",
          h("a",{href:"#list", text:"See homes ranked by staffing", onclick:e=>{ e.preventDefault(); if (LIST_SORT) LIST_SORT("hprd", -1); }})) : null]),
      tile("Nursing staff turnover", fmt(riT,1)+"%", [
        h("div",{text:`Rhode Island average. U.S. average: ${fmt(usT,1)}%. Lower turnover is better.`}),
        vsUS(riT, usT, false, 1)])
    )),
    ratingSummary(open, ovr, low, high, unrated, notCert)
  );

  // table of homes
  app.append(homesTable());
}

// Harm-level citations from reports RIDOH has posted (ridoh-reports.js) that CMS doesn't list yet, as rows
// like D.citations. One drops out when CMS lists the same tag within 7 days of its date.
function ridohHarms(cutoff){
  const day = d => Date.parse(d + "T00:00:00Z") / 864e5;
  return (window.RIDOH_HARM||[]).filter(c => c.date >= cutoff &&
      !(D.citations[c.ccn]||[]).some(r => r[1]===c.tag && Math.abs(day(r[0]) - day(c.date)) <= 7))
    .map(c => [FAC.find(f => f.ccn===c.ccn), [c.date, c.tag, c.severity, c.complaint ? 1 : 0], c]).filter(x => x[0]);
}
function viewHarms(){
  const cutoff = monthsAgo(LATEST, 12);
  const serious = [];
  FAC.forEach(f => (D.citations[f.ccn]||[]).forEach(r => { if ("GHIJKL".includes(r[2]) && r[5]==="H" && r[7] && r[0] >= cutoff) serious.push([f, r]); }));
  const extra = ridohHarms(cutoff);
  serious.push(...extra);
  serious.sort((a,b)=> a[1][0] < b[1][0] ? 1 : -1);
  app.append(
    h("a",{class:"back",href:"#home",text:"← All homes"}),
    h("section",null,
      h("h1",{text:"Recent harm citations"}),
      h("p",{class:"lede",text:"Citations at Rhode Island nursing homes, in the past 12 months, where inspectors found a resident was actually harmed or in immediate jeopardy (severity G or higher)."}),
      h("p",{class:"updated-line",text:`${serious.length} citation${serious.length===1?"":"s"} since ${mlabel(cutoff.slice(0,7))}.`}),
      extra.length ? h("p",{class:"small",text: (extra.length===1 ? "1 of them is from an inspection report RIDOH has posted that CMS doesn't list yet." : `${extra.length} of them are from inspection reports RIDOH has posted that CMS doesn't list yet.`) + " They are marked below and aren't counted anywhere else on this site until CMS lists them. RIDOH hasn't posted all of its recent reports, so there may be others."}) : null,
      h("div",{class:"sev-key",style:"margin:10px 0 0"}, ["s3","s4"].map((c,i)=>h("span",null,h("span",{class:"sev "+c,text:["G-I","J-L"][i]}), SEVTXT[c])), h("a",{href:"#about",text:"More about severity levels"}))
    ),
    h("section",null,
      h("div",{class:"tbl-wrap"}, h("table",null,
        h("thead",null,h("tr",null,h("th",{text:"Inspection date"}),h("th",{text:"Home"}),h("th",{text:"Severity"}),h("th",{text:"What was cited"}),h("th",{text:"Report"}))),
        h("tbody",null, serious.map(([f,r,rd]) => { const sc = sevClass(r[2]); const hs = rd ? rd.summary : harmSummary(f.ccn, r);
          return h("tr",{class:"click", onclick:()=>location.hash="f-"+f.ccn},
            h("td",{class:"num",style:"white-space:nowrap",text:dlabel(r[0])}),
            h("td",{class:"home"},h("div",{class:"nm"}, f.name+" ", (f.x||{}).owner_group ? h("span",{class:"nm-owner",text:"("+f.x.owner_group+")"}) : null),h("div",{class:"sub",text:f.place})),
            h("td",null,h("span",{class:"sev "+sc, style:"display:inline-block;width:30px",text:r[2]}), " ", h("span",{class:"small",text:SEVTXT[sc] + (r[3]?" · complaint":"")})),
            h("td",{class:"desc"}, hs ? h("p",{class:"harm-note",style:"margin-top:0",text:hs}) : null, h("div",{class: hs?"small":null,text:(D.tags[r[1]]||[""])[0]}), rd ? h("p",{class:"small",style:"margin-bottom:0",text:"From RIDOH's report. CMS doesn't list this citation yet."}) : null),
            h("td",{style:"white-space:nowrap",onclick:e=>e.stopPropagation()}, rd ? h("a",{href:rd.link,target:"_blank",rel:"noopener",text:"Read it"}) : reportLinks(f.ccn, r[0], (D.citations[f.ccn]||[]).filter(x=>x[0]===r[0])).slice(0,1).map(a=>{ a.textContent="Read it"; return a; }))); })),
      )),
      serious.length ? null : h("p",{class:"small",text:"No citations of this kind in the past 12 months."})
    )
  );
}

// Compare up to 3 homes side by side. The choice lasts while the visitor stays on the site.
const CMP = [];
const CMP_MAX = 3;
function cmpBox(f){
  const cb = h("input",{type:"checkbox",class:"cmp-check","aria-label":"Compare "+f.name,title:"Select to compare (up to 3)"});
  cb.checked = CMP.includes(f.ccn);
  cb.addEventListener("click", e => {
    e.stopPropagation();
    if (cb.checked){ if (CMP.length >= CMP_MAX){ cb.checked = false; cmpUpdate("You can compare up to 3 homes. Uncheck one first."); return; } CMP.push(f.ccn); }
    else CMP.splice(CMP.indexOf(f.ccn), 1);
    cmpUpdate();
  });
  // a 44px tap area around the small box, so a near miss doesn't open the home instead
  return h("label",{class:"cmp-hit", onclick:e=>e.stopPropagation()}, cb);
}
let cmpBar = null, cmpOverlay = null;
function cmpUpdate(msg){
  if (!cmpBar){
    cmpBar = h("div",{class:"cmp-bar",role:"region","aria-label":"Compare homes"},
      h("span",{class:"cmp-count"}), h("button",{type:"button",class:"btn-quiet cmp-go",text:"Compare",onclick:cmpOpen}),
      h("button",{type:"button",class:"btn-quiet cmp-clear",text:"Clear",onclick:()=>{ CMP.length = 0; document.querySelectorAll(".cmp-check").forEach(c=>c.checked=false); cmpUpdate(); }}),
      h("span",{class:"cmp-msg",role:"status","aria-live":"polite"}));
    document.body.append(cmpBar);
  }
  const onList = !!document.getElementById("list");
  cmpBar.hidden = !(onList && CMP.length >= 1);
  document.body.classList.toggle("cmp-on", !cmpBar.hidden);
  cmpBar.querySelector(".cmp-count").textContent = CMP.length + " selected";
  cmpBar.querySelector(".cmp-go").disabled = CMP.length < 2;
  cmpBar.querySelector(".cmp-msg").textContent = msg || (CMP.length === 1 ? "Check at least one more home." : "");
}
function cmpOpen(){
  const homes = CMP.map(c=>byCCN[c]).filter(Boolean);
  if (homes.length < 2) return;
  const row = (label, cell) => h("tr",null, h("th",{scope:"row",text:label}), homes.map(f => h("td",null, cell(f))));
  const tags = f => {
    const out = [], sff = ser(f.ccn,"sff")[LI];
    if (sff) out.push(h("span",{class:"chip bad",text: sff==="SFF" ? "Special Focus" : "Special Focus candidate"}));
    if (ser(f.ccn,"abuse")[LI]) out.push(h("span",{class:"chip bad",text:"Cited for abuse"}));
    return out.length ? h("div",{class:"cmp-tags"}, out) : "–";
  };
  const st = f => STATS[f.ccn] || {};
  const val = (k, dp, unit) => f => { const v = lastVal(ser(f.ccn,k))[0]; return v==null ? "–" : fmt(v,dp) + (unit||""); };
  const tbl = h("table",{class:"cmp-tbl"},
    h("thead",null, h("tr",null, h("td"), homes.map(f => h("th",{scope:"col"}, h("a",{href:"#f-"+f.ccn,text:f.name,onclick:cmpClose}))))),
    h("tbody",null,
      row("Town", f => f.place || ""),
      row("Owner group", f => (f.x||{}).owner_group || "–"),
      row("Tags", tags),
      row("Overall", f => ratingEl(at(f.ccn,"overall",LI), false, notRatedReason(f,LI))),
      row("Inspections", f => ratingEl(at(f.ccn,"health",LI), false, notRatedReason(f,LI))),
      row("Staffing", f => ratingEl(at(f.ccn,"staffing",LI), false, notRatedReason(f,LI))),
      row("Quality", f => ratingEl(at(f.ccn,"qm",LI), false, notRatedReason(f,LI))),
      row("Nurse hrs/res/day", val("hprd",2)),
      row("Adjusted nurse hrs, 12-month average", f => { const a = adj12(f.ccn); return a && a.n===4 ? fmt(a.v,2) : "–"; }),
      row("RN hrs", val("rn_hprd",2)),
      row("Turnover", val("turnover",1,"%")),
      row("Harm citations (3 yrs)", f => st(f).harm3==null ? "–" : String(st(f).harm3)),
      row("Immediate jeopardy (3 yrs)", f => st(f).ij3==null ? "–" : String(st(f).ij3)),
      row("Repeat problems (3+ inspections)", f => (REPEATS[f.ccn]||[]).length ? h("div",null, REPEATS[f.ccn].map((x,i) => [i ? h("br") : null, h("span",{text:x.c.label})])) : "–"),
      row("Fines (3 yrs)", f => st(f).fines3==null ? "–" : money(st(f).fines3)),
      row("Beds", f => f.beds==null ? "–" : String(Math.round(f.beds))),
      row("Phone", f => f.phone ? h("a",{href:"tel:+1"+String(f.phone).replace(/\D/g,"").slice(-10),text:phone(f.phone)}) : "–")));
  if (cmpOverlay) cmpOverlay.remove();
  cmpOverlay = h("div",{class:"cmp-overlay",role:"dialog","aria-modal":"true","aria-label":"Comparing homes",onclick:e=>{ if (e.target===cmpOverlay) cmpClose(); }},
    h("div",{class:"cmp-panel"},
      h("div",{class:"cmp-head"}, h("h2",{text:"Comparing homes"}), h("button",{type:"button",class:"btn-quiet cmp-close",text:"Close",onclick:cmpClose})),
      printButtons("Print", () => compareSheet(homes)),
      h("p",{class:"small",style:"margin:0 0 10px",text:`Ratings from the ${D.meta.latest_label} CMS release. Tap a home's name to see its full record.`}),
      h("div",{class:"cmp-scroll"}, tbl)));
  document.body.append(cmpOverlay);
  document.addEventListener("keydown", cmpEsc);
  cmpOverlay.querySelector(".cmp-close").focus();
}
function cmpEsc(e){ if (e.key === "Escape") cmpClose(); }
function cmpClose(){
  if (cmpOverlay){ cmpOverlay.remove(); cmpOverlay = null; }
  document.removeEventListener("keydown", cmpEsc);
  const go = cmpBar && cmpBar.querySelector(".cmp-go"); if (go && !cmpBar.hidden) go.focus();
}
window.addEventListener("hashchange", () => setTimeout(() => cmpUpdate(), 0));

function homesTable(){
  const sec = h("section",{id:"list"});
  let viewMode = "list", nearLoc = LISTMEM.loc, nearRadius = LISTMEM.radius, tmap = null, lastFiltered = [], mapDirty = true;
  const cities = [...new Set(FAC.filter(f=>f.town).map(f=>f.town))].sort();
  if (state.city && !cities.includes(state.city)) state.city = VILLAGE_TOWN[state.city] || "";
  const groups = [...new Set(FAC.map(f=>(f.x||{}).owner_group).filter(Boolean))].sort();
  const cols = [
    {k:"name", t:"Home", get:f=>f.name},
    {k:"group", t:"Owner group", get:f=>(f.x||{}).owner_group||""},
    {k:"overall", t:"Overall", r:1, get:f=>overallStars(f)},
    {k:"health", t:"Inspections", r:1, get:f=>at(f.ccn,"health",LI)},
    {k:"staffing", t:"Staffing", r:1, get:f=>at(f.ccn,"staffing",LI)},
    {k:"qm", t:"Quality", r:1, get:f=>at(f.ccn,"qm",LI)},
    {k:"hprd", t:"Nurse hrs/res/day", c:"Nurse hours per resident per day", r:1, get:f=>lastVal(ser(f.ccn,"hprd"))[0]},
    {k:"adj", t:"Case-mix adjusted nurse hrs/res/day", c:"Case-mix adjusted nurse hours per resident per day", lines:["Nurse hrs/res/day,","case-mix adjusted"], r:1, tip:"Total nurse staff hours per resident per day, adjusted by CMS for how much care the home's residents need. Homes with sicker, higher-need residents are expected to staff more, so this puts homes on a level footing. Compare it to the unadjusted column: if adjusted hours are lower, the residents needed more care than the raw hours suggest. This is the figure CMS uses for the staffing star rating.", get:f=>lastVal(ser(f.ccn,"adj_hprd"))[0]},
    {k:"adj12", t:"Adjusted nurse hrs, 12-month average", c:"Adjusted nurse hours, 12-month average", lines:["Adjusted nurse hrs,","12-month average"], r:1, tip:"The same case-mix adjusted hours, averaged over the last four quarters of payroll data, so one unusual quarter counts for a quarter of the figure instead of all of it. Shown only when CMS has all four quarters for the home.", get:f=>{ const a = adj12(f.ccn); return a && a.n===4 ? a.v : null; }},
    {k:"rn", t:"RN hrs", c:"RN hours per resident per day", r:1, get:f=>lastVal(ser(f.ccn,"rn_hprd"))[0]},
    {k:"turn", t:"Turnover", c:"Nursing staff turnover (share who left in the past 12 months)", r:1, low:1, get:f=>lastVal(ser(f.ccn,"turnover"))[0]},
    {k:"harm", t:"Harm citations (3 yrs)", r:1, get:f=>STATS[f.ccn] ? STATS[f.ccn].harm3 : null},
    {k:"ij", t:"Immediate jeopardy (3 yrs)", r:1, get:f=>STATS[f.ccn] ? STATS[f.ccn].ij3 : null},
    {k:"fines", t:"Fines (3 yrs)", r:1, get:f=>STATS[f.ccn] ? STATS[f.ccn].fines3 : null},
    {k:"beds", t:"Beds", c:"Certified beds", r:1, get:f=>num(f.beds)},
  ];
  const colByKey = Object.fromEntries(cols.map(c=>[c.k,c]));
  function adjTitle(f){
    const a = colByKey.adj.get(f), r = colByKey.hprd.get(f);
    if (a==null) return "Case-mix adjusted hours are not available for this home.";
    return "Reported "+fmt(r)+" nurse hours per resident per day; "+fmt(a)+" after adjusting for how much care residents need.";
  }
  if (state.sort==="dist" && !nearLoc){ state.sort = "name"; state.dir = 1; }   // a location isn't remembered between visits
  const tbody = h("tbody"), thead = h("thead"), count = h("span",{class:"small"});
  const statusEl = h("p",{class:"list-status",role:"status","aria-live":"polite"});
  const city = h("select",{id:"f-city","aria-label":"Town"}, h("option",{value:"",text:"All towns"}), cities.map(c=>h("option",{value:c,text:c})));
  const group = h("select",{id:"f-group","aria-label":"Owner group"}, h("option",{value:"",text:"All owner groups"}), groups.map(c=>h("option",{value:c,text:c})));
  const stars = h("select",{id:"f-stars","aria-label":"Overall rating"}, h("option",{value:"",text:"Any rating"}), [5,4,3,2,1].map(n=>h("option",{value:n,text:n===5?"5 stars":n+"+ stars"})), h("option",{value:"low",text:"1 or 2 stars"}));
  const closed = h("input",{type:"checkbox",id:"f-closed"});
  city.value = state.city; group.value = state.group; stars.value = state.minStars; closed.checked = state.showClosed;
  [city,group,stars].forEach(el=>el.addEventListener("change",()=>{ state.city=city.value; state.group=group.value; state.minStars=stars.value; saveState(); render(); }));
  closed.addEventListener("change",()=>{ state.showClosed = closed.checked; saveState(); render(); });
  // One way to change the sort, from a heading or the menu. Headings keep keyboard focus after the list redraws.
  function sortBy(k, dir, fromHeading){
    state.sort = k; state.dir = dir; saveState(); render(); syncSort();
    if (fromHeading){ const b = thead.querySelector('.th-sort[data-k="'+k+'"]'); if (b) b.focus(); }
  }
  // Says in words what the list shows and how it is sorted, with a way back to every home. Screen readers read it out.
  function listStatus(n){
    const total = FAC.filter(f => f.ccn && (state.showClosed || f.status==="Open" || (f.x||{}).not_in_cms)).length;
    const s = SORTS.find(x => x[0]===state.sort && (x[0]==="dist" || x[1]===state.dir));
    const sortLbl = state.sort==="dist" && nearLoc ? [h("span",{text:"Distance, nearest first"}), " (", h("span",{text:nearLoc.label}), ")"] : h("span",{text: s && s[0]!=="dist" ? s[2] : "Name, A to Z"});
    const filt = [];
    if (state.city) filt.push(["Town:", state.city]);
    if (state.group) filt.push(["Owner group:", state.group]);
    if (state.minStars) filt.push(["Rating:", stars.selectedOptions[0] ? stars.selectedOptions[0].textContent : state.minStars]);
    if (nearLoc && nearRadius) filt.push(["Within " + nearRadius + " miles of", nearLoc.label]);
    if (state.showClosed) filt.push(["Closed homes included", ""]);
    const narrowed = filt.filter(x => x[0]!=="Closed homes included").length > 0;
    statusEl.textContent = "";
    statusEl.append(...[h("span",{text: narrowed ? `Showing ${n} of ${total} homes.` : `Showing all ${total} homes.`}), " ",
      ...filt.map(([a,b]) => [h("span",{text:a}), b ? [" ", h("strong",{text:b})] : null, ". "]),
      h("span",{text:"Sorted by:"}), " ", h("strong",null, sortLbl), ".",
      narrowed ? [" ", h("button",{type:"button",class:"btn-link",text:"Show all homes",onclick:clearFilters})] : null,
      nearLoc && state.sort!=="dist" ? [" ", h("button",{type:"button",class:"btn-link",text:"Sort by distance",onclick:()=>sortBy("dist",1,false)})] : null,
      !nearLoc && (state.sort!=="name" || state.dir!==1) ? [" ", h("button",{type:"button",class:"btn-link",text:"Sort by name",onclick:()=>sortBy("name",1,false)})] : null].flat(Infinity).filter(x => x!=null));
  }
  // Clears the filters only; a ZIP code or location and the sort stay as they are.
  function clearFilters(){
    state.city = ""; state.group = ""; state.minStars = ""; state.text = "";
    city.value = ""; group.value = ""; stars.value = ""; nearRadius = LISTMEM.radius = 0; radiusSel.value = "0";
    saveState(); render(); syncSort();
  }
  function render(){
    thead.textContent = "";
    thead.append(h("tr",null, cols.map(c => h("th",{class:"sort"+(c.r?" r":""), scope:"col", "aria-sort": state.sort===c.k ? (state.dir>0?"ascending":"descending"):"none"},
      h("button",{type:"button", class:"th-sort", "data-k":c.k,
        onclick:()=>sortBy(c.k, state.sort===c.k ? -state.dir : (c.low ? 1 : c.r ? -1 : 1), true)},
        ...(c.lines ? [c.lines[0], " ", h("br"), c.lines[1]] : [c.t]), state.sort===c.k ? h("span",{class:"arr","aria-hidden":"true",text: state.dir>0?" ▲":" ▼"}) : null)))));
    let rows = FAC.filter(f => f.ccn && (state.showClosed || f.status==="Open" || (f.x||{}).not_in_cms));
    if (state.city) rows = rows.filter(f=>f.town===state.city);
    if (state.group) rows = rows.filter(f=>(f.x||{}).owner_group===state.group);
    if (state.minStars){ rows = rows.filter(f=>{ const v = at(f.ccn,"overall",LI); return state.minStars==="low" ? (v!=null && v<=2) : (v!=null && v>=+state.minStars); }); }
    if (nearLoc){
      rows.forEach(f => { f._dist = hasCoords(f) ? milesBetween(nearLoc.lat,nearLoc.lng,f.lat,f.lon) : null; });
      if (nearRadius) rows = rows.filter(f => f._dist!=null && f._dist <= nearRadius);
    }
    if (nearLoc && state.sort==="dist"){
      rows.sort((a,b)=>{ if (a._dist==null && b._dist==null) return a.name.localeCompare(b.name); if (a._dist==null) return 1; if (b._dist==null) return -1; return a._dist-b._dist; });
    } else {
      const col = cols.find(c=>c.k===state.sort) || cols[0];   // "dist" with no location falls back to name
      rows.sort((a,b)=>{ const x = col.get(a), y = col.get(b);
        if (x==null && y==null) return a.name.localeCompare(b.name); if (x==null) return 1; if (y==null) return -1;
        return (typeof x === "string" ? x.localeCompare(y) : x - y) * state.dir || a.name.localeCompare(b.name); });
    }
    tbody.textContent = "";
    rows.forEach(f => {
      const st = STATS[f.ccn] || {};
      const flags = [];
      const sff = (ser(f.ccn,"sff"))[LI]; if (sff) flags.push(h("span",{class:"chip bad",title:sff==="SFF"?SFFTXT.SFF:SFFTXT.cand,text:sff==="SFF"?"Special Focus":"Special Focus candidate"}));
      if ((ser(f.ccn,"abuse"))[LI]) flags.push(h("span",{class:"chip bad",text:"Cited for abuse"}));
      if ((REPEATS[f.ccn]||[]).length) flags.push(h("span",{class:"chip warn",text:"Repeat problems"}));
      if ((f.x||{}).not_in_cms) flags.push(h("span",{class:"chip plain",title:"Licensed by RIDOH but not certified by Medicare/Medicaid, so CMS publishes none of the usual ratings, staffing, or inspection data for it.",text:"Not Medicare-certified"}));
      else if (f.status!=="Open") flags.push(h("span",{class:"chip plain",text:"Closed"}));
      const pbj0 = pbjInfo(f.ccn);
      if (pbj0 && pbj0.contract_pct!=null && pbj0.contract_pct>=10) flags.push(h("span",{class:"chip warn",title:"Share of nurse staff hours from contract/agency staff, "+PBJ_Q,text:"High contract staffing"}));
      if (pbj0 && pbj0.weekend_drop_pct!=null && pbj0.weekend_drop_pct>=20) flags.push(h("span",{class:"chip warn",title:"How much lower weekend nurse staffing was than weekday, "+PBJ_Q,text:"Weekend staffing drop"}));
      if (recentOwnerChange(f.ccn)) flags.push(h("span",{class:"chip warn",text:NEWOWNER_TAG}));
      tbody.append(h("tr",{class:"click", onclick:()=>location.hash="f-"+f.ccn},
        h("td",{class:"home"}, h("div",{class:"nm"}, cmpBox(f), h("a",{href:"#f-"+f.ccn,text:f.name.replace(/Rhode Island/g,"Rhode\u00a0Island"),onclick:e=>e.stopPropagation()})),
          h("div",{class:"sub"}, f.place, (nearLoc && f._dist!=null) ? h("span",{class:"row-dist"}," · "+fmtMiles(f._dist)+" away") : null),
          flags.length? h("div",{style:"display:flex;gap:4px;flex-wrap:wrap;margin-top:3px"},flags):null),
        h("td",{class:"small",text:(f.x||{}).owner_group||""}),
        ...["overall","health","staffing","qm"].map(k => { const v = k==="overall" ? overallStars(f) : at(f.ccn,k,LI);
          return h("td",{class:"r"}, ratingEl(v, false, notRatedReason(f,LI)), k==="overall" && (v==null || v===0) ? h("div",{class:"nr-why",text:notRatedShort(f)}) : null); }),
        h("td",{class:"r num",text:fmt(colByKey.hprd.get(f))}),
        h("td",{class:"r num",title:adjTitle(f),text:fmt(colByKey.adj.get(f))}),
        h("td",{class:"r num",text:fmt(colByKey.adj12.get(f))}),
        h("td",{class:"r num",text:fmt(colByKey.rn.get(f))}),
        h("td",{class:"r num",text:colByKey.turn.get(f)==null?"–":fmt(colByKey.turn.get(f),1)+"%"}),
        h("td",{class:"r num",text:st.harm3==null?"–":String(st.harm3)}),
        h("td",{class:"r num"+(st.ij3?" ij":""),text:st.ij3==null?"–":String(st.ij3)}),
        h("td",{class:"r num",text:st.fines3==null?"–":money(st.fines3)}),
        h("td",{class:"r num",text:f.beds==null?"–":String(Math.round(f.beds))})
      ));
      const tr = tbody.lastChild;   // phone layout: each cell carries its column name, hidden on wider screens
      [...tr.children].forEach((td,i) => { if (i>0) { td.classList.add("c-"+cols[i].k); if (cols[i].k===state.sort) td.classList.add("is-sort"); td.prepend(h("span",{class:"cl",text:cols[i].c || cols[i].t})); } });
    });
    count.textContent = `${rows.length} home${rows.length===1?"":"s"}`;
    listStatus(rows.length);
    requestAnimationFrame(() => { updHint(); stripSig = ""; updStrip(); });
    lastFiltered = rows;
    if (viewMode==="map") refreshMap(false); else mapDirty = true;
  }

  /* ---- map view glue ---- */
  function popupHtml(f){
    let hm = '<div class="pop-name">'+escapeHtml(f.name)+'</div>';
    hm += '<div class="pop-line">'+escapeHtml(f.address||"")+', '+escapeHtml(f.city||"")+', RI '+escapeHtml(f.zip||"")+'</div>';
    if (nearLoc && f._dist!=null) hm += '<div class="pop-line">'+fmtMiles(f._dist)+' from '+escapeHtml(nearLoc.label)+' (straight line)</div>';
    const ov = at(f.ccn,"overall",LI);
    hm += '<div class="pop-line">'+(ov==null?'Not rated':ov+" of 5 stars overall")+(f.status!=="Open"?" · "+f.status:"")+'</div>';
    if (ov==null) hm += '<div class="pop-line">'+escapeHtml(notRatedReason(f,LI))+'</div>';
    hm += '<button type="button" class="pop-btn" data-open-facility="'+escapeHtml(f.ccn)+'">See full record</button>';
    return hm;
  }
  // what the hover label on a pin says: the home's name and its overall star rating
  function pinTip(f){
    const ov = at(f.ccn,"overall",LI);
    const out = [{t:f.name, c:"tm-tip-name"}, {t: ov==null ? "Not rated" : ov+" of 5 stars overall"}];
    if (ov==null) out.push({t:notRatedReason(f,LI), c:"tm-tip-note"});
    return out;
  }
  function buildMap(){
    if (tmap) return;
    tmap = makeMap(document.getElementById("map"), {
      popupHtml: key => { const f = byCCN[key]; return f ? popupHtml(f) : ""; },
      open: key => { location.hash = "f-"+key; }
    });
  }
  function refreshMap(fit){
    if (viewMode!=="map") { mapDirty = true; return; }
    buildMap(); if (!tmap) return;
    tmap.resize();
    const mappable = lastFiltered.filter(hasCoords);
    tmap.setMarkers(mappable.map(f => ({key:f.ccn, lat:f.lat, lng:f.lon, label:f.name+", "+f.place, tip:pinTip(f)})));
    tmap.setMe(nearLoc ? {lat:nearLoc.lat, lng:nearLoc.lng} : null);
    const missing = lastFiltered.length - mappable.length;
    const st = document.getElementById("mapStatus");
    if (st){
      if (!lastFiltered.length) st.textContent = "No homes match your filters, so there is nothing to show on the map.";
      else st.textContent = `Showing ${mappable.length} of ${lastFiltered.length} ${lastFiltered.length===1?"home":"homes"} on the map.` +
        (missing ? ` ${missing} can't be placed on the map yet. Find ${missing===1?"it":"them"} in List view.` : "");
    }
    if (fit){
      const pts = [];
      if (nearLoc){ pts.push([nearLoc.lat, nearLoc.lng]); mappable.slice(0,5).forEach(f=>pts.push([f.lat,f.lon])); }
      else mappable.forEach(f=>pts.push([f.lat,f.lon]));
      tmap.fit(pts, mappable.length===1 ? 15 : 13);
    }
    mapDirty = false;
  }
  function setViewMode(mode){
    viewMode = mode;
    mapPanel.hidden = (mode!=="map");
    tblWrap.hidden = (mode==="map"); sortRow.hidden = (mode==="map"); statusEl.hidden = (mode==="map");
    viewListBtn.setAttribute("aria-pressed", mode==="list" ? "true":"false");
    viewMapBtn.setAttribute("aria-pressed", mode==="map" ? "true":"false");
    if (mode==="map") refreshMap(true);
  }
  function nearStatus(msg){ nearStatusEl.textContent = msg; }
  function setNear(lat,lng,label){
    nearLoc = LISTMEM.loc = {lat,lng,label};
    nearClearBtn.hidden = false;
    let best = null;
    FAC.forEach(f => { if (!hasCoords(f)) return; const d = milesBetween(lat,lng,f.lat,f.lon); if (best===null || d<best) best=d; });
    state.sort = "dist"; state.dir = 1; radiusRow.hidden = false;
    nearStatus("Each home shows its distance from " + label + " (straight line, not driving distance).");
    if (label==="your location") nearStatusEl.append(" ", h("span",{text:"Your location stays in your browser; we don't receive or store it."}));
    if (best!==null && best>40) nearStatusEl.append(" ", h("span",{text:"Note: the nearest home is "+Math.round(best)+" miles away, so you may be outside Rhode Island."}));
    saveState(); render(); syncSort();
  }
  function clearNear(){ nearLoc = LISTMEM.loc = null; nearClearBtn.hidden=true; radiusRow.hidden=true; nearRadius = LISTMEM.radius = 0; radiusSel.value="0"; nearStatus("");
    if (state.sort==="dist"){ state.sort="name"; state.dir=1; } saveState(); render(); syncSort(); }
  function useMyLocation(){
    if (!navigator.geolocation){ nearStatus("Your browser can't share its location." + (ZIPS?" Try a ZIP code instead.":"")); return; }
    nearBtn.disabled = true;
    nearStatus("Finding your location…");
    navigator.geolocation.getCurrentPosition(pos => {
      nearBtn.disabled = false;
      setNear(pos.coords.latitude, pos.coords.longitude, "your location");
    }, err => {
      nearBtn.disabled = false;
      nearStatus((err && err.code===1 ? "Location access is blocked for this site. You can allow it in your browser's site settings." : "We couldn't work out your location.") + (ZIPS?" You can also enter a ZIP code.":""));
    }, {enableHighAccuracy:false, timeout:12000, maximumAge:300000});
  }
  function useZip(){
    const z = zipInput.value.trim().slice(0,5);
    if (!/^\d{5}$/.test(z)){ nearStatus("Enter a 5-digit ZIP code."); return; }
    const c = ZIPS && ZIPS[z];
    if (!c){ nearStatus("We don't have "+z+" in our Rhode Island ZIP list. It may be outside the state."); return; }
    setNear(c[0], c[1], "ZIP code "+z);
  }
  const anyCoords = FAC.some(hasCoords);
  const nearBtn = h("button",{type:"button",class:"btn-quiet",id:"nearBtn",text:"My location"});
  const zipInput = h("input",{id:"zipInput",type:"text",inputmode:"numeric",maxlength:"5",autocomplete:"postal-code",placeholder:"02903"});
  const zipGo = h("button",{type:"button",class:"btn-quiet",id:"zipGo",text:"Sort"});
  const nearClearBtn = h("button",{type:"button",class:"btn-quiet",id:"nearClear",hidden:true,text:"Stop using distance"});
  const radiusSel = h("select",{id:"f-radius"}, [0,5,10,20].map(m => h("option",{value:m,text: m ? "Within " + m + " miles" : "Any distance"})));
  const radiusRow = h("span",{class:"radius-row",hidden:true}, h("label",{for:"f-radius",class:"near-or",text:"Show homes"}), " ", radiusSel);
  radiusSel.addEventListener("change", () => { nearRadius = LISTMEM.radius = +radiusSel.value; render(); });
  const nearStatusEl = h("p",{class:"near-status",role:"status","aria-live":"polite"});
  const zipGroup = h("span",{id:"zipGroup"}, h("label",{class:"near-or",for:"zipInput",text:"a ZIP code"}), " ", zipInput, " ", zipGo);
  const nearOr = h("span",{class:"near-or",id:"nearOr",text:"or"});
  const nearRow = h("div",{class:"near-row",hidden:!anyCoords},
    h("span",{class:"near-or near-lead",text:"Sort by distance from"}), nearBtn, nearOr, zipGroup, radiusRow, nearClearBtn, nearStatusEl);
  nearBtn.addEventListener("click", useMyLocation);
  nearClearBtn.addEventListener("click", clearNear);
  zipGo.addEventListener("click", useZip);
  zipInput.addEventListener("keydown", e => { if (e.key==="Enter"){ e.preventDefault(); useZip(); } });
  if (!navigator.geolocation) nearBtn.hidden = true;
  if (!ZIPS) { zipGroup.hidden = true; nearOr.hidden = true; }

  const viewListBtn = h("button",{type:"button",class:"view-btn",id:"viewList","aria-pressed":"true",text:"List"});
  const viewMapBtn = h("button",{type:"button",class:"view-btn",id:"viewMap","aria-pressed":"false",text:"Map"});
  const viewBar = h("div",{class:"view-bar",role:"group","aria-label":"Show homes as",hidden:!anyCoords}, viewListBtn, viewMapBtn);
  viewListBtn.addEventListener("click", () => setViewMode("list"));
  viewMapBtn.addEventListener("click", () => setViewMode("map"));

  const mapStatus = h("p",{class:"map-status",id:"mapStatus",role:"status","aria-live":"polite"});
  const mapDiv = h("div",{id:"map"});
  const mapToList = h("button",{type:"button",id:"mapToList",text:"Switch to list view"});
  mapToList.addEventListener("click", () => { setViewMode("list"); viewListBtn.focus(); });
  const mapPanel = h("div",{id:"mapPanel",hidden:true}, mapStatus, mapDiv,
    h("p",{class:"map-note"}, "Pins show where each home is located; their color doesn't indicate quality. Point to a pin, or tap it, to see the home's name and overall star rating, then use ", h("strong",{text:"See full record"}), " for more. Prefer a list? ", mapToList, ", which shows the same homes and distances. Map tiles come from OpenStreetMap, which can see your IP address and the area of the map you are viewing."));
  const tblScroll = h("div",{class:"tbl-wrap homes-scroll"}, h("table",{class:"homes-tbl"}, thead, tbody));
  // When the list is wider than the screen, say so in words and give buttons that scroll it, since many
  // people don't know a table can scroll sideways or never see a scroll bar at the bottom of a long list.
  const hintTxt = h("span"), goL = h("button",{type:"button",class:"btn-quiet",text:"← Left"}), goR = h("button",{type:"button",class:"btn-quiet",text:"Right →"});
  const hint = h("div",{class:"scroll-hint",hidden:true}, hintTxt, h("span",{class:"btns"}, goL, goR));
  const step = () => Math.max(200, tblScroll.clientWidth * 0.7);
  goL.addEventListener("click", () => tblScroll.scrollBy({left:-step(), behavior:"smooth"}));
  goR.addEventListener("click", () => tblScroll.scrollBy({left:step(), behavior:"smooth"}));
  const updHint = () => {
    const over = tblScroll.scrollWidth - tblScroll.clientWidth;
    if (over <= 2 || tblScroll.hidden){ hint.hidden = true; return; }
    hint.hidden = false;
    const box = tblScroll.getBoundingClientRect();
    const hidden = [...thead.querySelectorAll("th")].filter(th => th.getBoundingClientRect().right > box.right + 2).length;
    hintTxt.textContent = hidden ? `This list is wider than your screen. ${hidden} more ${hidden===1?"column is":"columns are"} to the right. Use the buttons, or scroll sideways in the list.`
      : "You're at the right end of the list. Use the buttons, or scroll sideways, to go back.";
    goL.disabled = tblScroll.scrollLeft <= 2; goR.disabled = tblScroll.scrollLeft >= over - 2;
  };
  // Column headings that stay at the top of the screen once the real ones scroll away. The scrolling box
  // (needed to scroll sideways) stops the real headings from staying put on their own. A copy for sighted
  // users only: screen readers and the keyboard use the real headings.
  const strip = h("div",{class:"head-strip","aria-hidden":"true",hidden:true}), stripIn = h("div",{class:"head-strip-in"});
  strip.append(stripIn);
  let stripSig = "";
  const buildStrip = () => {
    const ths = [...thead.querySelectorAll("th")];
    const sig = ths.map(th => th.offsetWidth + th.textContent).join("|");
    if (sig === stripSig) return; stripSig = sig;
    stripIn.textContent = ""; stripIn.style.width = tblScroll.scrollWidth + "px";
    ths.forEach((th,i) => { const c = h("div",{class:"hs-cell"+(th.classList.contains("r")?" r":"")+(i===0?" first":""), style:`width:${th.offsetWidth}px`});
      [...th.childNodes].forEach(n => c.append(n.cloneNode(true))); c.querySelectorAll("button").forEach(b => b.tabIndex = -1); stripIn.append(c); });
  };
  strip.addEventListener("click", e => { const b = e.target.closest(".th-sort"); if (!b) return;
    const real = thead.querySelector('.th-sort[data-k="'+b.dataset.k+'"]'); if (real) real.click(); });
  const updStrip = () => {
    if (!tblScroll.isConnected){ window.removeEventListener("scroll", updStrip); document.documentElement.style.scrollPaddingTop = ""; return; }
    const tableMode = getComputedStyle(thead).display !== "none" && !tblScroll.hidden;
    // so a home brought into view with the keyboard isn't hidden under the bar and the copied headings
    document.documentElement.style.scrollPaddingTop = tableMode ? (listBar.offsetHeight + thead.offsetHeight + 8) + "px" : "";
    const r = thead.getBoundingClientRect(), barH = hint.hidden ? 0 : hint.offsetHeight, tb = tblScroll.getBoundingClientRect();
    const show = tableMode && r.bottom < barH && tb.bottom > barH + 60;
    strip.hidden = !show;
    if (!show) return;
    buildStrip();
    stripIn.style.transform = `translateX(${-tblScroll.scrollLeft}px)`;
    const first = stripIn.firstChild; if (first) first.style.transform = `translateX(${tblScroll.scrollLeft}px)`;
  };
  tblScroll.addEventListener("scroll", () => { updHint(); updStrip(); }, {passive:true});
  window.addEventListener("scroll", updStrip, {passive:true});
  new ResizeObserver(() => { updHint(); stripSig = ""; updStrip(); }).observe(tblScroll);
  const listBar = h("div",{class:"list-bar"}, hint, strip);
  const tblWrap = h("div",null, listBar, tblScroll);
  // Phones hide the column headings, so they get a sort menu instead.
  const SORTS = [   // [column, direction, label, group]
    ["dist",1,"Distance, nearest first","Home"],["name",1,"Name, A to Z","Home"],["name",-1,"Name, Z to A","Home"],["group",1,"Owner group, A to Z","Home"],["group",-1,"Owner group, Z to A","Home"],["beds",-1,"Beds, most first","Home"],["beds",1,"Beds, fewest first","Home"],
    ["overall",-1,"Overall rating, highest first","Star ratings"],["overall",1,"Overall rating, lowest first","Star ratings"],
    ["health",-1,"Inspection rating, highest first","Star ratings"],["health",1,"Inspection rating, lowest first","Star ratings"],
    ["staffing",-1,"Staffing rating, highest first","Star ratings"],["staffing",1,"Staffing rating, lowest first","Star ratings"],
    ["qm",-1,"Quality rating, highest first","Star ratings"],["qm",1,"Quality rating, lowest first","Star ratings"],
    ["hprd",-1,"Nurse hours, most first","Staffing"],["hprd",1,"Nurse hours, fewest first","Staffing"],
    ["adj",-1,"Case-mix adjusted nurse hours, most first","Staffing"],["adj",1,"Case-mix adjusted nurse hours, fewest first","Staffing"],
    ["adj12",-1,"Adjusted nurse hours, 12-month average, most first","Staffing"],["adj12",1,"Adjusted nurse hours, 12-month average, fewest first","Staffing"],
    ["rn",-1,"RN hours, most first","Staffing"],["rn",1,"RN hours, fewest first","Staffing"],
    ["turn",1,"Turnover, lowest first","Staffing"],["turn",-1,"Turnover, highest first","Staffing"],
    ["harm",-1,"Harm citations, most first","Inspections and fines"],["harm",1,"Harm citations, fewest first","Inspections and fines"],
    ["ij",-1,"Immediate jeopardy, most first","Inspections and fines"],["ij",1,"Immediate jeopardy, fewest first","Inspections and fines"],
    ["fines",-1,"Fines, highest first","Inspections and fines"],["fines",1,"Fines, lowest first","Inspections and fines"]];
  const sortSel = h("select",{id:"f-sort","aria-label":"Sort by"}, [...new Set(SORTS.map(s=>s[3]))].map(g =>
    h("optgroup",{label:g}, SORTS.map((s,i)=>s[3]===g ? h("option",{value:i,text:s[2]}) : null))));
  const syncSort = () => { const i = SORTS.findIndex(s=>s[0]===state.sort && (s[0]==="dist" || s[1]===state.dir)); sortSel.value = i<0 ? "" : i; };
  sortSel.addEventListener("change",()=>{ const s = SORTS[+sortSel.value]; if (!s) return;
    if (s[0]==="dist" && !nearLoc){ syncSort(); nearStatus("To sort by distance, use My location or enter a ZIP code above."); (zipGroup.hidden ? nearBtn : zipInput).focus(); return; }
    sortBy(s[0], s[1], false); });
  const sortRow = h("div",{class:"sort-row"}, h("label",{for:"f-sort",text:"Sort by"}), sortSel);

  sec.append(
    h("div",{class:"sec-head"}, h("div",null, h("h2",{text:"All homes"}), h("p",{class:"small",style:"margin:0",text:`Ratings from the ${D.meta.latest_label} CMS release. Staffing hours are the latest CMS reports. Sort with the column headings, or the Sort by menu on a phone, and select a home to see its full record.`}))),
    h("div",{class:"filters"}, city, group, stars, h("label",{for:"f-closed"}, closed, "Include closed homes"), count),
    nearRow, searchBox, sortRow,
    h("details",{class:"list-key small",id:"list-key"}, h("summary",{text:"What the tags and columns mean"}),
      h("p",{style:"margin:6px 0 0"}, h("strong",{text:"Special Focus"}), ": one of the few homes CMS has singled out for a long record of serious problems. ",
        h("strong",{text:"Special Focus candidate"}), ": on CMS's shortlist for that program. ", h("strong",{text:"Cited for abuse"}), ": the home carries CMS's abuse icon, its warning that the home was cited for abuse. ", h("strong",{text:"Repeat problems"}), ": cited for the same kind of problem, such as medication errors or kitchen and food safety, at 3 or more inspections in the last 3 years. The home's page lists them, with questions to ask. ",
        h("strong",{text:"Harm citations"}), " are inspection findings at severity G or higher. See ", h("a",{href:"#harms",text:"recent harm citations"}), ". ", h("strong",{text:"Immediate jeopardy"}), " citations are severity J, K, or L, CMS's most serious level: a resident was seriously harmed, or was likely to be. They are also counted in harm citations. ", h("strong",{text:"High contract staffing"}), " and ", h("strong",{text:"Weekend staffing drop"}), " come from one quarter of CMS's daily staffing records. ", h("strong",{text:NEWOWNER_TAG}), ": the home was sold, or a new company took over managing it, in the last 12 months, from ABC-RI's sales records. ", h("strong",{text:"Not Medicare-certified"}), ": licensed by RIDOH but not certified by Medicare, so none of the ratings or figures below apply to it. ", h("a",{href:"#about",text:"More about these terms"})),
      h("p",{style:"margin:8px 0 0"}, h("strong",{text:"Case-mix adjusted nurse hrs/res/day"}), ": total nurse staff hours per resident per day, adjusted by CMS for how much care the home's residents need. Homes with sicker, higher-need residents are expected to staff more, so this puts homes on a level footing. If the adjusted number is lower than the unadjusted one next to it, the residents needed more care than the raw hours suggest. CMS uses this figure for the staffing star rating. ",
        h("strong",{text:"Adjusted nurse hrs, 12-month average"}), ": the same adjusted hours averaged over the last four quarters of payroll data, so one unusual quarter can't make a home look much better or worse than its usual staffing. Shown only when CMS has all four quarters. ",
        h("strong",{text:"RN hrs"}), ": registered nurse hours per resident per day. ",
        h("strong",{text:"Turnover"}), ": the share of nursing staff (registered nurses, licensed practical nurses, and nurse aides) who stopped working at the home over 12 months, from CMS. Lower is better. ",
        h("strong",{text:"Not rated"}), ": CMS doesn't publish a rating for homes that aren't Medicare-certified, homes in the Special Focus program, or homes that have closed."),
      PBJ_Q ? h("p",{style:"margin:8px 0 0"}, h("span",{text:"The High contract staffing and Weekend staffing drop tags use CMS's daily payroll records for " + PBJ_Q + "."})) : null),
    starKey(),
    h("p",{class:"small cmp-hint",text:"Check up to 3 homes to compare them side by side."}),
    viewBar, statusEl, mapPanel, tblWrap
  );
  cmpUpdate();
  const keyEl = sec.querySelector("#list-key");
  if (LISTMEM.keyOpen != null) keyEl.open = LISTMEM.keyOpen;
  else if (window.matchMedia && matchMedia("(min-width:901px) and (min-height:501px)").matches) keyEl.open = true;   // open on wide screens, tap to open on phones
  keyEl.addEventListener("toggle", () => { LISTMEM.keyOpen = keyEl.open; });
  if (nearLoc){   // coming back to the list with a location still set
    nearClearBtn.hidden = false; radiusRow.hidden = false; radiusSel.value = String(nearRadius);
    if (/^ZIP code \d{5}$/.test(nearLoc.label)) zipInput.value = nearLoc.label.slice(-5);
    nearStatus("Each home shows its distance from " + nearLoc.label + " (straight line, not driving distance).");
  }
  render(); syncSort();
  LIST_SORT = (k, dir) => { state.sort = k; state.dir = dir; saveState(); setViewMode("list"); render(); syncSort(); sec.scrollIntoView({behavior:"smooth", block:"start"}); };
  if (!SALES) salesReady.then(() => { if (tbody.isConnected && SALES) render(); });
  return sec;
}

// When the current owner group took over a home, from the sales site's sales.json. Uses the newest completed sale
// to the home's owner group on this site (or, if none matches, the newest completed sale CMS's files already cover),
// reaching back through earlier sales to the same buyer, and the start of any management agreement if that came
// first. null means no sale on record, so the group has run the home at least as long as the records reach.
const DATA_END_ISO = LATEST + "-01";   // first day of the newest CMS month; CUT3 is exactly three years before it
function ownerStart(f){
  const evs = (((SALES && SALES.homes) || {})[f.ccn] || []).filter(e => !e.pending && e.date && e.date < DATA_END_ISO);
  if (!evs.length) return null;
  const grp = (f.x||{}).owner_group;
  let i = evs.findIndex(e => e.buyer === grp); if (i < 0) i = 0;
  let start = null;
  for (const e of evs.slice(i)){
    if (e.buyer !== evs[i].buyer) break;
    [e.date, e.mgmt_start].forEach(d => { if (d && (!start || d < start)) start = d; });
  }
  return start;
}
// Citations and fines for one home from `from` (YYYY-MM-DD) to the newest CMS file, counted the same way as STATS.
function windowStats(ccn, from){
  const c = (D.citations[ccn]||[]).filter(r => r[0] >= from && r[5]==="H" && r[7]);
  const p = (D.penalties[ccn]||[]).filter(r => r[0] >= from && r[5]===1 && r[1]==="Fine");
  const yrs = Math.max(0, (new Date(DATA_END_ISO + "T00:00:00Z") - new Date(from + "T00:00:00Z")) / (365.25*864e5));
  return {harm: c.filter(r => "GHIJKL".includes(r[2])).length, ij: c.filter(r => "JKL".includes(r[2])).length,
    fines: p.reduce((a,r)=>a+(r[2]||0),0), yrs};
}
let ownersMode = "owner";   // "owner": only while the current owner ran the home; "all": last three years
function viewOwners(){
  const open = FAC.filter(f=>f.status==="Open");
  const groups = {};
  open.forEach(f => { const g = (f.x||{}).owner_group || "(not set)"; (groups[g] = groups[g] || []).push(f); });
  const btnOwner = h("button",{type:"button",class:"view-btn",text:"Only while the current owner ran the home"});
  const btnAll = h("button",{type:"button",class:"view-btn",text:"Last three years, whoever ran it"});
  const note = h("p",{class:"small",role:"status","aria-live":"polite"});
  const thHarm = h("th",{class:"r"}), thIJ = h("th",{class:"r"}), thFines = h("th",{class:"r"}), thYrs = h("th",{class:"r"});
  const tb = h("tbody");
  function draw(){
    const own = ownersMode === "owner";
    btnOwner.setAttribute("aria-pressed", own ? "true" : "false");
    btnAll.setAttribute("aria-pressed", own ? "false" : "true");
    thHarm.textContent = own ? "Harm citations per home (current owner)" : "Harm citations per home (3 yrs)";
    thIJ.textContent = own ? "Immediate jeopardy (current owner)" : "Immediate jeopardy (3 yrs)";
    thFines.textContent = own ? "Fines (current owner)" : "Fines (3 yrs)";
    thYrs.textContent = "Avg years counted";
    const rows = Object.entries(groups).map(([g, fs]) => {
      // A Special Focus Facility has no CMS star rating while in the program. ABC-RI counts it as 0 stars in group averages.
      const stars = f => (ser(f.ccn,"sff")||[])[LI]==="SFF" ? 0 : at(f.ccn,"overall",LI);
      const avg = k => { const v = fs.map(f=> k==="overall" ? stars(f) : lastVal(ser(f.ccn,k))[0]).filter(x=>x!=null); return v.length ? v.reduce((a,b)=>a+b,0)/v.length : null; };
      const w = fs.filter(f=>f.ccn).map(f => { const st = own ? ownerStart(f) : null; return windowStats(f.ccn, st && st > CUT3 ? st : CUT3); });
      const sum = k => w.reduce((a,x)=>a+x[k],0);
      return {g, fs, n:fs.length, beds:fs.reduce((a,f)=>a+(num(f.beds)||0),0), overall:avg("overall"), hprd:avg("hprd"), rn:avg("rn_hprd"), turn:avg("turnover"),
        harm: sum("harm"), ij: sum("ij"), fines: sum("fines"), yrs: w.length ? sum("yrs")/w.length : null};
    }).sort((a,b)=> b.n - a.n || a.g.localeCompare(b.g));
    tb.replaceChildren();
    rows.forEach(r => tb.append(h("tr",null,
      h("td",null, h("div",{class:"nm",text: r.g === "Nonprofit" ? "Nonprofit homes (not one owner)" : r.g}), r.g === "Nonprofit" ? h("div",{class:"sub",text:"Separate nonprofit organizations, grouped here only for comparison. The totals add up homes with no common owner."}) : null, h("div",{class:"sub"}, r.fs.map((f,i)=>[i?", ":"", h("a",{href:"#f-"+f.ccn,text:f.name})]))),
      h("td",{class:"r num",text:r.n}), h("td",{class:"r num",text:Math.round(r.beds)}),
      h("td",{class:"r num",text:fmt(r.overall,1)}), h("td",{class:"r num",text:fmt(r.hprd)}), h("td",{class:"r num",text:fmt(r.rn)}),
      h("td",{class:"r num",text:r.turn==null?"–":fmt(r.turn,1)+"%"}),
      h("td",{class:"r num",text:fmt(r.harm/r.n,1)}), h("td",{class:"r num",text:r.ij}), h("td",{class:"r num",text:money(r.fines)}),
      h("td",{class:"r num",text:r.yrs==null?"–":fmt(r.yrs,1)}))));
    note.textContent = !own ? "Counting the last three years for every home, including any time before the current owner took over ownership or management."
      : SALES ? "Counting from when the current owner began running each home, up to three years back. Homes with no sale on ABC-RI's sales site are counted for the full three years."
      : "Sale dates from ABC-RI's sales site could not be loaded, so every home is counted for the full three years.";
  }
  btnOwner.addEventListener("click", () => { ownersMode = "owner"; draw(); });
  btnAll.addEventListener("click", () => { ownersMode = "all"; draw(); });
  draw();
  if (!SALES) salesReady.then(() => { if (tb.isConnected && SALES) draw(); });
  app.append(
    h("section",null, h("h1",{text:"Owner groups"}),
      h("p",{class:"lede",text:"Open homes grouped by who runs them. Groups are ABC-RI's reading of CMS ownership records and state filings; CMS's own chain names can differ. Averages are simple averages across the group's homes. A Special Focus Facility has no CMS star rating while it is in the program, so it counts as 0 stars in the average. Citation and fine totals cover at most the last three years. Choose whether to count only the time the current owner has run each home (from the start of any management agreement or the sale date, whichever came first) or the whole three years."})),
    h("section",null,
      h("div",{class:"view-bar",role:"group","aria-label":"Count citations and fines"}, btnOwner, btnAll), note,
      h("div",{class:"tbl-wrap"}, h("table",null,
      h("thead",null,h("tr",null, h("th",{text:"Owner group and homes"}), h("th",{class:"r",text:"Homes"}), h("th",{class:"r",text:"Beds"}), h("th",{class:"r",text:"Avg overall stars"}),
        h("th",{class:"r",text:"Avg nurse hrs"}), h("th",{class:"r",text:"Avg RN hrs"}), h("th",{class:"r",text:"Avg turnover"}), thHarm, thIJ, thFines, thYrs)), tb)),
      h("p",{class:"small",text:"Avg years counted is how many years of citations and fines the totals cover for each home, averaged across the group. A group that took over ownership or management of its homes recently has had less time to be cited."}))
  );
}

// Patterns in harm citations: fixed text, counted by hand in November 2026 from the harm
// citations and their plain-language summaries. Recount every 6 to 12 months (see the
// ABC-RI sites reference file). Every string here has a Spanish entry in i18n-es.js.
function viewPatterns(){
  const P = (t)=>h("p",{text:t});
  const LI = (b,t)=>h("li",null,h("strong",{text:b})," "+t);
  app.append(h("section",{style:"max-width:75ch"},
    h("h1",{text:"Patterns in harm citations"}),
    h("p",{class:"lede",text:"We read every harm citation on this site from the last three years and sorted them by what actually happened."}),
    P("From November 2023 to August 2026, inspectors cited 54 Rhode\u00a0Island nursing homes 210 times for harming a resident or putting residents in immediate jeopardy. A few problems account for much of it:"),
    h("ul",{class:"patterns"},
      LI("Residents with dementia getting out.","19 times at 13 homes, 17 of them at the immediate jeopardy level. Residents were found in busy roads, outside in a snowstorm with frostbite, and at a coffee shop 13 miles away."),
      LI("The wrong food or drink texture.","10 homes were cited at the immediate jeopardy level for serving food that wasn't pureed or ground as ordered, serving drinks that weren't thickened properly (often because staff thickened them by guesswork), or not acting when a resident was choking. Two residents choked to death."),
      LI("Medication errors that hurt a resident.","25 citations at 19 homes. In 10 of them, a resident was given someone else's medicines."),
      LI("Falls while staff helped a resident.","16 citations were for falls or injuries while staff helped a resident walk, move, turn in bed, or bathe, many with broken bones. In 8 of them, one aide did alone what the care plan said took two people."),
      LI("One resident hurting another.","13 of the 19 abuse citations we have summarized were one resident against another, including 3 sexual assaults between residents with dementia.")
    ),
    P("Infection control is the citation the most homes get: 63 homes were cited at least once in these three years. It covers things like handwashing, wearing protective gear, keeping sick residents apart, cleaning shared equipment between residents, and keeping germs out of the water system. Most of these citations were at a lower level, but 7 homes were cited at the immediate jeopardy level. For example, staff shared blood sugar meters between residents without disinfecting them properly, a cook worked without a mask during her COVID-19 isolation period (26 residents tested positive within days), and a home skipped required water flushing and testing before a resident got Legionnaires' disease."),
    h("h2",{text:"Questions to ask a nursing home",style:"margin-top:20px"}),
    h("ul",{class:"patterns"},
      h("li",{text:"Who checks that each resident gets the diet the doctor ordered?"}),
      h("li",{text:"If the care plan says two staff for a transfer, what happens when only one is free?"}),
      h("li",{text:"How are wander alarms checked, and are every exit, stairwell, and elevator covered?"}),
      h("li",{text:"How do nurses confirm a resident's identity before giving medications? What does your training around medication administration look like?"}),
      h("li",{text:"What do you do to protect residents from a resident who is aggressive or wanders into rooms?"})
    ),
    h("p",null, "More questions are in our ", h("a",{href:"visit-checklist.pdf",target:"_blank",rel:"noopener",text:"printable visit checklist"}), " (", h("a",{href:"visit-checklist-large-print.pdf",target:"_blank",rel:"noopener",text:"large print version"}), ")."),
    h("h2",{text:"How we counted",style:"margin-top:20px"}),
    h("p",null, "We counted citations from CMS inspections dated November 8, 2023 to August 31, 2026, the newest in CMS's October 2026 files. A harm citation is severity G or higher, and immediate jeopardy is J or higher (see ", h("a",{href:"#about",text:"About the data"}), "). We grouped the harm citations by hand from our plain-language summaries of each inspection report, which covered 206 of the 210 when we counted (the other 4 were summarized later); one citation can fall in more than one group. We left out 4 citations from these years that CMS removed early. The infection control count includes citations at every severity level. To see each harm-level citation from the past 12 months, go to ", h("a",{href:"#harms",text:"Recent harm citations"}), "."),
    h("p",null, "These totals differ slightly from the counts on each home's page and in the home list, which go back three years from the first day of the newest CMS month."),
    h("p",{class:"small",text:"Counted November 2026. We plan to update these counts every 6 to 12 months."})
  ));
}

// Staffing and quality explainer. Every source cited below was opened and checked
// November 12, 2026. The Rhode Island findings are ABC-RI's own analysis: harm citations vs 3-year average
// staffing at 68 open homes (Oct 2023 to Oct 2026), and RI daily payroll records 2017 to 2026 around 576
// standard inspections. The weekend figure is the average home's weekend drop in the April to June 2026 payroll data.
function viewStaffing(){
  const P = (t)=>h("p",{text:t});
  const ext = (href, text)=>h("a",{href, target:"_blank", rel:"noopener", text});
  const RI = "Rhode Island";
  const card = (title, ...kids)=>h("div",{class:"card"}, h("h3",{text:title}), ...kids);
  const srcs = (...links)=>h("p",{class:"small"}, h("span",{text:links.length > 1 ? "Sources:" : "Source:"}), " ", ...links.flatMap((l,i)=> i ? [" · ", ext(l[0], l[1])] : [ext(l[0], l[1])]));
  const item = (b, t)=>h("li",null, h("strong",{text:b}), " ", h("span",{text:t}));
  app.append(h("section",{class:"care",style:"max-width:1000px"},
    h("h1",{text:"Staffing and quality: what matters most, and why the numbers don't always match"}),
    h("p",{class:"lede",text:"Decades of research link the quality of nursing home care to staffing: enough nursing time for how much care the residents need, especially time from registered nurses (RNs), and a stable, well-trained staff, with low turnover and little use of temporary agency workers."}),
    h("p",{class:"lede",text:"On this site, though, a home's staffing and its ratings don't always line up. That is not because staffing doesn't matter. It is because of when, and how, each one is measured. This page explains both, for people choosing a nursing home for themselves, for families, and for professionals helping someone choose."}),
    h("h2",{text:"What the research shows"}),
    h("div",{class:"grid g2"},
      card("Enough staff for how much care residents need",
        P("“Decades of evidence support the association between inadequate nurse staffing and poor quality of care in nursing homes,” according to the National Academies of Sciences, Engineering, and Medicine."),
        P("CMS's own 2022 staffing study found a strong link to safety and quality of care at 0.45 RN hours, 2.45 nurse aide hours, and 3.30 total nursing hours per resident per day."),
        P("CMS based federal minimum staffing rules on that study in 2024. It repealed them in December 2025, after Congress barred enforcing them. The repeal did not change what the study found."),
        P("Rhode\u00a0Island has its own minimum. Since January 1, 2026, state law has required each nursing home to provide a quarterly average of at least 3.58 hours of direct nursing care per resident per day."),
        P("Residents who need more help need more staff. That is why CMS adjusts each home's nurse hours for how much care its residents need. This “case-mix adjusted” figure is the one CMS uses for the staffing star, and each home's page shows it next to the hours the home reports."),
        srcs(["https://www.ncbi.nlm.nih.gov/books/NBK584659/","National Academies, 2022"], ["https://www.federalregister.gov/documents/2024/05/10/2024-08273/medicare-and-medicaid-programs-minimum-staffing-standards-for-long-term-care-facilities-and-medicaid","CMS, Federal Register, 2024"], ["https://www.federalregister.gov/documents/2025/12/03/2025-21792/medicare-and-medicaid-programs-repeal-of-minimum-staffing-standards-for-long-term-care-facilities","CMS, Federal Register, 2025"], ["https://webserver.rilegislature.gov/Statutes/TITLE23/23-17.5/23-17.5-32.htm","R.I. Gen. Laws \u00a7 23-17.5-32"])),
      card("Registered nurses most of all",
        P("Of all nursing staff, RN staffing has the most consistent links to residents' outcomes. RNs assess residents, catch changes in their condition, and supervise other staff."),
        P("Early in the COVID-19 pandemic, Connecticut nursing homes with more RN time had fewer cases and deaths. Each extra 20 minutes of RN time per resident per day went with 22% fewer cases and 26% fewer deaths."),
        srcs(["https://theconsumervoice.org/wp-content/uploads/2025/03/Nursing-home-staffing-studies-2024-updated.pdf","Harrington and Halifax, UCSF, 2025"], ["https://psnet.ahrq.gov/issue/relationship-between-registered-nurses-and-nursing-home-quality-integrative-review-2008-2014","Dellefield and others, 2015"], ["https://doi.org/10.1111/jgs.16689","Li and others, 2020"])),
      card("Low turnover",
        P("Staff who stay get to know each resident's needs and habits. Higher turnover is consistently linked to poorer quality."),
        P("Turnover is very high nationally. Using CMS payroll records for 2017 and 2018, researchers found that a typical nursing home's nursing staff turnover was 94% a year. It was 135% at typical 1-star homes and 77% at typical 5-star homes."),
        srcs(["https://doi.org/10.1111/jgs.17843","Zheng and others, 2022"], ["https://doi.org/10.1377/hlthaff.2020.00957","Gandhi, Yu, and Grabowski, 2021"], ["https://www.rand.org/pubs/external_publications/EP20050623.html","Castle and Engberg, 2005"])),
      card("Little use of agency staff",
        P("Agency (contract) workers fill gaps, but they may not know the residents or the home's routines. Homes with more agency aides had lower quality, and homes that relied more on contract RNs and LPNs had more inspection citations."),
        P("A 2024 national study found that a 10% increase in agency nursing staff went with lower odds of a higher star rating."),
        srcs(["https://doi.org/10.1177/1077558707312494","Castle, Engberg, and Men, 2008"], ["https://doi.org/10.1177/1077558705283128","Bourbonniere and others, 2006"], ["https://www.beckershospitalreview.com/post-acute/agency-nurses-linked-to-lower-cms-ratings-2-notes","Pradhan and others, 2024 (summary)"])),
      card("Training",
        P("Nurse aides give most of the hands-on care. Homes in states that require more hands-on (clinical) training for aides than the federal minimum of 16 hours had better results for pain, falls with injury, and depression. The National Academies also calls for better training and competency requirements for nursing home staff."),
        srcs(["https://doi.org/10.1093/geront/gnw049","Trinkoff and others, 2017"], ["https://www.ncbi.nlm.nih.gov/books/NBK584659/","National Academies, 2022"]))),
    h("h2",{text:"Why a home's staffing and ratings don't always match"}),
    P("If staffing matters this much, why does this site show some homes with high staffing and poor ratings, or low staffing and good ratings? Mostly because the two are measured at different times, and because staffing changes from day to day."),
    h("h3",{text:"The numbers describe different times"}),
    h("ul",{class:"why-list"},
      item("Staffing is one recent quarter.", "Staffing figures are 3-month averages from payroll records. CMS adds each quarter about three months after it ends and keeps it for three monthly releases, so the figures are 3 to 6 months old. The October release, for example, covers April to June."),
      item("Ratings look back years.", "Health inspection ratings are built from several years of inspections. Since July 2025, the most recent standard inspection counts for 75% of the score. Complaint inspections can happen at any time, and harm citations stay on a home's record for years."),
      item("Homes change after inspections and sales.", "A home may hire after a bad inspection, or cut staff after a good one. A new owner may change staffing within months, while the ratings still reflect the old owner. For a while, a home's staffing and its ratings describe different periods. A home that hired in the spring of 2026 can show strong staffing next to harm citations from 2024 and 2025, when it had far fewer staff.")),
    h("h3",{text:"Staffing goes up and down"}),
    h("ul",{class:"why-list"},
      item("Averages hide short-staffed days.", "In April to June 2026, weekend nurse staffing at the average " + RI + " home was about 15% lower than on weekdays. A quarterly average does not show the nights and weekends when residents may wait longest for help."),
      item("Staffing rises when inspectors are there.", "Our review of " + RI + "'s daily payroll records from 2017 to 2026 found that nursing time rose by about 6 minutes per resident per day on the four days ending with the inspection date CMS lists, then went back to normal the next day. Inspectors may see a better-staffed home than residents usually get. How we checked: for 576 standard inspections, we compared each home's nurse hours per resident on each day with its own usual level for that day of the week. Complaint inspections, which homes can't predict, showed no such rise."),
      item("The number of residents changes.", "Hours are counted per resident. If a home loses residents but keeps the same staff, its hours per resident go up without any new hiring."),
      item("Payroll records have gaps and errors.", "Missing or late payroll records can make a home's hours look too low or too high. CMS gives a home 1 staffing star automatically when its payroll records are late, when it reports 4 or more days in a quarter with no RN hours, or when it fails a staffing audit. A change of more than about 1 hour in a single update is rare and worth checking against the next update.")),
    h("h3",{text:"Hours alone don't show who is caring"}),
    h("ul",{class:"why-list"},
      item("Sicker residents need more.", "A home that cares for many very sick residents can report high hours and still fall short of what those residents need. Compare case-mix adjusted hours, not only reported hours."),
      item("Who works the hours matters.", "Total hours count an hour from an aide the same as an hour from an RN, and an agency worker or new hire the same as someone who has known the residents for years. That is why RN hours, turnover, and agency use matter so much.")),
    P("This is also what we see in " + RI + ". Across 68 homes from October 2023 to October 2026, staff turnover tracked most closely with harm citations, at homes of every size. Total hours on their own did not, for the reasons above. How we checked: we compared each home's harm citations with its staffing and turnover averaged over the same three years, and again per 100 residents so bigger homes didn't skew the result. Turnover was the only measure linked to harm citations both ways."),
    h("p",{class:"small"}, h("span",{text:"Sources:"}), " ", ext("https://www.hansonbridgett.com/publication/250620-5000-cms-five-star-impacts","Hanson Bridgett on the July 2025 rating changes"), " · ", ext("https://www.cms.gov/files/document/five-star-users-guide-september-2026.pdf","CMS Five-Star Technical Users' Guide, September 2026"), " · ", ext("https://CMS.gov/medicare/provider-enrollment-and-certification/certificationandcomplianc/downloads/consumerfactsheet.pdf","CMS Five-Star consumer fact sheet")),
    h("h2",{text:"What to look for"}),
    h("ul",null,
      h("li",{text:"Case-mix adjusted hours and RN hours over time, not just this quarter. Each home's page has charts going back to 2019."}),
      h("li",{text:"Staff turnover, and whether the home is tagged for high contract staffing or a weekend staffing drop."}),
      h("li",{text:"Inspection reports, especially harm citations, and when they happened."}),
      h("li",null, h("span",{text:"Visits at different times, including evenings and weekends. Ask how long staff have worked there, how often the home uses agency staff, and how new aides are trained. Our"}), " ", h("a",{href:"visit-checklist.pdf",target:"_blank",rel:"noopener",text:"printable visit checklist"}), " ", h("span",{text:"has more questions."}))),
    h("p",null, h("a",{href:"#home",text:"Look up a nursing home"}), " · ", h("a",{href:"#about",text:"About the data"}))));
}
function viewAbout(){
  const gaps = []; for (let t = mi("2019-01"); t <= mi(LATEST); t++){ const m = Math.floor(t/12)+"-"+String(t%12+1).padStart(2,"0"); if (!M.includes(m)) gaps.push(mlabel(m)); }
  const P = (t)=>h("p",{text:t});
  app.append(h("section",{style:"max-width:75ch"},
    h("h1",{text:"About the data"}),
    P(`Most of what's here comes from the Centers for Medicare & Medicaid Services (CMS) Care Compare nursing home files, which CMS publishes every month. Owner groups, sales, union, dementia care, Medicaid, and spending figures are added by ABC-RI from other sources, noted on each home's page. This site keeps every monthly release since January 2019, so you can see how a home has changed over time, not just where it stands today. The newest data is from the ${D.meta.latest_label} release.`),
    P(`A few Rhode Island nursing homes are licensed by the state (RIDOH) but not certified by Medicare or Medicaid, so CMS publishes no data on them at all: no star ratings, staffing, inspections, or fines. They're marked "Not Medicare-certified" and still listed here, with the basic facility information RIDOH publishes, so the directory is complete, but none of the comparisons on this site apply to them. RIDOH still inspects them, so each one's page lists RIDOH's inspection reports with plain-language summaries.`),
    h("h2",{text:"What the ratings mean",style:"margin-top:20px"}),
    P("CMS rates each home from 1 to 5 stars. The overall rating starts from the health inspection rating, then moves up or down based on staffing and quality measures. Inspection ratings are based on the last few years of inspections, so a home's rating can lag behind recent changes."),
    h("p",null, h("span",{text:"What staffing tells you about care, and why it doesn't always match a home's ratings:"}), " ", h("a",{href:"#staffing",text:"Staffing and quality"})),
    h("h2",{text:"Inspection severity",style:"margin-top:20px"}),
    h("div",{class:"sev-key"}, ["s1","s2","s3","s4"].map((c,i)=>h("span",null,h("span",{class:"sev "+c,text:["A-C","D-F","G-I","J-L"][i]}), SEVTXT[c]))),
    P("For homes that are open, this site counts every health inspection citation from the last three years except the ones CMS removed early. Care Compare shows each home's three most recent standard inspections and about three years of complaint inspections, so for a home inspected often, it stops showing citations from the last three years. This site still counts those, with a note. CMS also sometimes stops listing a citation early, which can happen after a dispute. Those are shown grayed in the home's list of inspections and are not counted."),
    P("Within each group, a later letter means the problem affected more residents. Harm citations (G and above) are the most serious; immediate jeopardy (J and above) means residents faced serious injury or death."),
    // Checked against the October 2026 CMS data: across the 70 open homes, the number of
    // beds and harm citations in the past 3 years have a correlation of 0.51 (moderate; 0.49 before aged-out
    // citations were counted, November 28, 2026).
    P("Bigger homes tend to get more citations, because more beds means more residents and more chances for something to go wrong. In Rhode\u00A0Island, the link between a home's number of beds and its harm citations is moderate. How we checked: across the 70 open homes in CMS's October 2026 release, we compared each home's number of beds with its harm citations in the last three years. The correlation was 0.51, where 0 means no link and 1 a perfect one."),
    h("h2",{text:"Special Focus Facilities",style:"margin-top:20px"}),
    P("CMS names a small number of homes in each state Special Focus Facilities because they have a long record of serious problems. In CMS's words, they have \u201ca persistent record of noncompliance leading to poor quality of care.\u201d A Special Focus Facility is inspected at least every six months and faces tougher penalties. To leave the program, it must pass two standard inspections in a row with 12 or fewer citations, none more serious than E. A home that does not improve can lose its Medicare and Medicaid funding."),
    P("CMS gives each state a set number of Special Focus Facility slots. Rhode\u00a0Island has one, so only one home in the state is in the program at a time. RIDOH picks it from CMS's list of candidates."),
    h("p",{class:"small"}, h("span",{text:"Source:"}), " ", h("a",{href:"https://www.cms.gov/files/document/qso-23-01-nh-revised-2026-01-28.pdf",target:"_blank",rel:"noopener",text:"CMS, QSO-23-01-NH, revised January 28, 2026 (Appendix A)"})),
    P("A Special Focus candidate is on CMS's monthly list of the homes with the worst inspection records in the state. The state picks new Special Focus Facilities from that list, so being a candidate does not mean a home has been chosen."),
    h("h2",{text:"Staffing",style:"margin-top:20px"}),
    P("Staffing hours come from payroll records each home submits (Payroll-Based Journal). They are 3 to 6 months old: CMS adds each quarter about three months after it ends and keeps it for three monthly releases. Turnover data begins in 2022, and the nursing case-mix index (how much care residents need) in 2024, because CMS started publishing them then. A higher case-mix index means residents need more care."),
    P("Homes with a “High contract staffing” or “Weekend staffing drop” flag have a “Staffing detail” section on their own page with the numbers behind it. That section comes from CMS's daily (not monthly) payroll staffing records, covering one quarter (currently "+PBJ_Q+") rather than the running monthly history used everywhere else on this site. “High contract staffing” means at least 10% of a home's nurse hours that quarter came from contract or agency staff rather than its own employees; “Weekend staffing drop” means weekend staffing ran at least 20% below weekday staffing. Both are fixed lines that ABC-RI uses for every home, not a clinical standard."),
    h("h2",{text:"Things to keep in mind",style:"margin-top:20px"}),
    h("ul",null,
      h("li",{text:`CMS skipped or the archive lacks a few months: ${gaps.join(", ")}.`}),
      h("li",{text:"Citations and fines from before about 2016 are incomplete, because the oldest releases here only reached back about three years."}),
      h("li",{text:"\"Change of owner\" lines on a home's \"Over time\" chart, and the owner headings in its list of inspections, come from ABC-RI's sales records. Each owner's time starts on the date it took over management, when that is known, or else on the sale date. New owners often start managing a home months before the sale is approved, and management agreements are not public, so a change may have started earlier than shown."}),
      h("li",{text:"If the sales records can't be loaded, the chart shows \"New operator name\" lines instead. Those mark when the legal business name on file with CMS changed. That usually means a change of ownership or a new operating company, but sometimes it is only a rename."}),
      h("li",{text:"Owner groups, union, dementia, Medicaid, and spending figures are added by ABC-RI from other sources noted on each home's page."}),
      h("li",{text:"A few Rhode Island nursing homes are not in CMS data at all (they are not certified for Medicare or Medicaid), so they aren't rated here."})
    ),
    h("h2",{text:"Explore the data",style:"margin-top:20px"}),
    h("p",{text:"Researchers, reporters, policymakers, and people looking for care for themselves or someone else can chart, filter, and download Brown University's LTCFocus figures for every Rhode Island nursing home from 2011 to 2023."}),
    h("p",null, h("a",{href:"#explore",text:"Explore the LTCFocus data"})),
    h("h2",{text:"Related ABC-RI resources",style:"margin-top:20px"}),
    h("p",null, "Looking at assisted living instead of a nursing home? See our companion ", h("a",{href:"https://alinspections.abc-ri.org",target:"_blank",rel:"noopener",text:"Rhode Island Assisted Living Inspection Reports and Data"}), " site, which covers RIDOH inspections for assisted living residences the same way this site covers CMS data for nursing homes."),
    h("p",null, "Planning a visit? Download our ", h("a",{href:"visit-checklist.pdf",target:"_blank",rel:"noopener",text:"printable visit checklist"}), " (", h("a",{href:"visit-checklist-large-print.pdf",target:"_blank",rel:"noopener",text:"large print version"}), ") of questions to ask and things to look for."),
    h("h2",{text:"Sources",style:"margin-top:20px"}),
    h("p",null, "CMS nursing home data archive: ", h("a",{href:"https://data.cms.gov/provider-data/archived-data/nursing-homes",target:"_blank",rel:"noopener",text:"data.cms.gov/provider-data/archived-data/nursing-homes"})),
    h("p",null, "CMS Care Compare: ", h("a",{href:"https://www.medicare.gov/care-compare/",target:"_blank",rel:"noopener",text:"medicare.gov/care-compare"})),
    h("p",null, "CMS Special Focus Facility program rules (QSO-23-01-NH, revised January 2026): ", h("a",{href:"https://www.cms.gov/files/document/qso-23-01-nh-revised-2026-01-28.pdf",target:"_blank",rel:"noopener",text:"cms.gov"})),
    h("p",null, h("span",{text:"LTCFocus, Brown University School of Public Health (the 2023 figures on each home's page and the Explore the data page):"}), " ", h("a",{href:"https://ltcfocus.org/",target:"_blank",rel:"noopener",text:"ltcfocus.org"}), h("sup",{text:"*"})),
    h("p",{class:"small"}, h("sup",{text:"*"}), " ", h("span",{text:"LTCFocus is sponsored by the National Institute on Aging (1P01AG027296) through a cooperative agreement with the Brown University School of Public Health."}))
  ));
}

function viewFacility(ccn){
  const f = byCCN[ccn]; if (!f){ app.append(h("p",{text:"Home not found."})); return; }
  const x = f.x || {};
  const st = STATS[ccn] || {};
  const changes = operatorChanges(ccn);
  const sffNow = ser(ccn,"sff")[LI], abuseNow = ser(ccn,"abuse")[LI];
  const li = f.status === "Open" ? LI : M.indexOf(f.last_month);
  const flags = [];
  if (f.status!=="Open") flags.push(h("span",{class:"chip plain",text:f.status}));
  if (sffNow) flags.push(h("span",{class:"chip bad",text: sffNow==="SFF" ? "Special Focus Facility (a persistent record of serious problems)" : "Special Focus Facility candidate"}));
  if (abuseNow) flags.push(h("span",{class:"chip bad",text:"CMS abuse icon: cited for abuse"}));
  const pbj = pbjInfo(ccn);
  if (pbj && pbj.contract_pct!=null && pbj.contract_pct>=10) flags.push(h("span",{class:"chip warn",title:"Share of nurse staff hours from contract/agency staff, "+PBJ_Q,text:"High contract staffing"}));
  if (pbj && pbj.weekend_drop_pct!=null && pbj.weekend_drop_pct>=20) flags.push(h("span",{class:"chip warn",title:"How much lower weekend nurse staffing was than weekday, "+PBJ_Q,text:"Weekend staffing drop"}));

  app.append(
    h("a",{class:"back",href:"#home",text:"← All homes"}),
    h("div",{class:"fac-head"},
      h("div",{style:"min-width:0;flex:1 1 420px"},
        h("h1",{text:f.name}),
        f.former_names ? h("div",{class:"meta",text:"Formerly: " + f.former_names}) : null,
        h("div",{class:"meta"}, [f.address, f.city ? f.city + ", RI " + (f.zip||"") : ""].filter(Boolean).join(", "),
          f.phone ? [" · ", h("a",{href:"tel:+1"+String(f.phone).replace(/\D/g,"").slice(-10),text:phone(f.phone)})] : null),
        h("div",{class:"meta"}, [num(f.beds)!=null ? Math.round(f.beds)+(x.not_in_cms?" licensed beds":" certified beds") : null, num(f.residents)!=null ? "about " + Math.round(f.residents) + " residents a day" : null, f.ownership_type].filter(Boolean).join(" · ")),
        h("div",{class:"flags",id:"fac-flags",hidden:!flags.length}, flags),
        sffNow ? h("p",{class:"small",style:"margin:6px 0 0;max-width:70ch"}, (sffNow==="SFF"?SFFTXT.SFF:SFFTXT.cand) + " ", h("a",{href:"#about",text:"What this means"})) : null,
        (pbj && pbj.contract_pct!=null && pbj.contract_pct>=10) ? h("p",{class:"small",style:"margin:6px 0 0;max-width:70ch",text:CONTRACT_TXT}) : null,
        (pbj && pbj.weekend_drop_pct!=null && pbj.weekend_drop_pct>=20) ? h("p",{class:"small",style:"margin:6px 0 0;max-width:70ch",text:WEEKEND_TXT}) : null,
        h("div",{id:"fac-newowner"}),
        f.status==="Open" ? h("div",{class:"meta",style:"display:flex;gap:16px;flex-wrap:wrap"},
          h("a",{href:(L.cc||"").replace("{ccn}",ccn),target:"_blank",rel:"noopener",text:"Medicare Care Compare page"}),
          h("a",{href:(L.pp||"").replace("{ccn}",ccn),target:"_blank",rel:"noopener",text:"ProPublica Nursing Home Inspect"}),
          h("a",{href:(L.pbj320||"").replace("{ccn}",ccn),target:"_blank",rel:"noopener",text:"PBJ320 staffing detail"})) : null
      ),
      h("div",{class:"card",style:"flex:0 1 360px;min-width:0"},
        h("dl",{class:"kv"},
          x.owner_group ? [h("dt",{text:"Owner group"}), h("dd",{text:x.owner_group})] : null,
          f.cms_chain ? [h("dt",{text:"CMS chain"}), h("dd",{text:f.cms_chain + (f.chain_facilities ? ` (${f.chain_facilities} homes)` : "")})] : null,
          f.legal_business_name ? [h("dt",{text:"Operator (legal name)"}), h("dd",{text:f.legal_business_name})] : null,
          [h("dt",{id:"sale-dt",hidden:true,text:"Sale"}), h("dd",{id:"sale-dd",hidden:true})],
          x.property_owner ? [h("dt",{text:"Property owner"}), h("dd",null, propertyOwner(x))] : null,
          x.not_in_cms ? null : [h("dt",{text:"CMS number"}), h("dd",{class:"num",text:ccn})],
          x.ridoh_license_no ? [h("dt",{text:"RIDOH license"}), h("dd",{text:x.ridoh_license_no})] : null
        ))
    )
  );

  app.append(printButtons("Print a summary", lv => homeSheet(ccn, lv), SITE_URL + "#f-" + ccn, "Scan for the full record:"));
  if (x.not_in_cms){
    app.append(h("div",{class:"ttk"}, h("h2",{text:"Not Medicare-certified"}),
      h("p",null,"This home is licensed by the Rhode Island Department of Health (RIDOH) but is not certified by Medicare or Medicaid, so it isn't in CMS's Care Compare data. The star ratings, staffing hours, quality measures, and fines shown for other homes on this site all come from CMS and don't exist for this one."),
      h("p",{style:"margin:0"},"RIDOH still inspects this home. Its inspection reports are summarized below. The address, beds, and ownership above come from RIDOH's licensing records.")));
    app.append(ridohReports(x.ridoh_license_no || f.ridoh_license_no));
    return;
  }

  {
    const ttk = thingsToKnow(f, ccn, at(ccn,"overall",li), st, sffNow, abuseNow, pbj, null);
    const ttkList = h("ul",null, ttk.map(t=>h("li",{text:t})));
    app.append(h("div",{class:"ttk"}, h("h2",{text:"Things to know"}), ttkList));
    const rb = repeatBox(ccn); if (rb) app.append(rb);
    salesReady.then(() => {
      const dd = document.getElementById("sale-dd"), dt = document.getElementById("sale-dt");
      if (!dd || !dd.isConnected || curHash() !== "#f-" + ccn) return;
      const rc = recentOwnerChange(ccn);
      if (rc){
        const fl = document.getElementById("fac-flags"), nt = document.getElementById("fac-newowner");
        if (fl){ fl.append(h("span",{class:"chip warn",text:NEWOWNER_TAG})); fl.hidden = false; }
        if (nt) nt.append(newOwnerText(rc));
        ttkList.prepend(h("li",{text:newOwnerBullet(rc)}));
      }
      const lines = saleLines(ccn);
      if (!lines.length) return;
      dd.append(...lines, h("a",{href:SALES_URL + "#home=" + encodeURIComponent(ccn),target:"_blank",rel:"noopener",text:"Sale record and before-and-after details"}));
      dd.hidden = false; dt.hidden = false;
      const pend = (SALES.homes[ccn] || []).find(e => e.pending);
      if (pend) ttkList.prepend(h("li",{text:"The state is reviewing an application to sell this home to " + (pend.buyer || "a new owner") + "."}));
    });
  }

  // rating tiles
  const rt = (k, label) => {
    const now = at(ccn,k,li), y1 = at(ccn,k,I12), y3 = at(ccn,k,I36);
    return h("div",{class:"card tile"}, h("div",{class:"label",text:label}), h("div",{class:"val",style:"margin-top:6px"}, ratingEl(now,true,notRatedReason(f,li))),
      h("div",{class:"sub"}, y1!=null ? ["1 yr ago: ", String(y1), " "] : null, delta(now,y1,"up")),
      h("div",{class:"sub"}, y3!=null ? "3 yrs ago: " + y3 : ""));
  };
  app.append(h("section",null,
    h("div",{class:"sec-head"},h("h2",{text:"Star ratings"}), h("span",{class:"small",text: f.status==="Open" ? D.meta.latest_label + " release" : "As of " + mlabel(f.last_month)})),
    at(ccn,"overall",li)==null ? h("p",{class:"small",style:"margin:0 0 8px;max-width:70ch",text:notRatedReason(f,li)}) : null,
    h("div",{class:"grid g4"}, rt("overall","Overall"), rt("health","Health inspections"), rt("staffing","Staffing"), rt("qm","Quality measures"))));

  // key numbers
  const kn = (key, label, dp, unit, better) => {
    const [v, i] = lastVal(ser(ccn,key)); let ri = riAvg(key)[i];
    if (ri==null && i>=0){
      const vals = FAC.filter(g=>g.status==="Open").map(g=>at(g.ccn,key,i)).filter(x=>x!=null);
      if (vals.length) ri = vals.reduce((a,b)=>a+b,0)/vals.length;
    }
    let sub = null;
    if (v!=null && ri!=null){ const d = v - ri; const good = better==="up" ? d>0 : d<0;
      sub = h("span",null, `RI average ${fmt(ri,dp)}${unit} · `, h("span",{class:"delta " + (Math.abs(d)<(dp?0.01:0.5)?"same": good?"up":"down"), text: Math.abs(d)<(dp?0.01:0.5) ? "about average" : (good ? "better than average" : "worse than average")})); }
    return tile(label, v==null ? "–" : fmt(v,dp)+unit, h("span",null, sub, i>=0 && i!==li ? h("div",{text:"as of " + mlabel(M[i])}) : null));
  };
  const cmiLV = lastVal(ser(ccn,"cmi"));
  const cmiTile = cmiLV[0]==null ? null : (() => {
    const ri = riAvg("cmi")[cmiLV[1]];
    return tile("Nursing case-mix index", fmt(cmiLV[0],2),
      h("span",null, ri!=null ? `RI average ${fmt(ri,2)}` : null, cmiLV[1]>=0 && cmiLV[1]!==li ? h("div",{text:"as of " + mlabel(M[cmiLV[1]])}) : null));
  })();
  // 12-month average of case-mix adjusted hours: one odd quarter (a census drop, a payroll reporting problem) can swing
  // the latest figure a long way, so this tile sits next to it.
  const a12 = adj12(ccn), adjNow = lastVal(ser(ccn,"adj_hprd"));
  const adj12Tile = !a12 ? null : (() => {
    const ri = adj12RI();
    let cmp = null;
    if (a12.n === 4 && ri != null){ const d = a12.v - ri, same = Math.abs(d) < 0.01;
      cmp = h("span",null, `RI average ${fmt(ri,2)} · `, h("span",{class:"delta " + (same ? "same" : d > 0 ? "up" : "down"), text: same ? "about average" : d > 0 ? "better than average" : "worse than average"})); }
    return tile("Case-mix adjusted nurse hours, 12-month average", fmt(a12.v,2),
      h("span",null, cmp, h("div",{text: staffQRange(a12.from, a12.to)}),
        a12.n < 4 ? h("div",{text: `Only ${a12.n} of the 4 quarters have figures`}) : null));
  })();
  const adjGap = (a12 && a12.n === 4 && adjNow[0] != null && adjNow[1] === li && Math.abs(adjNow[0] - a12.v) >= 0.5) ? adjNow[0] - a12.v : null;
  const newestQ = li >= 0 ? staffQRange(staffQ(M[li]), staffQ(M[li])) : "";
  // A 1-star staffing rating next to normal-looking hours usually means missing payroll records, not short staffing.
  // CMS gives 1 staffing star automatically for missing records, 4 or more days with no RN, or a failed audit
  // (Five-Star Technical Users' Guide). It doesn't publish which rule applied, so the note says so.
  const staffNote = (() => {
    if (f.status !== "Open" || at(ccn,"staffing",li) !== 1 || !PBJ_KEY) return null;
    const prevKey = Object.keys(D).filter(k => /^pbj_q[1-4]_\d{4}$/.test(k) && k !== PBJ_KEY).sort((a,b) => a.slice(-4)+a[5] < b.slice(-4)+b[5] ? -1 : 1).pop();
    const prevQ = prevKey ? "Q" + prevKey[5] + " " + prevKey.slice(-4) : "";
    const prev = prevKey ? (D[prevKey]||{})[ccn] : null;
    const facts = [];
    if (!pbj) facts.push(`CMS's daily payroll file for ${PBJ_Q} has no records for this home.`);
    else if (pbj.gap_days >= 4) facts.push(`${pbj.gap_days} days in ${PBJ_Q} have missing or incomplete payroll records.`);
    if (prev && prev.gap_days >= 4) facts.push(`${prev.gap_days} days in ${prevQ} have missing or incomplete payroll records.`);
    if (!facts.length) return null;
    return h("div",{class:"card",style:"margin:0 0 12px;max-width:70ch"},
      h("p",{style:"margin:0 0 6px"}, h("strong",{text:"Why 1 staffing star?"})),
      h("p",{class:"small",style:"margin:0 0 6px",text:"CMS automatically gives 1 staffing star to a home that does not send in its payroll staffing records, reports 4 or more days with no registered nurse, or fails a CMS staffing audit. CMS does not say which rule applied."}),
      facts.map(t => h("p",{class:"small",style:"margin:0 0 6px",text:t})),
      h("p",{class:"small",style:"margin:0",text:"So the 1 star may come from missing records rather than from how many staff were actually working. The hours below may not be reliable either."}));
  })();
  app.append(h("section",null, h("h2",{text:"Staffing"}), h("p",{class:"small",style:"margin:0 0 10px"}, h("span",{text:"Hours of nursing care per resident per day (RNs, LPNs, and aides), from payroll records."}), " ", newestQ && f.status === "Open" ? h("span",{text:`The newest figures cover ${newestQ}.`}) : null, " ", h("a",{href:"#staffing",text:"Why staffing and ratings don't always match"})), staffNote,
    h("div",{class:"grid g4"}, kn("hprd","Total nurse hours per resident per day",2,"","up"), kn("rn_hprd","RN hours per resident per day",2,"","up"),
      kn("wkend_hprd","Weekend nurse hours per resident per day",2,"","up"), kn("turnover","Nursing staff turnover",1,"%","down"), kn("adj_hprd","Case-mix adjusted nurse hours per resident per day",2,"","up"), adj12Tile, cmiTile),
    cmiTile ? h("p",{class:"note",style:"max-width:70ch"},"The case-mix index reflects the average clinical complexity, severity of illness, and resource intensity of residents. A higher number means residents need more nursing care on average, reflecting higher clinical complexity and resource intensity.") : null,
    h("p",{class:"note",style:"max-width:70ch"},"Case-mix adjusted hours take the home's own reported staffing and adjust it for how medically complex its residents are, so homes with different resident populations can be compared on a level footing. This is the figure CMS itself uses to calculate the staffing star rating above, and it can differ from the raw “total nurse hours” figure when a home's residents are more or less complex than the national average."),
    adj12Tile ? h("p",{class:"note",style:"max-width:70ch"},"The 12-month average is the average of the last four quarters of case-mix adjusted hours. CMS updates staffing once a quarter, about three months after the quarter ends. One unusual quarter can move the newest figure a lot, so the 12-month average is a steadier picture of a home's usual staffing.") : null,
    adjGap != null ? h("p",{class:"note",style:"max-width:70ch"}, `At this home, the newest quarter is ${fmt(Math.abs(adjGap),2)} hours ${adjGap > 0 ? "higher" : "lower"} than the 12-month average. A big change in one quarter can be real, or it can come from a change in how the home reported its payroll.`) : null));

  // trend chart with selector
  const trendKeys = [["overall","Overall rating"],["health","Inspection rating"],["staffing","Staffing rating"],["qm","Quality rating"],["hprd","Nurse hours"],["rn_hprd","RN hours"],["aide_hprd","Aide hours"],["wkend_hprd","Weekend nurse hours"],["turnover","Turnover"],["rn_turnover","RN turnover"],["residents","Residents per day"],["cmi","Case-mix index"]];
  let tk = "overall";
  const holder = h("div");
  const ctl = h("select",{id:"trend-metric","aria-label":"Measure to chart"}, trendKeys.filter(([k])=>ser(ccn,k).some(v=>v!=null)).map(([k,l])=>h("option",{value:k,text:l})));
  const drawTrend = () => {
    holder.textContent = "";
    const m = MET[tk]; const isStar = ["overall","health","staffing","qm"].includes(tk);
    const series = [{name:f.name, color:"var(--s1)", values:ser(ccn,tk)}];
    const ra = riAvg(tk); if (ra.some(v=>v!=null)) series.push({name:"RI average", color:"var(--s2)", values:ra, endDot:false});
    const ua = usAvg(tk); if (!isStar && ua.some(v=>v!=null)) series.push({name:"US average", color:"var(--ref)", values:ua, endDot:false});
    holder.append(h("div",{class:"small",text:m.label}),
      lineChart({series, markers: ownerMarkers(ccn) || changes, markerName: ownerMarkers(ccn) ? "Change of owner" : "New operator name", dp: isStar||tk==="residents" ? (isStar?0:1) : (tk.includes("turnover")?1:2), unit: tk.includes("turnover")?"%":"", yMin: isStar?1:undefined, yMax: isStar?5:undefined, height:240, aria:m.label+" over time"}));
  };
  ctl.addEventListener("change", ()=>{ tk = ctl.value; drawTrend(); });
  app.append(h("section",null, h("div",{class:"sec-head"}, h("h2",{text:"Over time"}), ctl), h("div",{class:"card"}, holder)));
  drawTrend();
  if (!SALES) salesReady.then(() => { if (holder.isConnected && ownerMarkers(ccn)) drawTrend(); });

  // PBJ staffing detail (newest quarter, one quarter, not a running series like the metrics above)
  if (!pbj && PBJ_KEY && f.status==="Open" && !(f.x||{}).not_in_cms){
    app.append(h("section",null,
      h("div",{class:"sec-head"}, h("h2",{text:"Staffing detail"})),
      h("p",{class:"note",style:"max-width:70ch",text:`CMS's daily payroll staffing file for ${PBJ_Q} has no records for this home. Every Medicare- or Medicaid-certified nursing home is required to send CMS these records each quarter.`})));
  }
  if (pbj){
    app.append(h("section",null,
      h("div",{class:"sec-head"}, h("h2",{text:"Staffing detail"})),
      h("p",{class:"small",style:"margin:0 0 12px",text:`From CMS's daily payroll-based staffing records (PBJ), ${PBJ_Q}, ${PBJ_MONTHS}. A single quarter, not a running average like the figures above.`}),
      h("div",{class:"grid g2"},
        h("div",{class:"card"},
          h("div",{class:"chart-title",text:"Contract (agency) staff"}),
          h("p",{style:"margin:6px 0 0;font-size:28px;font-weight:700",text:(pbj.contract_pct==null?"–":fmt(pbj.contract_pct,1)+"%")}),
          h("p",{class:"small",style:"margin:4px 0 0",text:"of all nurse staff hours this quarter came from contract or agency staff rather than the home's own employees."})),
        h("div",{class:"card"},
          h("div",{class:"chart-title",text:"Weekday vs. weekend staffing"}),
          h("p",{style:"margin:6px 0 0;font-size:15px"}, fmt(pbj.weekday_hprd), " hrs/resident/day on weekdays, vs ", fmt(pbj.weekend_hprd), " on weekends",
            pbj.weekend_drop_pct!=null ? h("strong",{text:" ("+fmt(pbj.weekend_drop_pct,0)+"% lower)"}) : null, "."),
          pbj.worst_day_date ? h("p",{class:"small",style:"margin:6px 0 0",text: pbj.worst_day_hprd < GAP_HPRD
            ? "Lowest-staffed single day: n/a. At least one day's payroll records look incomplete."
            : "Lowest-staffed single day: "+dlabel(pbj.worst_day_date)+", at "+fmt(pbj.worst_day_hprd)+" hrs/resident/day."}) : null,
          pbj.gap_days ? h("p",{class:"small",style:"margin:6px 0 0",text: pbj.gap_days===1
            ? "1 day was left out of these figures because its payroll records look incomplete (fewer than 1.5 nurse hours per resident)."
            : pbj.gap_days+" days were left out of these figures because their payroll records look incomplete (fewer than 1.5 nurse hours per resident)."}) : null,
          h("p",{class:"small",style:"margin:6px 0 0",text:"The weekend figure under Staffing above is CMS's own calculation. These are ABC-RI's counts from the daily payroll records, so the two can differ a little."}))
      ),
      h("p",{class:"note",style:"max-width:70ch"},"Nurse staff hours include RNs, LPNs, nurse aides, and nursing leadership, counted from payroll records each home submits to CMS. These are not CMS's star-rating averages." + ((D[PBJ_KEY]||{})._RI ? " Statewide, Rhode Island homes averaged "+fmt(D[PBJ_KEY]._RI.contract_pct,1)+"% contract staff and a "+fmt(D[PBJ_KEY]._RI.weekend_drop_pct,1)+"% weekend staffing drop this quarter, for comparison." : ""))
    ));
  }

  // inspections
  const cits = (D.citations[ccn]||[]).slice().sort((a,b)=>a[0]<b[0]?1:-1);
  const hc = cits.filter(r=>r[5]==="H" && dropReason(ccn, r) !== "removed");
  const years = [...new Set(hc.map(r=>r[0].slice(0,4)))].sort();
  const yrsShown = []; if (years.length) for (let y = Math.max(2017, +years[0]); y <= +LATEST.slice(0,4); y++) yrsShown.push(String(y));
  const barEraNote = h("div",{class:"note",hidden:true});   // owner changes in the years charted, in words (filled once sales.json loads)
  const fillBarEraNote = () => {
    const ch = ownerEras(ccn).filter(er => yrsShown.length && er.start.slice(0,4) >= yrsShown[0]).reverse();
    barEraNote.textContent = "";
    barEraNote.hidden = !ch.length;
    if (!ch.length) return;
    barEraNote.append(h("span",{text:"Changes of owner:"}), " ",
      ...ch.flatMap((er,i) => [i ? " \u00b7 " : "", h("span",{text:`${er.buyer} took over ${er.mgmt ? "management" : "ownership"} in ${mlabel(er.start.slice(0,7))}`})]));
  };
  const insSec = h("section",null,
    h("div",{class:"sec-head"}, h("h2",{text:"Inspections"})),
    h("p",{class:"small",style:"margin:0 0 12px",text:`${st.cit3||0} health citations in the last three years, ${st.harm3||0} involving actual harm or immediate jeopardy, ${st.compl3||0} from complaint investigations.`}),
    h("div",{class:"grid g2"},
      h("div",{class:"card"}, h("div",{class:"chart-title",text:"Health citations by year"}),
        barChart({cats:yrsShown.map(y=> y===LATEST.slice(0,4)? y+"*":y), height:180,
          series:[{name:"No actual harm",color:"var(--bar1)",values:yrsShown.map(y=>hc.filter(r=>r[0].startsWith(y) && !"GHIJKL".includes(r[2])).length)},
                  {name:"Actual harm or immediate jeopardy",color:"var(--bar2)",values:yrsShown.map(y=>hc.filter(r=>r[0].startsWith(y) && "GHIJKL".includes(r[2])).length)}],
          extra:i=>`${hc.filter(r=>r[0].startsWith(yrsShown[i]) && r[3]).length} from complaints`, aria:"Citations by year"}),
        h("div",{class:"note",text:"* Partial year. Years before 2019 may be incomplete."}), barEraNote),
      h("div",{class:"card"}, h("div",{class:"chart-title",text:"Severity key"}),
        h("div",{class:"sev-key",style:"flex-direction:column;align-items:flex-start"}, ["s1","s2","s3","s4"].map((c,i)=>h("span",null,h("span",{class:"sev "+c,text:["A-C","D-F","G-I","J-L"][i]}), SEVTXT[c]))),
        h("p",{class:"small",text:"Each letter also says how widespread the problem was: isolated (one or a few residents), a pattern, or widespread. The full inspection reports, linked with each inspection below, describe what happened to residents. Care Compare keeps reports for about the last three years."}))
    )
  );
  // group into inspections
  const surveys = {}; cits.forEach(r => { const k = r[0]; (surveys[k] = surveys[k] || []).push(r); });
  (D.surveys[ccn]||[]).forEach(x => { if (!surveys[x[0]] && ["S","C","I"].includes(x[1])) surveys[x[0]] = []; });
  const dates = Object.keys(surveys).sort().reverse();
  const list = h("div",{class:"card"});
  let shown = 0, pages = 0, items = [], pos = 0, eras = []; const PAGE = 6;
  const more = h("button",{class:"morebtn",type:"button"});
  // Owner headers: each inspection sits under whoever was running the home that day (see ownerEras).
  // An owner whose time had no inspections still gets a header, so no change of owner is skipped.
  const planItems = () => {
    eras = ownerEras(ccn);
    items = [];
    if (!eras.length){ dates.forEach(d => items.push({d})); return; }
    const eraOf = d => eras.findIndex(er => d >= er.start);   // -1: before the earliest owner change on record
    let last = null;
    dates.forEach(d => {
      const k = eraOf(d);
      if (k !== last){
        const from = last === null ? 0 : last + 1, to = k === -1 ? eras.length : k;
        for (let j = from; j < to; j++) items.push({era:j, empty:true});
        items.push({era:k});
        last = k;
      }
      items.push({d});
    });
  };
  const eraHead = it => {
    if (it.era === -1) return h("div",{class:"era-h"}, h("h3",{text:"Before " + eras[eras.length-1].buyer}));
    const er = eras[it.era];
    return h("div",{class:"era-h"}, h("h3",{text:eraTitle(er)}),
      h("p",null, eraNotes(er).flatMap((t,i) => i ? [" ", h("span",{text:t})] : [h("span",{text:t})])),
      it.empty ? h("p",{text: it.era === 0 ? "No inspections since then." : "No inspections during this time."}) : null);
  };
  const addSurveys = () => {
    pages++;
    const page = [];
    let n = 0;
    while (pos < items.length && n < PAGE){
      const it = items[pos++];
      if (it.d){ page.push(it.d); n++; } else page.push(it);
    }
    page.forEach(d => {
      if (typeof d !== "string"){ list.append(eraHead(d)); return; }
      const rs = surveys[d].slice().sort((a,b)=> b[2].localeCompare(a[2]));
      const sv = (D.surveys[ccn]||[]).filter(x=>x[0]===d).map(x=>x[1]);
      const anyC = rs.some(r=>r[3]) || sv.includes("C"), allC = rs.length ? rs.filter(r=>r[5]==="H").every(r=>r[3]) : (sv.includes("C") && !sv.includes("S"));
      const fire = rs.length ? rs.every(r=>r[5]==="F") : (sv.length && sv.every(x=>x==="F"||x==="FC"));
      const kind = fire ? "Fire safety inspection" : (sv.includes("I") && !sv.includes("S") && !anyC) ? "Infection control inspection" : allC ? "Complaint investigation" : anyC ? "Standard inspection and complaint investigation" : "Standard inspection";
      const rl = fire ? [] : reportLinks(ccn, d, rs);
      const live = rs.filter(r=>dropReason(ccn, r) !== "removed"), nDrop = rs.length - live.length;
      const worst = live.reduce((a,r)=> r[2] > a ? r[2] : a, "A");
      list.append(h("div",{class:"survey"},
        h("div",{class:"survey-h"}, h(eras.length ? "h4" : "h3",{class:"num",text:dlabel(d)}), h("span",{class:"small",text:`${kind} · ${live.length ? live.length + " citation" + (live.length===1?"":"s") : "no citations"}` + (nDrop ? ` (${nDrop} more CMS no longer lists)` : "")}),
          "GHIJKL".includes(worst) ? h("span",{class:"chip bad",text: "JKL".includes(worst) ? "Immediate jeopardy" : "Actual harm"}) : null,
          rl.length ? h("span",{class:"small",style:"display:inline-flex;gap:12px"}, rl) : null),
        h("ul",null, rs.map(r => { const hs = harmSummary(ccn, r), drop = dropReason(ccn, r); return h("li",drop === "removed" ? {class:"dropped"} : null, h("span",{class:"sev "+sevClass(r[2]), title:SEVTXT[sevClass(r[2])], text:r[2]||"–"}),
          h("div",null, h("div",{text:(D.tags[r[1]]||[r[1]])[0]}), h("div",{class:"small"}, [SEVTXT[sevClass(r[2])] + ", " + scopeTxt(r[2]), r[1], r[5]==="F"?"fire safety":null, r[3]?"from a complaint":null, r[4]?"infection control":null].filter(Boolean).join(" · "), citationLink(ccn, r)), drop ? h("p",{class:"dropped-note",text:DROP_NOTE[drop]}) : null, hs ? h("p",{class:"harm-note",text:hs}) : null)); }))
      ));
    });
    shown += n;
    more.hidden = shown >= dates.length;
    more.textContent = `Show more inspections (${dates.length - shown} more)`;
    eraNote.hidden = !eras.length;
  };
  const eraNote = h("p",{class:"note",hidden:true,style:"max-width:70ch"},
    "Owner dates come from ABC-RI's sales records. Each owner's time starts on the date it took over management, when that is known, or else on the sale date. New owners often start managing a home months before the sale is approved, and management agreements are not public, so a change may have started earlier than shown.");
  const fillList = () => {
    list.textContent = ""; shown = 0; pos = 0;
    const p = Math.max(pages, 1); pages = 0;
    planItems(); fillBarEraNote();
    if (!dates.length){ list.append(h("p",{class:"small",text:"No citations on record."})); more.hidden = true; return; }
    for (let i = 0; i < p && pos < items.length; i++) addSurveys();
  };
  more.addEventListener("click", addSurveys);
  fillList();
  if (!SALES) salesReady.then(() => { if (list.isConnected && SALES && ownerEras(ccn).length) fillList(); });
  insSec.append(h("div",{style:"margin-top:16px"}, list, more, eraNote));
  app.append(insSec);

  // fines
  const pens = (D.penalties[ccn]||[]).slice().sort((a,b)=>a[0]<b[0]?1:-1);
  const fineTotal = pens.filter(p=>p[1]==="Fine" && p[5]!==0).reduce((a,p)=>a+(p[2]||0),0);
  const nRemoved = pens.filter(p=>p[5]===0).length;
  app.append(h("section",null, h("h2",{text:"Fines and payment denials"}),
    h("p",{class:"small",style:"margin:0 0 10px",text: pens.length ? `${pens.filter(p=>p[1]==="Fine" && p[5]!==0).length} fines totaling ${money(fineTotal)} on record since 2016; ${money(st.fines3||0)} in the last three years.` + (nRemoved ? ` Rows marked "revised" were later replaced by CMS with a new date or amount and are not counted.` : "") : "No fines or payment denials on record."}),
    pens.length ? h("div",{class:"tbl-wrap"}, h("table",null, h("thead",null,h("tr",null,h("th",{text:"Date"}),h("th",{text:"Type"}),h("th",{class:"r",text:"Amount"}))),
      h("tbody",null, pens.map(p => h("tr",null, h("td",{class:"num",text:dlabel(p[0])}), h("td",null, p[1]==="Payment Denial" ? `Medicare/Medicaid payment denial${p[3]? " ("+p[3]+" days)":""}` : "Fine", p[5]===0 ? h("span",{class:"small",text:" · revised or withdrawn by CMS, not counted"}) : null), h("td",{class:"r num",style:p[5]===0?"text-decoration:line-through;color:var(--muted)":null,text:p[1]==="Fine"?money(p[2]):"–"})))))) : null));

  // ownership
  const own = D.owners[ccn] || [];
  const cur = own.filter(o=>o[7]), past = own.filter(o=>!o[7]);
  const roleGroup = r => /OWNERSHIP|PARTNERSHIP/i.test(r) ? "Owners (5% or more)" : /MANAGERIAL|MANAGING CONTROL|GOVERNING/i.test(r) ? "Operational or managerial control" : /SECURITY|MORTGAGE/i.test(r) ? "Lenders (mortgage or security interest)" : /ADP|TRUSTEE OF ANY/i.test(r) ? "Administrative/clinical service providers" : "Officers, directors, and managers";
  const ownBlock = (rows) => { const gs = {}; rows.forEach(o => { const g = roleGroup(o[0]); (gs[g] = gs[g] || []).push(o); });
    return ["Owners (5% or more)","Operational or managerial control","Officers, directors, and managers","Lenders (mortgage or security interest)","Administrative/clinical service providers"].filter(g=>gs[g]).map(g =>
      (() => {
        const people = [...new Map(gs[g].map(o=>[o[1],o])).values()];
        const li = o => h("li",null, o[1], h("span",{class:"small",text:[" ", o[2]==="Individual"?"":"(organization)", o[3] && !/NOT APPLICABLE|NO PERCENTAGE/.test(o[3]) ? o[3] : "", o[4] ? "since " + dlabel(o[4]) : "", !o[7] ? "last listed " + mlabel(o[6]) : ""].filter(Boolean).join(" ")}));
        const ul = h("ul",{style:"margin:4px 0 0;padding-left:18px"}, people.slice(0,8).map(li));
        const rest = people.slice(8);
        const btn = rest.length ? h("button",{class:"morebtn",type:"button",style:"margin-top:6px;padding:3px 10px;font-size:13px",text:`Show ${rest.length} more`,
          onclick:()=>{ rest.forEach(o=>ul.append(li(o))); btn.remove(); }}) : null;
        return h("div",{style:"margin-top:10px"}, h("div",{class:"eyebrow",text:g + " (" + people.length + ")"}), ul, btn);
      })());
  };
  const pastWrap = h("div",{hidden:true}, ownBlock(past));
  const tgl = h("button",{class:"morebtn",type:"button",text:`Show ${new Set(past.map(o=>o[1])).size} people and companies no longer listed`, onclick:()=>{ pastWrap.hidden = !pastWrap.hidden; tgl.textContent = pastWrap.hidden ? `Show ${new Set(past.map(o=>o[1])).size} people and companies no longer listed` : "Hide former owners and managers"; }});
  // name history
  const nm = (D.names[ccn]||[]).slice().sort((a,b)=> a[0]===b[0] ? (a[2]<b[2]?-1:1) : (a[0]<b[0]?-1:1));
  app.append(h("section",null, h("h2",{text:"Owners and operators"}),
    h("p",{class:"small",style:"margin:0 0 10px",text:"As reported to CMS. Ownership records since 2019; dates are when CMS says each party's role began."}),
    h("div",{class:"grid g2"},
      h("div",{class:"card"}, h("h3",{text:"Listed now"}), cur.length ? ownBlock(cur) : h("p",{class:"small",text:"No ownership records in the latest release."}), past.length ? [tgl, pastWrap] : null),
      h("div",{class:"card"}, h("h3",{text:"Name and operator history"}),
        h("div",{class:"timeline",style:"margin-top:10px"}, nm.map(r => h("div",{class:"tl-row"}, h("div",{class:"small num",text: mlabel(r[2]) + " – " + (r[3]===LATEST ? "now" : mlabel(r[3]))}),
          h("div",null, r[1], h("div",{class:"small",text: r[0]==="F" ? "Facility name" : "Legal business (operator) name"}))))),
        h("p",{class:"note",text:"A new operator name usually signals a change of ownership. Monthly records start in January 2019."})))));

  // quality measures
  const qms = D.qms[ccn] || {};
  const codes = Object.keys(D.qm_labels).filter(c=>qms[c] && qms[c].length);
  if (codes.length){
    const qa = (arr) => { const out = M.map(()=>null); return out; };
    const qchart = code => {
      // quarters -> plot at quarter end month
      // CMS reports these by quarter. They are plotted on a quarter-by-quarter axis (each quarter at its last month),
      // not on the CMS release months: there was no release in most Decembers, and putting quarters on that axis
      // dropped every fourth-quarter figure and broke the lines once a year (fixed November 2026).
      const axis = QM_AXIS, mk = (pairs) => { const v = axis.map(()=>null); pairs.forEach(([q,s])=>{ const i = axis.indexOf(qToM(q)); if (i>=0) v[i]=s; }); return v; };
      const selfReported = !QM_CLAIMS_BASED.has(code);
      return h("div",{class:"card"}, h("div",{class:"chart-title",style:"font-size:13px"}, D.qm_labels[code],
          selfReported ? h("span",{class:"tag-self",title:"From the facility's own resident assessments (MDS), completed by the home's own staff, and not independently verified the way Medicare claims data is."},"Self-reported") : null),
        lineChart({series:[{name:f.name,color:"var(--s1)",values:mk(qms[code])},{name:"RI average",color:"var(--s2)",values:mk(D.qm_ri[code]||[]),endDot:false}], axis, label:qLabel, timeName:"Quarter", dp: code.startsWith("55")?2:1, height:160, aria:D.qm_labels[code]}));
    };
    app.append(h("section",null, h("h2",{text:"Resident outcomes"}),
      h("p",{class:"small",style:"margin:0 0 4px"},"Quarterly quality measures from resident assessments and Medicare claims. Lower is better for all of these. A break in a line means CMS didn't report a value for that quarter, usually because too few residents at the home qualified for that measure. At a smaller home, a few residents can move a percentage a lot from one quarter to the next, so look at the pattern over time more than any one quarter."),
      h("p",{class:"small",style:"margin:0 0 10px"}, h("span",{class:"tag-self",style:"margin-left:0"},"Self-reported"), " measures come from the facility's own resident assessments (MDS), filled out by the home's own staff, rather than from Medicare claims. Treat them as somewhat less independently verified than the rest."),
      h("div",{class:"grid g3"}, codes.map(qchart))));
  }

  // ABC-RI extras. The 2021 LTCFocus figures that used to be here (dementia, Medicaid, schizophrenia or bipolar)
  // were replaced in November 2026 by the 2023 LTCFocus table below.
  const ex = [
    ["Special care unit beds (RIDOH, 2025)", x.scu_beds_ridoh_2025 || x.ridoh_alz_scu_beds, ""],
    ["Dementia care unit (RIHCA, 2025)", x.dementia_unit_rihca_2025 ? (x.dementia_unit_rihca_2025.toLowerCase().startsWith("y") ? "Yes" : x.dementia_unit_rihca_2025) : null, ""],
    ["Direct care spending per resident day (2022, EOHHS)", x.direct_care_per_diem_2022_eohhs ? "$"+(+x.direct_care_per_diem_2022_eohhs).toFixed(2) : null, ""],
    ["Union", x.union, ""],
    ["Notes", /^\s*closed\.?\s*$/i.test(x.notes || "") ? "" : x.notes, ""],   // a bare "Closed" note is already in the status
  ].filter(r => r[1] != null && r[1] !== "" && r[1] !== "0");
  // Brown University LTCFocus, 2023: this home next to the Rhode Island and U.S. averages.
  // Every explanation is visible text (no hover-only notes), so phone users can read it.
  const lf = D.ltcfocus, lh = lf && lf.homes ? lf.homes[ccn] : null;
  const lfFmt = (v, kind, avg) => {
    if (v == null || v === "") return "No figure";
    if (v === "too few") return "Too few to show";
    if (kind === "yn") return avg ? Math.round(+v) + "% of homes" : v;
    return (+v).toFixed(1) + (kind === "pct" ? "%" : "");
  };
  const LF_ORDER = ["mds","casper","pbj","qm"];
  const ltcCard = lh ? h("div",{class:"card",style:ex.length ? "margin-top:12px" : null},
    h("h3",{text:"From Brown University's LTCFocus, 2023"}),
    h("p",{class:"small",style:"margin:0 0 8px"}, h("a",{href:"#ltcfocus",text:"What these figures mean and where they come from"})),
    h("div",{class:"tbl-wrap"}, h("table",{class:"ltcf-tbl"},
      h("thead",null, h("tr",null, h("th",{text:"Measure"}), h("th",{class:"r",text:"This home"}), h("th",{class:"r",text:"Rhode Island average"}), h("th",{class:"r",text:"U.S. average"}))),
      h("tbody",null, LF_ORDER.map(g => [
        h("tr",{class:"ltcf-grp"}, h("th",{colspan:"4",scope:"colgroup",text:lf.groups[g]})),
        lf.measures.filter(m => m.group === g).map(m => h("tr",null,
          h("td",null, h("div",{text:m.label}), m.short ? h("div",{class:"small",style:"color:var(--muted);margin-top:2px",text:m.short}) : null),
          h("td",{class:"r num"}, h("span",{class:"ltcf-lab",text:"This home"}), lfFmt(lh[m.key], m.kind, false)),
          h("td",{class:"r num"}, h("span",{class:"ltcf-lab",text:"Rhode Island"}), lfFmt(m.ri, m.kind, true)),
          h("td",{class:"r num"}, h("span",{class:"ltcf-lab",text:"U.S."}), lfFmt(m.us, m.kind, true))))])))),
    h("p",{class:"small",style:"margin:10px 0 0",text:"Too few to show: 1 to 10 residents had this, so LTCFocus does not publish the number. No figure: LTCFocus has no number for it."}),
    h("p",{class:"small",style:"margin:6px 0 0"}, h("a",{href:"https://ltcfocus.org/", target:"_blank", rel:"noopener", text:"Source: LTCFocus, Brown University School of Public Health"})),
    h("p",{class:"small",style:"margin:6px 0 0",text:"LTCFocus is sponsored by the National Institute on Aging (1P01AG027296) through a cooperative agreement with the Brown University School of Public Health."})) : null;
  if (ex.length || ltcCard) app.append(h("section",null, h("h2",{text:"More about this home"}), h("p",{class:"small",style:"margin:0 0 10px",text:"Collected by ABC-RI from the sources named."}),
    ex.length ? h("div",{class:"card"}, h("dl",{class:"kv"}, ex.map(r => [h("dt",{text:r[0]}), h("dd",{class:"num",text: (isNaN(+r[1]) ? r[1] : (+r[1]).toLocaleString("en-US",{maximumFractionDigits:1})) + (r[2] && !isNaN(+r[1]) ? r[2] : "")})]))) : null,
    ltcCard));
}

// "About the LTCFocus figures" page (#ltcfocus), linked from each home's "More about this home" box.
// The longer explanations live here so the box can stay short. Text checked against Brown's LTCFocus
// data dictionary and FAQ (November 2026).
function viewLtcfocus(){
  const lf = D.ltcfocus;
  const P = (t)=>h("p",{text:t});
  if (!lf) { app.append(h("section",{class:"care",style:"max-width:1000px"}, h("h1",{text:"About the LTCFocus figures"}), P("These figures are not available right now."))); return; }
  app.append(h("section",{class:"care",style:"max-width:1000px"},
    h("h1",{text:"About the LTCFocus figures"}),
    h("p",{class:"lede",text:"The “From Brown University's LTCFocus, 2023” box on each nursing home's page comes from LTCFocus, a data project at the Brown University School of Public Health. LTCFocus does not inspect homes. It compiles four kinds of federal records, and each was measured at a different time."}),
    h("h2",{text:"Where the figures come from, and when"}),
    h("div",{class:"card"},
      h("h3",{text:"Resident assessments (MDS)"}), P("Nursing homes assess every resident when they arrive and at least every three months. LTCFocus describes the residents in each home on the first Thursday in April 2023 (April 6)."),
      h("h3",{text:"Inspection records (CASPER)"}), P("At each home's annual inspection by RIDOH for CMS, the home reports how many residents it has and who pays for their care. These are the home's own figures, from its most recent inspection, which can be a year or more before April 2023."),
      h("h3",{text:"Payroll records (PBJ)"}), P("Homes report to CMS every hour their staff are paid to work. LTCFocus uses 2023."),
      h("h3",{text:"CMS quality measures"}), P("From CMS's Care Compare, for January to March 2023. In earlier years, LTCFocus used April to June.")),
    h("h2",{text:"What each figure means"}),
    h("div",{class:"tbl-wrap"}, h("table",{class:"ltcf-tbl ltcf-about"},
      h("thead",null, h("tr",null, h("th",{text:"Measure"}), h("th",{text:"What it means"}))),
      h("tbody",null, ["mds","casper","pbj","qm"].map(g => [
        h("tr",{class:"ltcf-grp"}, h("th",{colspan:"2",scope:"colgroup",text:lf.groups[g]})),
        lf.measures.filter(m => m.group === g).map(m => h("tr",null,
          h("td",{text:m.label}), h("td",{text:m.explain || m.short || m.label + "."})))])))),
    h("h2",{text:"Averages and missing numbers"}),
    P("The Rhode Island and U.S. averages are LTCFocus's own state and national figures. The one exception is the Rhode Island acuity average (11.7), which leaves out 23 homes that LTCFocus lists as 0; LTCFocus's own state figure (8.33) counts those zeros. LTCFocus has no U.S. figure for acuity, nurse practitioners or physician assistants, or pressure ulcers."),
    P("Too few to show: between 1 and 10 residents had this, so LTCFocus does not publish the number, to protect residents' privacy. It does not mean zero."),
    P("No figure: LTCFocus has no number for this home or this average."),
    h("p",null, h("span",{text:"Nursing homes report most of these figures themselves, and the figures are not routinely compared with outside records."}), " ", h("a",{href:"#explore",onclick:() => { XPscroll = true; },text:"How far to trust these figures"})),
    h("p",null, h("a",{href:"https://ltcfocus.org/", target:"_blank", rel:"noopener", text:"Source: LTCFocus, Brown University School of Public Health"})),
    P("LTCFocus is sponsored by the National Institute on Aging (1P01AG027296) through a cooperative agreement with the Brown University School of Public Health."),
    h("p",null, h("a",{href:"#explore",text:"Explore the LTCFocus data for every home, 2011 to 2023"})),
    h("p",null, h("a",{href:"#home",text:"Look up a nursing home"}))));
}

// ---------- "Explore the LTCFocus data" page (#explore), for researchers, reporters, and policymakers.
// Data: ltcfocus-explorer.json, built from Brown University's
// LTCFocus downloads (November 2026). It loads only when someone opens this page.
// Owner groups come from Facility extras (D.facilities[].x.owner_group); sale dates from the sales site's sales.json.
let XP = null, XPstate = null, XPscroll = false;   // XPscroll: jump to the "how far to trust" section after the next render
const XP_COLORS = ["#2a78d6","#eb6834","#1baf7a","#eda100"];   // highlighted homes; checked with the dataviz palette validator on #F6F3EA
const XP_GROUPS = [
  ["The home", ["totbeds","nresid","avg_dailycensus","occpct","profit","hospbase","alzunit","anyunit"]],
  ["Who pays", ["paymcaid","paymcare","pcthmo","pctpvtdays"]],
  ["Who lives there", ["avgage","pctunder65","pctfem","pctwhite_mds3","pctblack_mds3","pcthisp_mds3"]],
  ["Care needs", ["acuindex2","avgadl_mds3","pctlocare_mds3","pctlocare_imp","pctbedft_mds3","pctwalking","pctincont_bladr_mds3","pctincont_bowel_mds3","pctcath_mds3","pctvent_mds3"]],
  ["Health conditions", ["pctalz_dem","pctlowcfs","pctmidcfs","pcthighcfs","pctschiz_bipol","pctchf","pcthyper","pctobese","pctuti"]],
  ["Admissions", ["adm_bed","agg_hosp","agg_comm"]],
  ["Staffing, inspection records", ["dchrppd","rnhrppd","lpnhrppd","cnahrppd","rn2nrs","anymdex"]],
  ["Staffing, payroll records", ["dchprd_pbj","rnhprd_pbj","lpnhprd_pbj","cnahprd_pbj","rn2nrs_pbj","anymdex_pbj"]],
  ["Quality and outcomes", ["restrain","pctfall30_mds3","nhcpu_mds3","nhcadl_mds3","nhcpain_mds3","pctfluvax_in","pctfluvax_out","mds_hospptyr","obs_rehosprate","adj_rehosprate","obs_successfuldc","adj_successfuldc"]]
];
const XP_STATES = {AL:"Alabama",AK:"Alaska",AZ:"Arizona",AR:"Arkansas",CA:"California",CO:"Colorado",CT:"Connecticut",DE:"Delaware",DC:"District of Columbia",FL:"Florida",GA:"Georgia",HI:"Hawaii",ID:"Idaho",IL:"Illinois",IN:"Indiana",IA:"Iowa",KS:"Kansas",KY:"Kentucky",LA:"Louisiana",ME:"Maine",MD:"Maryland",MA:"Massachusetts",MI:"Michigan",MN:"Minnesota",MS:"Mississippi",MO:"Missouri",MT:"Montana",NE:"Nebraska",NV:"Nevada",NH:"New Hampshire",NJ:"New Jersey",NM:"New Mexico",NY:"New York",NC:"North Carolina",ND:"North Dakota",OH:"Ohio",OK:"Oklahoma",OR:"Oregon",PA:"Pennsylvania",RI:"Rhode Island",SC:"South Carolina",SD:"South Dakota",TN:"Tennessee",TX:"Texas",UT:"Utah",VT:"Vermont",VA:"Virginia",WA:"Washington",WV:"West Virginia",WI:"Wisconsin",WY:"Wyoming"};

function xpPrep(j){
  j.mi = {}; j.measures.forEach((m,i) => { j.mi[m.key] = i; m.i = i; });
  j.byKey = {}; j.measures.forEach(m => j.byKey[m.key] = m);
  j.homes.forEach(hm => {
    const f = byCCN[hm.ccn];
    hm.label = (f && f.name) || hm.name || ("CMS number " + hm.ccn + " (closed before 2011)");
    hm.townNow = (f && f.city) || hm.town || "";
    // "Owner group now": a home that has closed (or converted to assisted living) shows "Closed"
    const gone = f ? !/^(Open|Not Medicare)/.test(f.status) : !hm.y["2023"];
    hm.og = gone ? "Closed" : (f && f.x && f.x.owner_group) || "Not on file";
    hm.yrs = Object.keys(hm.y).sort();
    hm.in2023 = !!hm.y["2023"];
  });
  j.homes.sort((a,b) => a.label.localeCompare(b.label));
  return j;
}
// completed sales of a home, oldest first, from the sales site
function xpSales(hm){
  const all = ((SALES && SALES.homes) || {})[hm.ccn] || [];
  return all.filter(e => !e.pending && e.date).map(e => ({date:e.date, y:+e.date.slice(0,4), buyer:e.buyer || "a new owner"})).sort((a,b) => a.date < b.date ? -1 : 1);
}
const xpV = (hm, m, y) => { const r = hm.y[y]; return r ? r[m.i] : null; };
const xpIsNum = v => typeof v === "number";
function xpFmt(m, v, group){
  if (v === "f") return "Too few";
  if (v == null) return "–";
  if (m.kind === "yn" && !group) return v ? "Yes" : "No";
  if (m.kind === "pct" || m.kind === "yn") return (Math.round(v*10)/10).toFixed(1) + "%";
  if (m.sum) return v >= 1000 ? Math.round(v).toLocaleString("en-US") : String(Math.round(v*10)/10);
  return Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(1);
}
// average (or share of homes, for yes or no measures) across homes, for one year; also the middle home, the total,
// and how many homes are "too few". Homes that are too few are left out, which can push an average up or down,
// so no average or middle home is given when more than 1 in 10 homes with an entry are too few (hidden: true).
// pass(hm, y): optional test for whether a home counts in that year (the for-profit filter).
function xpAgg(m, homes, y, pass){
  const hs = pass ? homes.filter(hm => pass(hm, y)) : homes;
  const all = hs.map(hm => xpV(hm, m, y)), vs = all.filter(xpIsNum), tf = all.filter(v => v === "f").length;
  if (!vs.length) return {v:null, n:0, mid:null, tot:null, tf, hidden:false};
  const sorted = vs.slice().sort((a,b)=>a-b), k = sorted.length;
  const mid = k % 2 ? sorted[(k-1)/2] : (sorted[k/2-1] + sorted[k/2]) / 2;
  const sum = vs.reduce((a,b)=>a+b,0);
  const hidden = tf > 0 && tf / (k + tf) > 0.1;
  return {v: hidden ? null : m.kind === "yn" ? 100*sum/k : sum/k, n:k, mid: hidden || m.kind === "yn" ? null : mid, tot:sum, tf, hidden};
}
function xpYearsFor(m){ return XP.years.filter(y => XP.homes.some(hm => { const v = xpV(hm, m, y); return v != null; })); }
function xpMeasureSelect(val, onch, filter){
  const sel = h("select",{onchange:e => onch(e.target.value)});
  XP_GROUPS.forEach(([g, keys]) => {
    const ks = keys.filter(k => XP.byKey[k] && (!filter || filter(XP.byKey[k])));
    if (!ks.length) return;
    sel.append(h("optgroup",{label:g}, ks.map(k => h("option",{value:k, selected:k===val}, XP.byKey[k].label))));
  });
  return sel;
}
function xpCSV(name, rows){
  const esc = c => { const t = c == null ? "" : String(c); return /[",\n]/.test(t) ? '"' + t.replace(/"/g,'""') + '"' : t; };
  const blob = new Blob(["﻿" + rows.map(r => r.map(esc).join(",")).join("\r\n")], {type:"text/csv;charset=utf-8"});
  const a = h("a",{href:URL.createObjectURL(blob), download:name}); document.body.append(a); a.click(); a.remove();
}
function xpCsvVal(v, m){ return v === "f" ? "too few to show (" + ((m && m.tf) || "1 to 10 residents") + ")" : v == null ? "" : v; }
// a line chart with years along the bottom. series: [{name, color, vals:{year:v}, width, dash, faint}]
// markers: [{x (fractional year), color, label}]. Tooltip lists the named series; the visible table holds every number.
function xpLineChart(o){
  const box = h("div",{class:"chart"});
  const draw = () => {
    box.textContent = "";
    const W = Math.max(280, box.clientWidth || 600), H = o.height || 300, pad = {l:48, r:14, t:12, b:26};
    const off = o.off == null ? 0.25 : o.off;   // where in the year a point sits: April (0.25) or mid-year (0.5)
    const ys = o.years.map(Number), x0 = ys[0], x1 = ys[ys.length-1] + Math.max(0.5, off + 0.25);
    let lo = Infinity, hi = -Infinity;
    o.series.forEach(sr => o.years.forEach(y => { const v = sr.vals[y]; if (xpIsNum(v)){ lo = Math.min(lo,v); hi = Math.max(hi,v); } }));
    if (!isFinite(lo)){ box.append(h("p",{class:"small",text:"No figures for this measure and these homes."})); return; }
    lo = Math.min(0, lo); if (o.pct) hi = Math.max(hi, 1);
    const span = hi - lo || 1, raw = span/4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1,2,2.5,5,10].map(x=>x*mag).find(x => span/x <= 5) || mag*10;
    hi = Math.ceil(hi/step)*step;
    const X = t => pad.l + (W-pad.l-pad.r) * (t - x0 + off) / (x1 - x0 + off);
    const Y = v => pad.t + (H-pad.t-pad.b) * (1 - (v-lo)/((hi-lo)||1));
    const svg = s("svg",{viewBox:`0 0 ${W} ${H}`, width:"100%", role:"img", "aria-label":o.aria});
    const g = s("g",{class:"grid"}), ax = s("g",{class:"axis"});
    for (let v = lo; v <= hi + 1e-9; v += step){
      g.append(s("line",{x1:pad.l, x2:W-pad.r, y1:Y(v), y2:Y(v)}));
      const t = s("text",{x:pad.l-6, y:Y(v)+3.5, "text-anchor":"end"}); t.textContent = +v.toFixed(2) + (o.pct ? "%" : ""); ax.append(t);
    }
    const every = W < 520 && ys.length > 8 ? 2 : 1;
    ys.forEach((y,i) => { if ((ys.length-1-i) % every) return; const t = s("text",{x:X(y+off), y:H-7, "text-anchor":"middle"}); t.textContent = W < 520 ? "’" + String(y).slice(2) : y; ax.append(t); });
    svg.append(g, ax);
    (o.markers||[]).forEach(mk => { if (mk.x < x0 || mk.x > x1) return; svg.append(s("line",{x1:X(mk.x), x2:X(mk.x), y1:pad.t, y2:H-pad.b, stroke:mk.color, "stroke-width":1.5, "stroke-dasharray":"4 3"})); });
    const path = sr => { let d = "", prev = null; o.years.forEach(y => { const v = sr.vals[y]; if (!xpIsNum(v)){ prev = null; return; } d += (prev == null ? "M" : "L") + X(+y+off).toFixed(1) + "," + Y(v).toFixed(1); prev = y; }); return d; };
    o.series.filter(sr => sr.faint).forEach(sr => { const d = path(sr); if (d) svg.append(s("path",{d, fill:"none", stroke:"var(--grid)", "stroke-width":1})); });
    o.series.filter(sr => !sr.faint).forEach(sr => {
      const d = path(sr); if (d) svg.append(s("path",{d, fill:"none", stroke:sr.color, "stroke-width":sr.width||2, "stroke-dasharray":sr.dash||"", "stroke-linejoin":"round", "stroke-linecap":"round"}));
      o.years.forEach((y,i) => { const v = sr.vals[y]; if (!xpIsNum(v)) return;
        const lone = !xpIsNum(sr.vals[o.years[i-1]]) && !xpIsNum(sr.vals[o.years[i+1]]);
        if (lone || sr.dots) svg.append(s("circle",{cx:X(+y+off), cy:Y(v), r:lone ? 4 : 3, fill:sr.color, stroke:"var(--bg)", "stroke-width":2})); });
    });
    const named = o.series.filter(sr => !sr.faint);
    const cross = s("line",{y1:pad.t, y2:H-pad.b, stroke:"var(--ink-2)", "stroke-width":1, opacity:0}); svg.append(cross);
    const hit = s("rect",{x:pad.l, y:pad.t, width:W-pad.l-pad.r, height:H-pad.t-pad.b, fill:"transparent"}); svg.append(hit);
    const tip = h("div",{class:"tip", hidden:true});
    hit.addEventListener("pointermove", ev => {
      const r = svg.getBoundingClientRect(), sx = (ev.clientX - r.left) * W / r.width;
      let best = o.years[0]; o.years.forEach(y => { if (Math.abs(X(+y+off)-sx) < Math.abs(X(+best+off)-sx)) best = y; });
      const x = X(+best+off); cross.setAttribute("x1",x); cross.setAttribute("x2",x); cross.setAttribute("opacity",1);
      tip.textContent = ""; tip.append(h("div",{class:"t",text:best}));
      named.forEach(sr => { const v = sr.vals[best]; if (v == null) return; tip.append(h("div",{class:"row"}, h("i",{class:"key",style:`background:${sr.color}`}), h("b",{text:o.fmt(v)}), h("span",{class:"small",text:sr.name}))); });
      (o.markers||[]).filter(mk => Math.floor(mk.x) === +best).forEach(mk => tip.append(h("div",{class:"small",text:mk.label})));
      tip.hidden = false; const bw = box.clientWidth, px = x * r.width / W;
      tip.style.top = "8px"; tip.style.left = (px + 12 + tip.offsetWidth > bw ? Math.max(0, px - tip.offsetWidth - 12) : px + 12) + "px";
    });
    hit.addEventListener("pointerleave", () => { tip.hidden = true; cross.setAttribute("opacity",0); });
    box.append(svg, tip);
  };
  requestAnimationFrame(draw);
  if (XPstate.ro) XPstate.ro.disconnect();
  XPstate.ro = new ResizeObserver(() => draw()); XPstate.ro.observe(box);
  return box;
}
// ranked bars, built as HTML so every name and value is visible text. items: [{label, sub, v, shown, hi, color}]
function xpBars(items, refs, fmtV, pct){
  const vals = items.map(it => it.v).concat(refs.map(r => r.v)).filter(xpIsNum);
  const max = Math.max(pct ? 1 : 0, ...vals) || 1;
  const wrap = h("div",{class:"xp-bars"});
  items.forEach(it => {
    const w = xpIsNum(it.v) ? Math.max(0.5, 100*it.v/max) : 0;
    wrap.append(h("div",{class:"xp-bar" + (it.hi ? " hi" : "")},
      h("span",{class:"xp-bn"}, h("span",{text:it.label}), it.sub ? h("span",{class:"small",text:" " + it.sub}) : null),
      h("span",{class:"xp-bt"}, xpIsNum(it.v) ? h("i",{class:"xp-bf", style:`width:${w}%` + (it.color ? `;background:${it.color}` : "")}) : null,
        refs.filter(r => xpIsNum(r.v)).map(r => h("i",{class:"xp-ref" + (r.dash ? " dash" : ""), style:`left:${100*r.v/max}%`}))),
      h("span",{class:"xp-bv r num", text:fmtV(it.v)})));
  });
  return wrap;
}
function xpScatter(o){
  const box = h("div",{class:"chart"});
  const draw = () => {
    box.textContent = "";
    const W = Math.max(280, box.clientWidth || 600), H = Math.min(420, Math.max(260, W*0.6)), pad = {l:52, r:14, t:12, b:40};
    const pts = o.pts; if (!pts.length){ box.append(h("p",{class:"small",text:"No home has both figures for this year."})); return; }
    const ext = k => { const lo0 = Math.min(...pts.map(p=>p[k])), hi = Math.max(...pts.map(p=>p[k])); const span = (hi-lo0) || Math.abs(hi) || 1, mag = Math.pow(10, Math.floor(Math.log10(span/4))); const st = [1,2,2.5,5,10].map(x=>x*mag).find(x => span/x <= 5) || mag*10; const lo = Math.floor(lo0/st)*st; return [lo, Math.max(lo+st, Math.ceil(hi/st)*st), st]; };
    const [xl, xh, xs] = ext("x"), [yl, yh, ys] = ext("y");
    const X = v => pad.l + (W-pad.l-pad.r)*(v-xl)/((xh-xl)||1), Y = v => pad.t + (H-pad.t-pad.b)*(1-(v-yl)/((yh-yl)||1));
    const svg = s("svg",{viewBox:`0 0 ${W} ${H}`, width:"100%", role:"img", "aria-label":o.aria});
    const g = s("g",{class:"grid"}), ax = s("g",{class:"axis"});
    for (let v = xl; v <= xh+1e-9; v += xs){ g.append(s("line",{x1:X(v),x2:X(v),y1:pad.t,y2:H-pad.b})); const t = s("text",{x:X(v), y:H-pad.b+14, "text-anchor":"middle"}); t.textContent = +v.toFixed(2); ax.append(t); }
    for (let v = yl; v <= yh+1e-9; v += ys){ g.append(s("line",{x1:pad.l,x2:W-pad.r,y1:Y(v),y2:Y(v)})); const t = s("text",{x:pad.l-6, y:Y(v)+3.5, "text-anchor":"end"}); t.textContent = +v.toFixed(2); ax.append(t); }
    const xt = s("text",{x:(pad.l+W-pad.r)/2, y:H-4, "text-anchor":"middle"}); xt.textContent = o.xLabel; ax.append(xt);
    svg.append(g, ax);
    const tip = h("div",{class:"tip", hidden:true});
    pts.slice().sort((a,b) => (a.color?1:0) - (b.color?1:0)).forEach(p => {
      const c = s("circle",{cx:X(p.x), cy:Y(p.y), r:p.color ? 6 : 4.5, fill:p.color || "var(--ink-2)", "fill-opacity":p.color ? 1 : 0.55, stroke:"var(--bg)", "stroke-width":1.5, tabindex:0});
      const show = () => { tip.textContent = ""; tip.append(h("div",{class:"t",text:p.label}), h("div",{class:"small"}, h("span",{text:o.xLabel}), ": " + o.fx(p.x)), h("div",{class:"small"}, h("span",{text:o.yLabel}), ": " + o.fy(p.y)));
        tip.hidden = false; const r = svg.getBoundingClientRect(), px = X(p.x)*r.width/W, py = Y(p.y)*r.height/H;
        tip.style.left = (px + 12 + tip.offsetWidth > box.clientWidth ? Math.max(0, px - tip.offsetWidth - 12) : px + 12) + "px"; tip.style.top = Math.max(0, py - 30) + "px"; };
      c.addEventListener("pointerenter", show); c.addEventListener("focus", show);
      c.addEventListener("pointerleave", () => tip.hidden = true); c.addEventListener("blur", () => tip.hidden = true);
      svg.append(c);
    });
    box.append(svg, tip);
  };
  requestAnimationFrame(draw);
  if (XPstate.ro) XPstate.ro.disconnect();
  XPstate.ro = new ResizeObserver(() => draw()); XPstate.ro.observe(box);
  return box;
}

function viewExplore(){
  const sec = h("section",{class:"care xp"});
  app.append(sec);
  sec.append(h("h1",{text:"Explore the LTCFocus data"}),
    h("p",{class:"lede",text:"For anyone who wants to dig into the numbers, including researchers, reporters, policymakers, and people looking for care for themselves or someone else. Chart, filter, and download Brown University's LTCFocus figures for every Rhode Island nursing home from 2011 to 2023 (private pay from 2007 to 2015), and compare Rhode Island with other states and the U.S."}),
    h("p",{class:"small"}, h("a",{href:"#ltcfocus",text:"Where these figures come from, and when"}), " · ", h("a",{href:"https://ltcfocus.org/", target:"_blank", rel:"noopener", text:"LTCFocus, Brown University School of Public Health"})));
  const body = h("div",null, h("p",{text:"Loading the LTCFocus figures…"}));
  sec.append(body);
  const go = () => { if (!XPstate) XPstate = {tab:"homes", m:"paymcaid", m2:"dchprd_pbj", chart:"time", year:"2023", town:"", og:"", fp:"", sold:"", open:"", picks:[], sm:"pcthmo", ppy:"2015", um:"pcthmo"}; xpRender(body); };
  if (XP) { go(); return; }
  fetch("ltcfocus-explorer.json").then(r => r.ok ? r.json() : Promise.reject(r.status)).then(j => { XP = xpPrep(j); if (body.isConnected) go(); })
    .catch(() => { body.textContent = ""; body.append(h("p",{text:"The LTCFocus figures could not be loaded. Please try again later."})); });
  salesReady.then(() => { if (XP && body.isConnected) xpRender(body); });
}
function xpRender(body){
  const st = XPstate;
  body.textContent = "";
  const tabs = [["homes","Rhode Island homes"],["states","Rhode Island and other states"],["us","Rhode Island and the U.S. over time"]];
  body.append(h("div",{class:"xp-tabs", role:"group", "aria-label":"What to explore"}, tabs.map(([k,t]) =>
    h("button",{type:"button", class:"btn-quiet" + (st.tab === k ? " on" : ""), "aria-pressed":String(st.tab === k), onclick:() => { st.tab = k; xpRender(body); }}, t))));
  const panel = h("div",{class:"xp-panel"}); body.append(panel);
  if (st.tab === "homes") xpHomes(panel, body);
  else if (st.tab === "states") xpStates(panel, body);
  else xpUS(panel, body);
  body.append(h("h2",{id:"xp-trust", text:"Who reports these figures, and how far to trust them"}),
    h("p",{text:"Nursing homes report most of these figures themselves. The figures are not routinely compared with outside records, such as hospital claims. Use them as a starting point for questions, not as proof that one home is better than another."}),
    h("ul",{class:"xp-notes"}, ["Resident figures come from assessments that each home's own staff fill out. A 2025 report by the federal Inspector General found that nursing homes nationwide left out 43% of the falls that put a Medicare resident in the hospital with a major injury.", "Inspection figures, such as beds, occupancy, who pays, and special care units, are numbers the home gives to inspectors. Some are a year or more old.", "Payroll staffing figures are the most reliable, because they come from payroll records that CMS can audit. A few figures, such as Medicare Advantage and average daily census, come from Medicare records, not from the home.", "We checked what we could against CMS and state records. For 2023, beds matched CMS for 73 of 75 homes, and for-profit status matched our own records for all 74 homes we have a record for. Payroll staffing ranked homes in much the same order as CMS's quarterly figures, but LTCFocus's numbers run about a third of an hour per resident per day lower.", "Dementia units are counted three ways, and the counts do not agree. In 2023, 10 homes told inspectors they had one. RIDOH licensed Alzheimer's special care unit beds at 8 homes in 2025. RIHCA, the industry association, listed 29 of these homes in 2025. Ask the home what it means by a dementia unit.", "These gaps are in the federal records that LTCFocus compiles. They are not mistakes by Brown University."].map(x => h("li",{text:x}))),
    h("p",{class:"small"}, h("a",{href:"https://oig.hhs.gov/reports/all/2025/nursing-homes-failed-to-report-43-percent-of-falls-with-major-injury-and-hospitalization-among-their-medicare-enrolled-residents/", target:"_blank", rel:"noopener", text:"Source for falls: HHS Office of Inspector General, September 2025"})));
  body.append(h("h2",{text:"Things to know before you use these figures"}),
    h("ul",{class:"xp-notes"},
      h("li",{text:"Each figure comes from one of several sources, and they cover different times. Resident and payroll figures are from around the first Thursday in April. Inspection figures are what the home reported at its most recent annual inspection, which can be a year or more earlier, so some homes show the same figure two years in a row. Admissions, hospital stays, private pay, and average daily census cover the whole calendar year. The source of each measure is listed in the definitions under the chart."}),
      h("li",{text:"Too few: LTCFocus does not publish the number, to protect residents' privacy. For most measures this means 1 to 10 residents had it. For hospital stays, it means the home had fewer than 4,500 resident days in the year. It does not mean zero."}),
      h("li",{text:"Averages of Rhode Island homes count each home the same and leave out homes that are too few to show. That can push an average up or down, sometimes a lot, so no average is shown for a year when more than 1 in 10 homes are too few to show."}),
      h("li",{text:"LTCFocus's own state figures count all residents together for resident measures, and average across homes for most inspection, payroll, and quality measures. LTCFocus does not say how its U.S. figures are built. Its 2023 state figures count 80 Rhode Island homes for inspection measures, while its 2023 home file lists 75."}),
      h("li",{text:"A dash means LTCFocus has no figure for that home and year."}),
      h("li",{text:"Staffing has two series that should not be joined: inspection records (2011 to 2018) and payroll records (2017 on). LTCFocus estimates part of the low-care measure from 2020 on, so it is shown as two measures."}),
      h("li",{text:"The for-profit filter uses each year's status, so a home that changed counts only in the years it was for-profit."}),
      h("li",{text:"We don't use LTCFocus's information on chains, because each home reports it itself and we found it isn't accurate. Owner groups come from our own research."}),
      h("li",{text:"The owner group is the one in our records now, not the owner in each year. Homes that have closed show \u201cClosed.\u201d Sale dates come from our nursing home sales site, which follows RIDOH's change of ownership reviews."}),
      h("li",{text:"Each home is tracked by LTCFocus's building ID, so a home keeps its history through name and owner changes. The ID can stay with a home that moved: Tockwotton on the Waterfront moved from Providence to East Providence in 2013. The name shown is the name CMS uses now, or the last name LTCFocus had for a closed home."})),
    h("p",{class:"small"}, h("a",{href:"https://ltcfocus.org/", target:"_blank", rel:"noopener", text:"Source: LTCFocus, Brown University School of Public Health"})),
    h("p",{class:"small",text:"LTCFocus is sponsored by the National Institute on Aging (1P01AG027296) through a cooperative agreement with the Brown University School of Public Health."}),
    h("p",{class:"small",text:"Owner groups and sales: ABC-RI."}));
  if (XPscroll) { XPscroll = false; requestAnimationFrame(() => { const el = document.getElementById("xp-trust"); if (el) el.scrollIntoView(); }); }
}
function xpDefs(keys){
  return h("div",{class:"xp-defs"}, keys.map(k => { const m = XP.byKey[k]; return h("p",null, h("strong",null, h("span",{text:m.label}), ":"), " ", h("span",{text:m.def}), " ", h("span",{class:"small"}, h("span",{text:"Source:"}), " ", h("span",{text:XP.sources[m.src]}))); }));
}

// filters that do not depend on the year
function xpBase(hm){
  const st = XPstate;
  if (st.town && hm.townNow !== st.town) return false;
  if (st.og && hm.og !== st.og) return false;
  if (st.open === "open" && !hm.in2023) return false;
  if (st.open === "closed" && hm.in2023) return false;
  if (st.sold === "yes" && !xpSales(hm).length) return false;
  if (st.sold === "no" && xpSales(hm).length) return false;
  return true;
}
// for-profit, which can change from year to year
function xpPassYear(hm, y){
  const st = XPstate;
  if (st.fp && String(xpV(hm, XP.byKey.profit, y)) !== st.fp) return false;
  return true;
}
// homes in LTCFocus that year that meet every filter
function xpFiltered(y){ return XP.homes.filter(hm => hm.y[y] && xpBase(hm) && xpPassYear(hm, y)); }
// a short note on how a measure's timing lines up with sale dates
function xpSaleNote(m){
  return m.when === "cal" ? "This measure covers the whole calendar year, so a sale during a year falls inside that year's figure."
    : m.when === "insp" ? "Inspection figures come from the home's most recent inspection, which can be a year or more earlier, so they may not line up with sale dates."
    : "Figures for this measure are from around April, so a sale later in the year comes after that year's figure.";
}
function xpHomes(panel, body){
  const st = XPstate, m = XP.byKey[st.m], m2 = XP.byKey[st.m2];
  const rerender = () => xpRender(body);
  const yearsM = xpYearsFor(m);
  const yearsXY = yearsM.filter(y => xpYearsFor(m2).includes(y));
  const yearList = st.chart === "xy" ? yearsXY : yearsM;
  if (st.chart !== "time" && !yearList.includes(st.year)) st.year = yearList[yearList.length-1];
  const sel = (label, val, opts, onch) => h("label",null, h("span",{text:label}), h("select",{onchange:e => { onch(e.target.value); rerender(); }}, opts.map(([v,t]) => h("option",{value:v, selected:v===val}, t))));
  const towns = [...new Set(XP.homes.map(hm => hm.townNow).filter(Boolean))].sort();
  const OG_LAST = ["Not on file", "Closed"];   // these go at the end of the list
  const ogs = [...new Set(XP.homes.map(hm => hm.og))].sort((a,b) => (OG_LAST.indexOf(a) - OG_LAST.indexOf(b)) || a.localeCompare(b));
  panel.append(h("div",{class:"filters xp-ctl"},
    h("label",null, h("span",{text:"Measure"}), xpMeasureSelect(st.m, v => { st.m = v; rerender(); })),
    sel("Chart", st.chart, [["time","Over time"],["year","One year, every home"],["xy","Two measures, one year"]], v => st.chart = v),
    st.chart !== "time" && yearList.length ? sel("Year", st.year, yearList.map(y => [y,y]), v => st.year = v) : null,
    st.chart === "xy" ? h("label",null, h("span",{text:"Compare with"}), xpMeasureSelect(st.m2, v => { st.m2 = v; rerender(); }, mm => mm.kind !== "yn")) : null));
  panel.append(h("div",{class:"filters xp-ctl xp-flt"},
    sel("Town", st.town, [["","All towns"]].concat(towns.map(t => [t,t])), v => st.town = v),
    sel("Owner group", st.og, [["","All owner groups"]].concat(ogs.map(t => [t,t])), v => st.og = v),
    sel("For-profit", st.fp, [["","All"],["1","For-profit"],["0","Nonprofit or government"]], v => st.fp = v),
    sel("Sales", st.sold, [["","All"],["yes","Sold at least once"],["no","No sale in our records"]], v => st.sold = v),
    sel("Still open", st.open, [["","All"],["open","In the 2023 file"],["closed","Not in the 2023 file"]], v => st.open = v)));
  // highlighted homes
  st.picks = st.picks.filter(id => XP.homes.some(hm => hm.id === id));
  const picked = st.picks.map(id => XP.homes.find(hm => hm.id === id));
  const colorOf = hm => { const k = st.picks.indexOf(hm.id); return k < 0 ? null : XP_COLORS[k]; };
  panel.append(h("div",{class:"filters xp-ctl xp-picks"},
    h("label",null, h("span",{text:"Highlight a home"}), h("select",{disabled:st.picks.length >= 4, onchange:e => { if (e.target.value) { st.picks.push(e.target.value); rerender(); } }},
      h("option",{value:""}, st.picks.length >= 4 ? "Up to 4 homes" : "Choose a home"),
      XP.homes.filter(hm => !st.picks.includes(hm.id)).map(hm => h("option",{value:hm.id}, hm.label + (hm.townNow ? ", " + hm.townNow : ""))))),
    picked.map(hm => h("button",{type:"button", class:"btn-quiet xp-chip", "aria-label":"Remove " + hm.label, onclick:() => { st.picks = st.picks.filter(x => x !== hm.id); rerender(); }},
      h("i",{class:"key", style:`background:${colorOf(hm)}`}), hm.label, " ×"))));
  const fv = v => xpFmt(m, v, false), fg = v => xpFmt(m, v, true);
  const yrFilter = !!st.fp;
  // over time: homes with any entry for this measure in a year they meet the filters; one year: homes in LTCFocus that year
  const homes = st.chart === "time"
    ? XP.homes.filter(hm => xpBase(hm) && yearsM.some(y => xpV(hm, m, y) != null && xpPassYear(hm, y)))
    : st.year ? xpFiltered(st.year) : [];
  panel.append(h("p",{class:"small xp-count", text: st.chart === "time"
    ? (homes.length === 1 ? "1 home with figures for this measure matches these filters." : `${homes.length} homes with figures for this measure match these filters.`)
    : (homes.length === 1 ? `1 home matches these filters in ${st.year}.` : `${homes.length} homes match these filters in ${st.year}.`)}));
  if (!homes.length && !picked.length){ panel.append(h("p",{text:"No homes match these filters."})); return; }
  const aggWord = m.kind === "yn" ? "Share of these homes" : "Average of these homes";
  const out = h("div",{class:"card xp-out"}); panel.append(out);
  const tfLabel = () => h("strong",null, h("span",{text:"Too few to show"}), " ", h("span",{text:"(" + m.tf + ")"}), ":");
  const hiddenNote = "No average is shown for a year when more than 1 in 10 homes are too few to show, because leaving them out would skew it.";

  if (st.chart === "time"){
    const years = yearsM;
    const off = m.when === "cal" ? 0.5 : 0.25;
    const valIn = (hm, y) => !yrFilter || xpPassYear(hm, y) ? xpV(hm, m, y) : null;
    const A = {}; years.forEach(y => A[y] = xpAgg(m, homes, y, xpPassYear));
    const agg = Object.fromEntries(years.map(y => [y, A[y].v]));
    const us = XP.us[m.key] || {};
    const series = [];
    if (m.kind !== "yn") homes.forEach(hm => series.push({name:hm.label, faint:true, vals:Object.fromEntries(years.map(y => [y, valIn(hm, y)]))}));
    series.push({name:aggWord, color:"var(--s1)", width:2.5, vals:agg});
    const showUS = Object.keys(us).length > 0;
    if (showUS) series.push({name:"U.S. (LTCFocus)", color:"var(--ref)", dash:"5 4", vals:us});
    const markers = [];
    picked.forEach(hm => {
      series.push({name:hm.label, color:colorOf(hm), width:2, dots:true, vals:Object.fromEntries(years.map(y => [y, m.kind === "yn" ? (xpIsNum(xpV(hm,m,y)) ? 100*xpV(hm,m,y) : null) : xpV(hm, m, y)]))});
      xpSales(hm).forEach(sa => { const [yy,mo,dd] = sa.date.split("-").map(Number); markers.push({x:yy + (mo-1)/12 + (dd-1)/365, color:colorOf(hm), label:hm.label + ": sold to " + sa.buyer + ", " + dlabel(sa.date)}); });
    });
    out.append(h("h3",null, h("span",{text:m.label})),
      h("div",{class:"legend"}, series.filter(sr => !sr.faint).map(sr => h("span",null, h("i",{class:"ln", style:`background:${sr.color}` + (sr.dash ? ";background:repeating-linear-gradient(90deg,var(--ref) 0 5px,transparent 5px 8px)" : "")}), sr.name)),
        m.kind !== "yn" && homes.length ? h("span",null, h("i",{class:"ln", style:"background:var(--grid)"}), "Each home that matches") : null,
        markers.length ? h("span",null, h("i",{class:"mk"}), "Sale (dashed line, in the home's color)") : null),
      xpLineChart({years, series, markers, off, pct:m.kind !== "num", fmt:fg, aria:m.label + ", " + years[0] + " to " + years[years.length-1]}));
    if (markers.length) out.append(h("p",{class:"small",style:"margin-bottom:0",text:"Sales in our records:"}), h("ul",{class:"small xp-sales"}, markers.map(mk => h("li",{text:mk.label}))), h("p",{class:"small",text:xpSaleNote(m)}));
    if (!showUS) out.append(h("p",{class:"small",text:"LTCFocus has no U.S. figure for this measure."}));
    if (years.some(y => A[y].hidden)) out.append(h("p",{class:"small",text:hiddenNote}));
    // table: summary rows, then every home
    const head = ["Home", "Town", "Owner group now"].concat(years);
    const blanks = ["", ""], rows = [];
    rows.push({cls:"xp-sum", cells:[aggWord].concat(blanks, years.map(y => fg(agg[y])))});
    if (m.kind !== "yn") rows.push({cls:"xp-sum", cells:["Middle home"].concat(blanks, years.map(y => fv(A[y].mid)))});
    if (m.sum) rows.push({cls:"xp-sum", cells:["Total of these homes"].concat(blanks, years.map(y => fv(A[y].tot)))});
    rows.push({cls:"xp-sum", cells:["Homes with a figure"].concat(blanks, years.map(y => String(A[y].n)))});
    if (years.some(y => A[y].tf)) rows.push({cls:"xp-sum", cells:["Homes too few to show"].concat(blanks, years.map(y => String(A[y].tf)))});
    if (showUS) rows.push({cls:"xp-sum", cells:["U.S. (LTCFocus)"].concat(blanks, years.map(y => fg(us[y])))});
    homes.forEach(hm => rows.push({color:colorOf(hm), cells:[hm.label, hm.townNow, hm.og].concat(years.map(y => yrFilter && !xpPassYear(hm, y) && xpV(hm, m, y) != null ? "·" : fv(xpV(hm, m, y))))}));
    out.append(xpTable(head, rows, 3));
    // sales get their own small table, so the year columns above hold only LTCFocus figures
    const sales = homes.flatMap(hm => xpSales(hm).map(sa => ({hm, sa}))).sort((p,q) => p.hm.label.localeCompare(q.hm.label) || (p.sa.date < q.sa.date ? -1 : 1));
    if (sales.length) out.append(h("h4",{text:"Sales of these homes in our records"}),
      h("p",{class:"small",text:"From our nursing home sales site. The LTCFocus figures above go through 2023, so later sales are listed for context only."}),
      xpTable(["Home","Sale date","Buyer"], sales.map(o => ({color:colorOf(o.hm), cells:[o.hm.label, dlabel(o.sa.date), o.sa.buyer]})), 3));
    if (yrFilter) out.append(h("p",{class:"small",text:"· means the home was not for-profit that year."}));
    out.append(h("div",{class:"xp-dl"},
      h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-ri-" + m.key + ".csv",
        [["LTCFocus building ID","CMS number","Home","Town","Owner group now","Sale dates (our records)"].concat(years.map(y => m.label + ", " + y))]
          .concat(homes.map(hm => [hm.id, hm.ccn, hm.label, hm.townNow, hm.og, xpSales(hm).map(sa => sa.date).join("; ")].concat(years.map(y => yrFilter && !xpPassYear(hm, y) ? "" : xpCsvVal(xpV(hm, m, y), m)))))) }, "Download this table (CSV)"),
      xpAllButton()));
  } else if (st.chart === "year"){
    const y = st.year, a = xpAgg(m, homes, y), us = (XP.us[m.key] || {})[y];
    const withV = homes.map(hm => ({hm, v:xpV(hm, m, y)})).filter(o => xpIsNum(o.v));
    withV.sort((p,q) => q.v - p.v);
    const tooFew = homes.filter(hm => xpV(hm, m, y) === "f"), none = homes.filter(hm => xpV(hm, m, y) == null);
    out.append(h("h3",null, h("span",{text:m.label}), ", " + y));
    if (m.kind === "yn"){
      const yes = withV.filter(o => o.v === 1).map(o => o.hm), no = withV.filter(o => o.v === 0).map(o => o.hm);
      out.append(h("p",{text:`${fg(a.v)} of these homes: ${yes.length} of ${a.n}.`}),
        h("h4",{text:"Yes"}), h("p",{text:yes.map(hm => hm.label).join(", ") || "None"}),
        h("h4",{text:"No"}), h("p",{text:no.map(hm => hm.label).join(", ") || "None"}));
    } else {
      const refs = [{v:a.v}, {v:us, dash:true}];
      out.append(h("div",{class:"legend"},
        h("span",null, h("i",{class:"bx", style:"background:var(--ink-2)"}), "Each home"),
        picked.length ? h("span",null, h("i",{class:"bx", style:`background:${XP_COLORS[0]}`}), "Highlighted homes in their colors") : null,
        xpIsNum(a.v) ? h("span",null, h("i",{class:"mk", style:"width:2px;background:var(--s1)"}), "Solid line: average of these homes, " + fg(a.v)) : null,
        xpIsNum(us) ? h("span",null, h("i",{class:"mk", style:"width:2px;background:var(--ref)"}), "Dashed line: U.S., " + fg(us)) : null),
        xpBars(withV.map(o => ({label:o.hm.label, sub:o.hm.townNow, v:o.v, hi:!!colorOf(o.hm), color:colorOf(o.hm)})), refs, fv, m.kind === "pct"));
      if (a.hidden) out.append(h("p",{class:"small",text:`No average: ${a.tf} of ${a.n + a.tf} homes are too few to show, so an average of the rest would be misleading.`}));
      else out.append(h("p",{class:"small",text:`Average of these homes: ${fg(a.v)}. Middle home: ${fv(a.mid)}. ${a.n} homes have a figure.` + (m.sum ? ` Total: ${fv(a.tot)}.` : "")}));
    }
    if (tooFew.length) out.append(h("p",{class:"small"}, tfLabel(), " ", tooFew.map(hm => hm.label).join(", ")));
    if (none.length) out.append(h("p",{class:"small"}, h("strong",{text:"No figure:"}), " ", none.map(hm => hm.label).join(", ")));
    const sold = homes.filter(hm => xpSales(hm).some(sa => sa.y === +y));
    if (sold.length) out.append(h("p",{class:"small"}, h("strong",{text:`Sold in ${y}:`}), " ", sold.map(hm => hm.label + " (" + xpSales(hm).filter(sa => sa.y === +y).map(sa => sa.date).join(", ") + ")").join("; "), " ", h("span",{text:xpSaleNote(m)})));
    out.append(h("div",{class:"xp-dl"},
      h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-ri-" + m.key + "-" + y + ".csv",
        [["LTCFocus building ID","CMS number","Home","Town","Owner group now","For-profit in " + y,"Sale dates (our records)", m.label + ", " + y]]
          .concat(homes.map(hm => [hm.id, hm.ccn, hm.label, hm.townNow, hm.og, xpCsvVal(xpV(hm, XP.byKey.profit, y)), xpSales(hm).map(sa => sa.date).join("; "), xpCsvVal(xpV(hm, m, y), m)]))) }, "Download this list (CSV)"),
      xpAllButton()));
  } else {
    const y = st.year;
    if (!y){ out.append(h("p",{text:"These two measures have no year in common. Choose another pair."})); }
    else {
      const pts = homes.map(hm => ({hm, x:xpV(hm, m2, y), y:xpV(hm, m, y)})).filter(p => xpIsNum(p.x) && xpIsNum(p.y))
        .map(p => ({label:p.hm.label, x:p.x, y:p.y, color:colorOf(p.hm), hm:p.hm}));
      const left = homes.length - pts.length;
      const kids = [h("h3",null, h("span",{text:m.label}), " ", h("span",{text:"and"}), " ", h("span",{text:m2.label}), ", " + y),
        h("p",{class:"small"}, h("strong",{text:"Up:"}), " ", h("span",{text:m.label}), " ", h("strong",{text:"Across:"}), " ", h("span",{text:m2.label}), " ", h("span",{text:"Each dot is a home. The axes do not start at zero."}))];
      if (picked.length) kids.push(h("div",{class:"legend"}, picked.map(hm => h("span",null, h("i",{class:"bx", style:`background:${colorOf(hm)}`}), hm.label))));
      kids.push(xpScatter({pts, xLabel:m2.label, yLabel:m.label, fx:v => xpFmt(m2, v, false), fy:fv, aria:m.label + " and " + m2.label + ", " + y}));
      out.append(...kids);
      if (pts.length >= 5){
        const n = pts.length, mx = pts.reduce((s0,p)=>s0+p.x,0)/n, my = pts.reduce((s0,p)=>s0+p.y,0)/n;
        const sxy = pts.reduce((s0,p)=>s0+(p.x-mx)*(p.y-my),0), sxx = pts.reduce((s0,p)=>s0+(p.x-mx)**2,0), syy = pts.reduce((s0,p)=>s0+(p.y-my)**2,0);
        const r = sxx && syy ? sxy/Math.sqrt(sxx*syy) : null;
        if (r != null) out.append(h("p",{class:"small",text:`Correlation (r) across these ${n} homes: ${r.toFixed(2)}. A correlation does not show that one causes the other.`}));
      }
      if (left) out.append(h("p",{class:"small",text:`${left} of the homes that match are left out because they are missing one of the two figures or have too few residents to show.`}));
      out.append(xpTable(["Home","Town","Owner group now", m2.label, m.label], pts.sort((a,b) => a.label.localeCompare(b.label)).map(p => ({color:p.color, cells:[p.label, p.hm.townNow, p.hm.og, xpFmt(m2, p.x, false), fv(p.y)]})), 3));
      out.append(h("div",{class:"xp-dl"},
        h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-ri-" + m2.key + "-" + m.key + "-" + y + ".csv",
          [["LTCFocus building ID","CMS number","Home","Town","Owner group now", m2.label + ", " + y, m.label + ", " + y]]
            .concat(homes.map(hm => [hm.id, hm.ccn, hm.label, hm.townNow, hm.og, xpCsvVal(xpV(hm, m2, y), m2), xpCsvVal(xpV(hm, m, y), m)]))) }, "Download this table (CSV)"),
        xpAllButton()));
    }
  }
  panel.append(h("h2",{text:"What the measures mean"}), xpDefs(st.chart === "xy" ? [m.key, m2.key] : [m.key]));
}
function xpTable(head, rows, textCols){
  const tb = h("tbody");
  rows.forEach(r => tb.append(h("tr",{class:r.cls || null}, r.cells.map((c,i) => i === 0
    ? h("th",{scope:"row"}, r.color ? h("i",{class:"key", style:`background:${r.color}`}) : null, c)
    : h("td",{class:i < textCols ? "" : "r num", text:c})))));
  return h("div",{class:"tbl-wrap xp-tbl"}, h("table",null, h("thead",null, h("tr",null, head.map((t,i) => h("th",{scope:"col", class:i < textCols ? "" : "r", text:t})))), tb));
}
function xpAllButton(){
  return [xpAllHomesButton(), h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-definitions.csv",
    [["Measure","LTCFocus column","Kind","What it means","Source"]].concat(XP.measures.map(m => [m.label, m.key, m.kind === "yn" ? "yes or no (1 or 0)" : m.kind === "pct" ? "percent" : "number", m.def, XP.sources[m.src]]))) }, "Download the definitions (CSV)")];
}
function xpAllHomesButton(){
  return h("button",{type:"button", class:"btn-quiet", onclick:() => {
    const ms = XP.measures;
    const rows = [["LTCFocus building ID","CMS number","Home","Town","Owner group now","Sale dates (our records)","Year"].concat(ms.map(m => m.label + " [" + m.key + "]"))];
    XP.homes.forEach(hm => hm.yrs.forEach(y => rows.push([hm.id, hm.ccn, hm.label, hm.townNow, hm.og, xpSales(hm).map(sa => sa.date).join("; "), y].concat(ms.map(m => xpCsvVal(xpV(hm, m, y), m))))));
    xpCSV("ltcfocus-ri-all-homes-all-years.csv", rows);
  }}, "Download every home, every year, every measure (CSV)");
}
// Rhode Island and other states, 2023 (private pay: 2007 to 2015). States only: D.C. is listed but not ranked.
// Rank 1 is the highest; states with the same figure share a rank.
function xpStates(panel, body){
  const st = XPstate, rerender = () => xpRender(body);
  const has = mm => (XP.states2023[mm.key] && Object.values(XP.states2023[mm.key]).some(xpIsNum)) || mm.key === "pctpvtdays";
  if (!has(XP.byKey[st.sm])) st.sm = "pcthmo";
  const m = XP.byKey[st.sm], isPP = m.key === "pctpvtdays";
  const ppYears = Object.keys(XP.pp_states).sort();
  panel.append(h("div",{class:"filters xp-ctl"},
    h("label",null, h("span",{text:"Measure"}), xpMeasureSelect(st.sm, v => { st.sm = v; rerender(); }, has)),
    isPP ? h("label",null, h("span",{text:"Year"}), h("select",{onchange:e => { st.ppy = e.target.value; rerender(); }}, ppYears.map(y => h("option",{value:y, selected:y===st.ppy}, y)))) : null));
  const yr = isPP ? st.ppy : "2023";
  const src = isPP ? XP.pp_states[yr] : XP.states2023[m.key];
  const list = Object.entries(src).filter(([k,v]) => xpIsNum(v) && XP_STATES[k] && k !== "DC").map(([k,v]) => ({k, v})).sort((a,b) => b.v - a.v);
  list.forEach(o => o.rank = 1 + list.filter(p => p.v > o.v).length);
  const ri = list.find(o => o.k === "RI");
  const dc = src.DC;
  const us = isPP ? null : (XP.us[m.key] || {})["2023"];
  const fg = v => xpFmt(m, v, true);
  const sorted = list.map(o => o.v).slice().sort((a,b)=>a-b), k = sorted.length, mid = k ? (k % 2 ? sorted[(k-1)/2] : (sorted[k/2-1]+sorted[k/2])/2) : null;
  const out = h("div",{class:"card xp-out"}); panel.append(out);
  out.append(h("h3",null, h("span",{text:m.label}), m.sum ? [" ", h("span",{text:"(total in each state)"})] : m.kind === "yn" ? [" ", h("span",{text:"(share of homes)"})] : null, ", " + yr));
  if (ri){
    const ties = list.filter(o => o.k !== "RI" && o.v === ri.v).map(o => XP_STATES[o.k]);
    const kids = [h("strong",{text:`Rhode Island: ${fg(ri.v)}, ${ri.rank} of ${list.length} states, counting from the highest.`})];
    if (ties.length) kids.push(" ", h("span",{text:"Tied with " + ties.join(", ") + "."}));
    kids.push(" ", h("span",{text:`Middle state: ${fg(mid)}.`}));
    if (xpIsNum(us) && !m.sum) kids.push(" ", h("span",{text:`U.S.: ${fg(us)}.`}));
    out.append(h("p",null, ...kids));
  }
  else out.append(h("p",{text:"LTCFocus does not publish a Rhode Island figure for this measure (too few residents)."}));
  if (m.key === "acuindex2") out.append(h("p",{class:"small"}, h("strong",{text:"Use this ranking with care."}), " ", h("span",{text:"LTCFocus lists 23 of Rhode Island's 75 homes as 0 for 2023, which cannot be right, and its state figure counts those zeros. Leaving them out, Rhode Island's homes average 11.7. Other states may have zeros too."})));
  if (m.src === "insp" && !isPP) out.append(h("p",{class:"small",text:"LTCFocus's 2023 state figures count 80 Rhode Island homes for inspection measures, while its 2023 home file lists 75, so these figures can differ from the Rhode Island homes view."}));
  out.append(h("div",{class:"legend"},
    h("span",null, h("i",{class:"bx", style:"background:var(--ink-2)"}), "Each state"),
    h("span",null, h("i",{class:"bx", style:"background:var(--s2)"}), "Rhode Island"),
    xpIsNum(us) && !m.sum ? h("span",null, h("i",{class:"mk", style:"width:2px;background:var(--ref)"}), "Dashed line: U.S.") : null));
  out.append(xpBars(list.map(o => ({label:o.rank + ". " + XP_STATES[o.k], v:o.v, hi:o.k === "RI", color:o.k === "RI" ? "var(--s2)" : null})), [{v:m.sum ? null : us, dash:true}], fg, m.kind !== "num"));
  if (xpIsNum(dc)) out.append(h("p",{class:"small"}, h("strong",{text:"District of Columbia (not ranked):"}), " " + fg(dc)));
  const missing = Object.keys(XP_STATES).filter(s2 => s2 !== "DC" && !list.some(o => o.k === s2));
  if (missing.length) out.append(h("p",{class:"small"}, h("strong",{text:"Not in this LTCFocus file, or no figure:"}), " ", missing.map(s2 => XP_STATES[s2]).join(", ")));
  out.append(h("p",{class:"small",text: isPP
    ? "Private pay is LTCFocus's share of all resident days in the state's homes that were private pay. LTCFocus stopped publishing it after 2015."
    : "These are LTCFocus's own state figures. For resident measures, a state's figure counts all its residents together. For most inspection, payroll, and quality measures, it is the average of the state's homes. Beds and residents are totals."}));
  out.append(h("div",{class:"xp-dl"}, h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-states-" + m.key + "-" + yr + ".csv",
    [["Rank (1 = highest)","State", m.label + ", " + yr]].concat(list.map(o => [o.rank, XP_STATES[o.k].replace(" "," "), o.v])).concat(xpIsNum(dc) ? [["","District of Columbia", dc]] : []).concat(xpIsNum(us) && !m.sum ? [["","United States", us]] : [])) }, "Download this list (CSV)")));
  panel.append(h("h2",{text:"What the measure means"}), xpDefs([m.key]));
}
// Rhode Island and the U.S. by year
function xpUS(panel, body){
  const st = XPstate, rerender = () => xpRender(body);
  const has = mm => (XP.us[mm.key] && Object.keys(XP.us[mm.key]).length && !mm.sum) || mm.key === "pctpvtdays";
  if (!has(XP.byKey[st.um])) st.um = "pcthmo";
  const m = XP.byKey[st.um], isPP = m.key === "pctpvtdays";
  panel.append(h("div",{class:"filters xp-ctl"}, h("label",null, h("span",{text:"Measure"}), xpMeasureSelect(st.um, v => { st.um = v; rerender(); }, has))));
  const fg = v => xpFmt(m, v, true);
  let years, riVals = {}, other = {}, riName, otherName, A = {};
  const stateRI = isPP ? null : (XP.states2023[m.key] || {}).RI;
  if (isPP){
    years = Object.keys(XP.pp_states).sort();
    riName = "Rhode Island (LTCFocus state figure)"; otherName = "Middle state";
    years.forEach(y => { const vs = Object.entries(XP.pp_states[y]).filter(([k,v]) => xpIsNum(v) && XP_STATES[k] && k !== "DC").map(([,v]) => v).sort((a,b)=>a-b), k = vs.length;
      riVals[y] = XP.pp_states[y].RI; other[y] = k ? (k % 2 ? vs[(k-1)/2] : (vs[k/2-1]+vs[k/2])/2) : null; });
  } else {
    years = XP.years.filter(y => +y >= 2011 && (xpAgg(m, XP.homes, y).n || XP.us[m.key][y] != null));
    riName = "Rhode Island (average of its homes)"; otherName = "U.S. (LTCFocus)";
    years.forEach(y => { A[y] = xpAgg(m, XP.homes, y); riVals[y] = A[y].v; other[y] = XP.us[m.key][y]; });
  }
  const out = h("div",{class:"card xp-out"}); panel.append(out);
  const series = [{name:riName, color:"var(--s2)", width:2.5, dots:true, vals:riVals}, {name:otherName, color:"var(--s1)", width:2, dash:"5 4", dots:true, vals:other}];
  const showState = xpIsNum(stateRI);
  if (showState) series.push({name:"Rhode Island, LTCFocus state figure (2023)", color:"var(--s2)", width:0, dots:true, vals:{"2023":stateRI}});
  out.append(h("h3",null, h("span",{text:m.label})),
    h("div",{class:"legend"}, h("span",null, h("i",{class:"ln", style:"background:var(--s2)"}), riName), h("span",null, h("i",{class:"ln", style:"background:repeating-linear-gradient(90deg,var(--s1) 0 5px,transparent 5px 8px)"}), otherName),
      showState ? h("span",null, h("i",{class:"bx", style:"background:var(--s2);border-radius:50%"}), "Rhode Island, LTCFocus state figure (2023)") : null),
    xpLineChart({years, series, off:m.when === "cal" ? 0.5 : 0.25, pct:m.kind !== "num", fmt:fg, aria:m.label + ", Rhode Island and " + otherName}));
  const diff = y => xpIsNum(riVals[y]) && xpIsNum(other[y]) ? riVals[y] - other[y] : null;
  const dtxt = d => d == null ? "–" : (d > 0 ? "+" : d < 0 ? "−" : "") + (m.kind === "num" ? Math.abs(d).toFixed(Math.abs(d) < 10 ? 2 : 1) : (Math.round(Math.abs(d)*10)/10).toFixed(1) + " points");
  const head = ["Year", riName, otherName, "Difference"].concat(isPP ? [] : ["Rhode Island homes with a figure", "Rhode Island homes too few to show"]);
  out.append(xpTable(head, years.slice().reverse().map(y => ({cells:[y, fg(riVals[y]), fg(other[y]), dtxt(diff(y))].concat(isPP ? [] : [String(A[y].n), String(A[y].tf)])})), 1));
  if (!isPP && years.some(y => A[y].hidden)) out.append(h("p",{class:"small",text:"No Rhode Island average is shown for a year when more than 1 in 10 homes are too few to show, because leaving them out would skew it."}));
  if (showState) out.append(h("p",{class:"small",text:`For 2023, LTCFocus's own Rhode Island figure is ${fg(stateRI)}. It counts all residents together for resident measures, so it can differ from the average of the homes.`}));
  out.append(h("p",{class:"small",text: isPP
    ? "Both lines are LTCFocus state figures: Rhode Island's, and the middle of all states in the file. LTCFocus has no U.S. figure for private pay."
    : "The Rhode Island line averages Rhode Island's homes, each counted the same, from LTCFocus's yearly home files. The U.S. line is LTCFocus's national figure."}));
  out.append(h("div",{class:"xp-dl"}, h("button",{type:"button", class:"btn-quiet", onclick:() => xpCSV("ltcfocus-ri-us-" + m.key + ".csv",
    [["Year", riName.replace(" "," "), otherName].concat(isPP ? [] : ["Rhode Island homes with a figure","Rhode Island homes too few to show"])]
      .concat(years.map(y => [y, riVals[y] == null ? "" : +riVals[y].toFixed(3), other[y] == null ? "" : other[y]].concat(isPP ? [] : [A[y].n, A[y].tf])))) }, "Download this table (CSV)")));
  panel.append(h("h2",{text:"What the measure means"}), xpDefs([m.key]));
}
// The Long-Term Care Ombudsman Program's number, on the home page and the "Which kind of care?" page.
// Source: RI Office of Healthy Aging, oha.ri.gov/what-we-do/protect/ombudsman-program (checked November 8, 2026).
// The program's name links to risltcop.org, which forwards to the Alliance for Better Long Term Care's Ombudsman Program page.
function ombudsBox(){
  return h("aside",{class:"ombuds","aria-label":"Long-Term Care Ombudsman Program"},
    h("strong",{text:"Have a concern about care?"}),
    h("a",{class:"ombuds-name", href:"https://risltcop.org/", target:"_blank", rel:"noopener", text:"The Rhode Island Long-Term Care Ombudsman Program"}), " ", h("span",{text:"advocates for residents of nursing homes and assisted living residences. Residents and families can call"}), " ",
    h("a",{href:"tel:+14017853340",text:"401-785-3340"}), " ", h("span",{text:"(toll-free"}), " ", h("a",{href:"tel:+18883510808",text:"1-888-351-0808"}), ").");
}

// "Leaving the hospital for rehab" (#hospital, or #hospital=<region> to open with a part of the state chosen,
// for example #hospital=kent). Lists homes by CMS overall rating within a part of the state (by county),
// with the short-stay measures beside each one, then the patient's rights and tips for the move.
// Facts in the text were checked on November 9, 2026 against medicare.gov (skilled nursing facility care;
// fast appeals), 42 CFR 482.43 (hospital discharge planning), CMS's patient status appeals page, and
// Acentra Health's helpline list (Medicare's reviewer for Rhode Island, Region 1).
const REGIONS = [
  {k:"providence", n:"Providence County", towns:"Providence, Cranston, Pawtucket, East Providence, Woonsocket, and the northern towns", counties:["Providence"]},
  {k:"kent", n:"Kent County", towns:"Warwick, Coventry, West Warwick, and East Greenwich", counties:["Kent"]},
  {k:"south", n:"South County", towns:"Washington County: Westerly, South Kingstown, Narragansett, North Kingstown, and nearby towns", counties:["Washington"]},
  {k:"eastbay", n:"East Bay and Newport", towns:"Bristol and Newport counties: Barrington, Bristol, Warren, Newport, Middletown, Portsmouth, and Tiverton", counties:["Bristol","Newport"]},
];
const REGION_BY = Object.fromEntries(REGIONS.map(x => [x.k, x]));
function qrpPlain(c){
  if (!c) return null;
  if (/better/i.test(c)) return "better than the national rate";
  if (/worse/i.test(c)) return "worse than the national rate";
  if (/no different/i.test(c)) return "no different from the national rate";
  if (/small|few/i.test(c)) return "too few patients for CMS to compare";
  return null;
}
function usMonth(s){ const m = /^(\d{1,2})\/\d{1,2}\/(\d{4})$/.exec(String(s||"")); return m ? MON[+m[1]-1] + " " + m[2] : ""; }
function quarterSpan(q){   // "2026Q1" -> ["Apr 2025", "Mar 2026"]: the 12 months ending with that quarter
  const m = /^(\d{4})Q(\d)$/.exec(q||""); if (!m) return null;
  const y = +m[1], endMo = +m[2]*3;
  return [MON[endMo % 12] + " " + (endMo === 12 ? y : y-1), MON[endMo-1] + " " + y];
}
const riLast = c => { const a = D.qm_ri[c] || []; return a.length ? a[a.length-1] : null; };
// a home's newest value for a CMS quality measure, only when it is for the same period as the RI average
const homeQM = (ccn, c) => { const a = (D.qms[ccn]||{})[c] || [], r = riLast(c), v = a.length ? a[a.length-1] : null; return v && r && v[0] === r[0] ? v[1] : null; };

function rehabCard(f){
  const st = STATS[f.ccn] || {}, q = (D.qrp||{})[f.ccn] || {};
  const sffNow = ser(f.ccn,"sff")[LI];
  const pend = (((SALES && SALES.homes) || {})[f.ccn] || []).some(e => e.pending);
  const row = (k, v, note) => h("div",{class:"hc-row"}, h("span",{class:"hc-k",text:k}), " ", v, note ? [" ", h("span",{class:"small",text:note})] : null);
  const val = t => h("strong",{text:t});
  const nr = () => h("span",{class:"small",text:"Not reported"});
  const plain = qrpPlain(q.dtc_cmp);
  const back = homeQM(f.ccn,"521"), er = homeQM(f.ccn,"522"), riB = riLast("521"), riE = riLast("522");
  const digits = String(f.phone||"").replace(/\D/g,"");
  return h("div",{class:"card hc"},
    h("a",{class:"hc-name",href:"#f-"+f.ccn,text:f.name}),
    h("div",{class:"small",text:f.town || f.city}),
    row("Overall rating:", ratingEl(at(f.ccn,"overall",LI))),
    row("Staffing rating:", ratingEl(at(f.ccn,"staffing",LI))),
    q.dtc != null ? row("Returned home:", val(fmt(q.dtc,1) + "%"), plain ? "(" + plain + ")" : null)
      : row("Returned home:", plain ? h("span",{class:"small",text:plain[0].toUpperCase() + plain.slice(1)}) : nr()),
    row("Back to the hospital:", back != null ? val(fmt(back,1) + "%") : nr(), back != null && riB ? "(RI average " + fmt(riB[1],1) + "%)" : null),
    row("ER visits:", er != null ? val(fmt(er,1) + "%") : nr(), er != null && riE ? "(RI average " + fmt(riE[1],1) + "%)" : null),
    row("Harm citations (3 yrs)", val(st.harm3 == null ? "–" : String(st.harm3))),
    row("Immediate jeopardy (3 yrs)", val(st.ij3 == null ? "–" : String(st.ij3))),
    (sffNow || pend) ? h("div",{class:"hc-chips"},
      sffNow === "SFF" ? h("span",{class:"chip bad",text:"Special Focus Facility"}) : sffNow ? h("span",{class:"chip",text:"Special Focus Facility candidate"}) : null,
      pend ? h("span",{class:"chip",text:"Sale pending"}) : null) : null,
    digits.length === 10 ? h("div",{class:"hc-row"}, h("a",{href:"tel:+1"+digits,text:phone(f.phone)})) : null
  );
}

// The rights and tips lists are shared by the Leaving the hospital page and its printed list.
function rehabLIb(b, t){ return h("li",null, h("strong",{text:b}), " ", h("span",{text:t})); }
function rehabRights(){
  const LIb = rehabLIb, ext = (href, text) => h("a",{href, target:"_blank", rel:"noopener", text});
  return h("ul",null,
      LIb("You get a list.", "The hospital must give you a list of nursing homes that take Medicare and serve the area you ask about. Ask for it as early in the stay as you can."),
      LIb("You choose.", "The hospital must tell you that you can choose among the homes, respect your choice when it can, and not limit which homes you can choose from. If you have a Medicare Advantage plan, ask the plan which homes are in its network."),
      LIb("You get help comparing.", "The hospital must help you choose using information about each home's quality. Ask your case manager to go over these numbers with you."),
      h("li",null, h("strong",{text:"You can appeal a discharge."}), " ",
        h("span",{text:"You should get a notice called “An Important Message from Medicare About Your Rights.” If you think it's too soon to leave the hospital, call Acentra Health, Medicare's reviewer for Rhode Island, at"}), " ",
        h("a",{href:"tel:+18883198452",text:"888-319-8452"}), " ",
        h("span",{text:"no later than the day you're scheduled to leave. While you wait for the decision, you won't have to pay for the extra days, except for any coinsurance or deductible."}), " ",
        ext("https://www.medicare.gov/claims-appeals/your-right-to-a-fast-appeal/getting-a-fast-appeal-in-a-hospital","Medicare's page on fast appeals")));
}
function rehabTips(){
  const LIb = rehabLIb;
  return h("ul",null,
      LIb("Keep your own medication list.", "Medication lists can get mixed up when a patient moves from the hospital to a nursing home. Keep an up-to-date list of every medication and dose, bring a copy, and go over it with the nurse when you arrive."),
      LIb("Label your belongings.", "Make a list of everything you bring, and label clothing, glasses, hearing aids, dentures, and other items with your name. Keep a copy of the list."),
      LIb("Ask what's being sent.", "Ask the hospital to send your discharge summary and medication orders to the nursing home, and ask for your own copy."));
}

function viewHospital(key){
  const P = t => h("p",{text:t});
  const ext = (href, text) => h("a",{href, target:"_blank", rel:"noopener", text});
  const LIb = (b, t) => h("li",null, h("strong",{text:b}), " ", h("span",{text:t}));
  let reg = REGION_BY[key] || null;
  if (!reg && !key){ try { reg = REGION_BY[localStorage.getItem("rinh-region")] || null; } catch(e){} }
  let showAll = false;
  const ovr = f => at(f.ccn,"overall",LI);
  const rank = (a, b) => (ovr(b) ?? -1) - (ovr(a) ?? -1) || ((STATS[a.ccn]||{}).ij3||0) - ((STATS[b.ccn]||{}).ij3||0)
    || ((STATS[a.ccn]||{}).harm3||0) - ((STATS[b.ccn]||{}).harm3||0) || a.name.localeCompare(b.name);

  const btns = REGIONS.map(r => h("button",{type:"button",class:"btn-quiet reg-btn","aria-pressed":"false",text:r.n,onclick:()=>{ reg = r; showAll = false; pick(); }}));
  const out = h("div",{class:"hosp-out","aria-live":"polite"});
  function pick(){
    btns.forEach((b,i) => b.setAttribute("aria-pressed", reg && REGIONS[i].k === reg.k ? "true" : "false"));
    try { history.replaceState(null, "", reg ? "#hospital=" + reg.k : "#hospital"); } catch(e){}
    try { if (reg) localStorage.setItem("rinh-region", reg.k); } catch(e){}
    render();
  }
  function render(){
    out.textContent = "";
    if (!reg){ out.append(h("p",{class:"small",text:"Choose the part of the state where you'd like the nursing home to be."})); return; }
    const all = FAC.filter(f => f.status === "Open" && f.ccn && reg.counties.includes(f.county)).sort(rank);
    const top = all.filter(f => (ovr(f) || 0) >= 4);
    const list = showAll ? all : top;
    out.append(h("p",{class:"small",text:reg.towns}),
      h("p",{class:"small"}, h("strong",{text: showAll ? `All ${all.length} nursing homes in this part of the state, highest rated first.` : `${top.length} of ${all.length} nursing homes here are rated 4 or 5 stars overall.`})),
      h("div",{class:"hosp-list"}, ...list.map(rehabCard)));
    if (!showAll && all.length > top.length) out.append(h("p",null, h("button",{type:"button",class:"btn-quiet",text:"Show every home in this part of the state",onclick:()=>{ showAll = true; render(); }})));
    const r0 = reg, l0 = list, a0 = showAll;
    out.append(printButtons("Print this list", () => rehabSheet(r0, l0, a0), SITE_URL + "#hospital=" + r0.k, "Scan for this list online:"));
  }
  pick();

  const nat = D.qrp_nat || {};
  const anyQ = Object.keys(D.qrp || {}).length > 0;
  const dtcSpan = nat.dtc_period ? [usMonth(nat.dtc_period[0]), usMonth(nat.dtc_period[1])] : null;
  const rb = riLast("521"), clSpan = rb ? quarterSpan(rb[0]) : null;

  app.append(h("section",{class:"care",style:"max-width:1000px"},
    h("h1",{text:"Leaving the hospital for rehab"}),
    h("p",{class:"lede",text:"If you or someone you care for needs rehab or skilled nursing care after a hospital stay, the hospital will ask you to choose a nursing home, often with only a day or two to decide. This page explains your rights, gives tips for the move, and lists the highest-rated nursing homes in each part of the state."}),

    h("h2",{text:"Your rights when you choose"}),
    rehabRights(),

    h("h2",{text:"Tips for the move"}),
    rehabTips(),

    h("h2",{text:"Who pays for rehab"}),
    h("ul",null,
      LIb("The 3-day rule.", "Medicare Part A pays for rehab in a nursing home only after at least 3 days in a row as a hospital inpatient. The day you leave the hospital doesn't count, and time spent “under observation” or in the emergency room before you're admitted doesn't count either. Ask the hospital: am I an inpatient, or under observation?"),
      LIb("When to go.", "You generally need to go into the nursing home within 30 days of leaving the hospital."),
      LIb("How long.", "Medicare covers up to 100 days in each benefit period. In 2026, you pay nothing for days 1 to 20 (after the $1,736 Part A deductible), $217 a day for days 21 to 100, and all costs after day 100."),
      LIb("Medicare Advantage.", "Plans can have different rules. Some don't require the 3-day hospital stay, and some charge copays during the first 20 days. Check with your plan."),
      h("li",null, h("strong",{text:"If Medicare stops paying early."}), " ",
        h("span",{text:"Medicare can stop paying before day 100. The nursing home should give you a “Notice of Medicare Non-Coverage” at least 2 days before. If you think it's too soon, call Acentra Health at"}), " ",
        h("a",{href:"tel:+18883198452",text:"888-319-8452"}), " ",
        h("span",{text:"for a fast appeal, no later than noon the day before the date on the notice."})),
      h("li",null, h("strong",{text:"If you were moved to observation."}), " ",
        h("span",{text:"If the hospital changed you from an inpatient to observation during your stay, you may be able to appeal."}), " ",
        ext("https://www.cms.gov/medicare/appeals-grievances/original-medicare-appeals/hospital-appeals-change-inpatient-status-alexander-v-azar","Medicare's page on patient status appeals")),
      h("li",null, h("strong",{text:"If you need to stay long term."}), " ",
        h("span",{text:"Medicare doesn't pay for long-term care."}), " ",
        h("a",{href:"#costs",text:"What long-term care costs, and who pays"}))),
    h("p",null, ext("https://www.medicare.gov/coverage/skilled-nursing-facility-care","Medicare's rules for nursing home care")),

    h("h2",{text:"Highest-rated nursing homes by part of the state"}),
    P("Choose the part of the state where you'd like the nursing home to be. Homes are listed by Medicare's overall star rating, highest first. A high rating is a good start, not the whole story: check each home's record, especially for harm and immediate jeopardy citations."),
    h("div",{class:"reg-pick",role:"group","aria-label":"Part of the state"}, ...btns),
    out,
    h("h3",{text:"How to read this list"}),
    h("ul",null,
      LIb("Returned home.", "Of patients who came for rehab after a hospital stay, the share who went home and did not go back into a hospital or die in the 31 days after leaving. CMS adjusts it for how sick each home's patients were, and says whether the home is better than, no different from, or worse than the national rate. Higher is better."),
      LIb("Back to the hospital.", "The share of short-stay patients who had to go back into the hospital after they arrived. CMS adjusts it for how sick the patients were. Lower is better."),
      LIb("ER visits.", "The share of short-stay patients who went to an emergency room and came back without being admitted. Lower is better."),
      LIb("Ratings.", "Medicare's overall and staffing ratings, from 1 to 5 stars."),
      LIb("Harm and immediate jeopardy.", "Citations in the past 3 years where a resident was harmed, and how many of those were immediate jeopardy, CMS's most serious level: a resident was seriously harmed, or was likely to be."),
      LIb("Not reported.", "CMS didn't publish a figure for this home for the newest period. Care Compare gives the reason.")),
    nat.dtc != null ? h("p",{class:"small",text:`The national rate for “Returned home” is ${fmt(nat.dtc,1)}%.`}) : null,
    P("Every home on this list is certified by Medicare. Tap a home's name for its full record."),

    h("h2",{text:"Questions to ask the nursing home"}),
    h("ul",null,
      h("li",{text:"How many days a week will I get therapy? Is there therapy on weekends?"}),
      h("li",{text:"Who will be my doctor here, and how soon will I be seen?"}),
      h("li",{text:"How many residents does each nurse and nursing assistant care for, on day, evening, and night shifts?"}),
      h("li",{text:"What happens if Medicare stops paying before I'm ready to go home?"}),
      h("li",{text:"If I need to stay long term, can I stay here? Do you accept Medicaid?"}),
      h("li",{text:"Who plans my discharge home, and who arranges home care and equipment?"})),
    h("p",null, h("span",{text:"Bring our visit checklist with you:"}), " ", ext("visit-checklist.pdf","Visit checklist (PDF)"), " · ", ext("visit-checklist-large-print.pdf","Large print (PDF)")),
    ombudsBox(),
    h("p",{class:"small hosp-src"},
      h("span",{text:`Sources: CMS Care Compare nursing home files, ${D.meta.latest_label} release.`}),
      anyQ && dtcSpan ? [" ", h("span",{text:`“Returned home” covers stays that ended ${dtcSpan[0]} to ${dtcSpan[1]}.`})] : null,
      clSpan ? [" ", h("span",{text:`“Back to the hospital” and “ER visits” cover ${clSpan[0]} to ${clSpan[1]}.`})] : null)
  ));
}

// ---------- Printable sheets (November 2026). One sheet per home, the compare view, and the Leaving the
// hospital list. Rules for printed pages: black text, Helvetica, 11 pt (14 pt for large print, the size of
// the large-print visit checklist), no shaded or filled backgrounds, no stranded headings or lone lines at page
// breaks. Each sheet has the ABC-RI logo and the site address at the top and a QR code (qr.js) to the page it
// came from. No Ombudsman box on these. The sheet is built into #print-root, which only shows when printing
// from one of these buttons (html.ps-on); printing any other way prints the page as it looks.
const SITE_URL = "https://snfdashboard.abc-ri.org/";
const todayLabel = () => { const d = new Date(); return MON[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear(); };
async function printSheet(buildFor, large, qrUrl, qrNote){
  const html = document.documentElement;
  html.setAttribute("data-print", large ? "lp" : "std");
  // Standard print: try the full sheet, then shorter versions, until it fits on one letter page
  // (7.5 by 10 inches inside half-inch margins). Large print keeps everything and runs onto more pages.
  for (let level = 0; level <= 4; level++){
    const root = fillSheet(buildFor(level), qrUrl, qrNote);
    if (large) break;
    root.style.cssText = "display:block;position:absolute;left:-10000px;top:0;width:7.5in;visibility:hidden";
    // the Spanish translation (i18n.js) runs on the next animation frame, so measure after it
    await new Promise(r => (window.requestAnimationFrame || setTimeout)(() => setTimeout(r, 0)));
    const tall = root.getBoundingClientRect().height;
    root.style.cssText = "";
    if (tall <= 9.85 * 96) break;
  }
  html.classList.add("ps-on");
  setTimeout(() => window.print(), 80);   // lets the Spanish translation and the logo finish first
}
function fillSheet(build, qrUrl, qrNote){
  let root = document.getElementById("print-root");
  if (!root){ root = h("div",{id:"print-root"}); document.body.append(root); }
  root.textContent = "";
  const logo = document.querySelector(".site-logo");
  const qr = h("div",{class:"ps-qr"});
  if (qrUrl) { try { qr.innerHTML = window.abcQR.svg(qrUrl); } catch(e){} }
  root.append(h("div",{class:"ps-top"},
    logo ? h("img",{class:"ps-logo",src:logo.src,alt:"Advocates for Better Care in Rhode Island (ABC-RI)"}) : null,
    h("div",{class:"ps-site"},
      qrUrl ? qr : null,
      h("div",null,
        qrNote ? h("div",{text:qrNote}) : null,
        h("div",{class:"ps-url",text: qrUrl ? qrUrl.replace(/^https:\/\//,"") : "snfdashboard.abc-ri.org"}),
        h("div",{text:`CMS data: ${D.meta.latest_label} release`}),
        h("div",{text:"Printed " + todayLabel()})))));
  build(root);
  root.append(h("p",{class:"ps-foot",text:"Published by Advocates for Better Care in Rhode Island (ABC-RI). Not produced, reviewed, or endorsed by CMS, RIDOH, or any state agency, and not a substitute for their records."}));
  return root;
}
window.addEventListener("afterprint", () => document.documentElement.classList.remove("ps-on"));
function printButtons(label, build, qrUrl, qrNote){
  return h("div",{class:"print-btns"},
    h("button",{type:"button",class:"btn-quiet",text:label,onclick:()=>printSheet(build, false, qrUrl, qrNote)}),
    h("button",{type:"button",class:"btn-quiet",text:"Large print",onclick:()=>printSheet(build, true, qrUrl, qrNote)}));
}
function psQR(url, label){
  const box = h("div",{class:"ps-qr"});
  try { box.innerHTML = window.abcQR.svg(url); } catch(e){}
  return h("div",{class:"ps-qrrow"}, box, h("div",null, h("div",{text:label}), h("div",{class:"ps-url",text:url.replace(/^https:\/\//,"")})));
}
const starsTxt = r => r == null ? "Not rated" : r + " of 5 stars";
// How a home's harm and immediate jeopardy counts (past 3 years, STATS) compare with the other open,
// Medicare-certified RI homes. This is used instead of a median or average, because the counts are
// lopsided: half the homes have no immediate jeopardy while a few have many. Recounted on the page each month.
function riCounts(key){ return FAC.filter(f => f.status === "Open" && f.ccn && !(f.x||{}).not_in_cms && STATS[f.ccn]).map(f => STATS[f.ccn][key] || 0); }
function riCompare(key, n){
  const all = riCounts(key), N = all.length;
  if (!N) return "";
  if (!n) return `(${all.filter(v => !v).length} of ${N} RI homes had none)`;
  const fewer = all.filter(v => v < n).length, more = all.filter(v => v > n).length;
  if (!more) return "(no other RI home had more)";
  if (more <= 5) return more === 1 ? "(only 1 RI home had more)" : `(only ${more} RI homes had more)`;
  return `(${fewer} of the other ${N - 1} RI homes had fewer)`;
}
const zeroLine = () => { const h = riCounts("harm3"), j = riCounts("ij3");
  return `Across all ${h.length} RI homes in the past 3 years, ${h.filter(v => !v).length} had no harm citations and ${j.filter(v => !v).length} had no immediate jeopardy.`; };
function rehabLines(ccn){   // the short-stay measures as plain lines (same wording as the hospital page)
  const q = (D.qrp||{})[ccn] || {}, plain = qrpPlain(q.dtc_cmp), out = [];
  const back = homeQM(ccn,"521"), er = homeQM(ccn,"522"), riB = riLast("521"), riE = riLast("522");
  const line = (k, v, note) => h("div",null, h("span",{class:"ps-k",text:k}), " ", h("span",{text:v}), note ? [" ", h("span",{class:"ps-nw",text:note})] : null);
  out.push(q.dtc != null ? line("Returned home:", fmt(q.dtc,1) + "%", plain ? "(" + plain + ")" : null)
    : line("Returned home:", plain ? plain[0].toUpperCase() + plain.slice(1) : "Not reported"));
  out.push(line("Back to the hospital:", back != null ? fmt(back,1) + "%" : "Not reported", back != null && riB ? "(RI average " + fmt(riB[1],1) + "%)" : null));
  out.push(line("ER visits:", er != null ? fmt(er,1) + "%" : "Not reported", er != null && riE ? "(RI average " + fmt(riE[1],1) + "%)" : null));
  return out;
}

// one home
function homeSheet(ccn, level){ level = level || 0; return root => {
  const f = byCCN[ccn], x = f.x || {}, st = STATS[ccn] || {};
  const li = f.status === "Open" ? LI : M.indexOf(f.last_month);
  const kv = (k, v) => v == null || v === "" ? null : [h("dt",{text:k}), h("dd",{text:v})];
  root.append(h("h1",{text:f.name}),
    h("p",{class:"ps-meta"}, h("span",{text:[f.address, f.city ? f.city + ", RI " + (f.zip||"") : ""].filter(Boolean).join(", ")}),
      f.phone ? [" \u00B7 ", h("span",{class:"ps-nw",text:phone(f.phone)})] : null));
  if (x.not_in_cms){
    root.append(h("p",{text:"This home is licensed by the Rhode Island Department of Health (RIDOH) but is not certified by Medicare or Medicaid, so CMS publishes no ratings, staffing, or inspection data for it. RIDOH's inspection reports for it are summarized on our website."}),
      null);
    return;
  }
  const sffNow = ser(ccn,"sff")[LI], abuseNow = ser(ccn,"abuse")[LI], pbj = pbjInfo(ccn);
  const newOp = recentOwnerChange(ccn);
  const [hp] = lastVal(ser(ccn,"hprd")), [riH] = lastVal(riAvg("hprd")), [tv] = lastVal(ser(ccn,"turnover")), [riT] = lastVal(riAvg("turnover"));
  const pending = (((SALES && SALES.homes) || {})[ccn] || []).filter(e => e.pending);
  root.append(
    h("div",{class:"ps-two"},
      h("div",null, h("h2",{text:"Ratings and staffing"}),
    h("dl",{class:"ps-kv"},
      [h("dt",{text:"Star ratings"}), h("dd",null,
        [["Overall","overall"],["Inspections","health"],["Staffing","staffing"],["Quality","qm"]].map(([t,k], i) => { const r = at(ccn,k,li);
          return [i ? " \u00B7 " : null, h("span",{text:t}), " ", h("strong",{text: r == null ? "–" : String(r)})]; }),
        " ", h("span",{class:"ps-nw",text:"(out of 5 stars)"}))],
      hp != null ? [h("dt",{text:"Nursing staff hours per resident per day"}), h("dd",null, h("span",{text:fmt(hp)}), riH != null ? [" ", h("span",{class:"ps-nw",text:"(RI average " + fmt(riH) + ")"})] : null)] : null,
      tv != null ? [h("dt",{text:"Nursing staff turnover"}), h("dd",null, h("span",{text:fmt(tv,1) + "%"}), riT != null ? [" ", h("span",{class:"ps-nw",text:"(RI average " + fmt(riT,1) + "%)"})] : null)] : null,
      kv("Owner group", x.owner_group),
      pending.length ? kv("Sale", "Pending sale to " + (pending[0].buyer || "a new owner")) : null)),
      h("div",null, h("h2",{text:"Short stays for rehab"}), h("div",{class:"ps-lines"}, rehabLines(ccn)))),
    h("h2",{text:"Things to know"}),
    h("ul",null, thingsToKnow(f, ccn, at(ccn,"overall",li), st, sffNow, abuseNow, pbj, newOp).slice(0, level >= 4 ? 3 : 5).map(t => h("li",{text:t}))));

  // harm citations in the past 3 years, newest first, with ABC-RI's plain-language summary when there is one
  const harms = (D.citations[ccn]||[]).filter(r => r[0] >= CUT3 && r[5]==="H" && r[7] && "GHIJKL".includes(r[2])).sort((a,b) => a[0] < b[0] ? 1 : -1);
  root.append(h("h2",{text:"Harm citations in the past 3 years"}),
    h("div",{class:"ps-lines"},
      h("div",null, h("span",{class:"ps-k",text:"Harm citations:"}), " ", h("span",{text:String(st.harm3||0)}), " ", h("span",{text:riCompare("harm3", st.harm3||0)})),
      h("div",null, h("span",{class:"ps-k",text:"Immediate jeopardy:"}), " ", h("span",{text:String(st.ij3||0)}), " ", h("span",{text:riCompare("ij3", st.ij3||0)})),
      h("div",null, h("span",{class:"ps-k",text:"Fines:"}), " ", h("span",{text:money(st.fines3||0)}))));
  if (harms.length){
    const nSum = [2,1,1,0,0][level];
    if (nSum) root.append(h("ul",{class:"ps-harms"}, harms.slice(0,nSum).map(r => {
      const hs = harmSummary(ccn, r);
      return h("li",null, h("strong",{text:dlabel(r[0])}), " ", h("span",{text:"JKL".includes(r[2]) ? "(immediate jeopardy)" : "(harm)"}), " ",
        h("span",{text: hs || (D.tags[r[1]]||["",""])[1] || (D.tags[r[1]]||[""])[0]}));
    })));
    if (harms.length > nSum) root.append(h("p",{text:`To read all ${harms.length}, scan the code at the top of this page or go to snfdashboard.abc-ri.org/#f-${ccn}.`}));
  }

  // questions built from this home's own record
  // most important first; one question per repeat problem (the website lists them all); at most five
  const qs = [];
  const ij = harms.find(r => "JKL".includes(r[2]));
  if (ij) qs.push(`Inspectors found immediate jeopardy here on ${dlabel(ij[0])}. What did the home change afterward?`);
  (REPEATS[ccn]||[]).forEach(rp => qs.push(rp.c.ask[0]));
  const sr = at(ccn,"staffing",li);
  if (sr != null && sr <= 2) qs.push("How many residents does each nurse and nursing assistant care for, on day, evening, and night shifts?");
  if (tv != null && riT != null && tv > riT) qs.push("How long have the director of nursing and the administrator worked here?");
  qs.push("May I see the home's most recent inspection report?");
  root.append(h("h2",{text:"Questions to ask, from this home's record"}), h("ul",null, qs.slice(0, level >= 4 ? 2 : level >= 2 ? 3 : 5).map(q => h("li",{text:q}))));
};}

// the compare view, up to 3 homes side by side
function compareSheet(homes){ return root => {
  const st = f => STATS[f.ccn] || {};
  const val = (k, dp, unit) => f => { const v = lastVal(ser(f.ccn,k))[0]; return v==null ? "–" : fmt(v,dp) + (unit||""); };
  const row = (label, cell) => h("tr",null, h("th",{scope:"row",text:label}), homes.map(f => { const v = cell(f); return typeof v === "string" ? h("td",{text:v}) : h("td",null,v); }));
  root.append(h("h1",{text:"Comparing nursing homes"}),
    h("p",{class:"ps-meta",text:zeroLine()}),

    h("table",{class:"ps-tbl"},
      h("thead",null, h("tr",null, h("td"), homes.map(f => h("th",{scope:"col",text:f.name})))),
      h("tbody",null,
        row("Town", f => f.place || f.town || f.city || ""),
        row("Phone", f => f.phone ? phone(f.phone) : "–"),
        row("Overall", f => starsTxt(at(f.ccn,"overall",LI))),
        row("Inspections", f => starsTxt(at(f.ccn,"health",LI))),
        row("Staffing", f => starsTxt(at(f.ccn,"staffing",LI))),
        row("Quality", f => starsTxt(at(f.ccn,"qm",LI))),
        row("Nurse hrs/res/day", val("hprd",2)),
        row("Turnover", val("turnover",1,"%")),
        row("Harm citations (3 yrs)", f => st(f).harm3==null ? "–" : String(st(f).harm3)),
        row("Immediate jeopardy (3 yrs)", f => st(f).ij3==null ? "–" : String(st(f).ij3)),
        row("Fines (3 yrs)", f => st(f).fines3==null ? "–" : money(st(f).fines3)),
        row("Repeat problems (3+ inspections)", f => (REPEATS[f.ccn]||[]).length ? h("div",null, REPEATS[f.ccn].map((x,i) => [i ? h("br") : null, h("span",{text:x.c.label})])) : "–"),
        row("Owner group", f => (f.x||{}).owner_group || "–"),
        row("Beds", f => f.beds==null ? "–" : String(Math.round(f.beds))))),
    h("div",{class:"ps-qrs"}, homes.map(f => psQR(SITE_URL + "#f-" + f.ccn, f.name))));
};}

// the Leaving the hospital list for one part of the state
function rehabSheet(reg, list, showAll){ return root => {
  root.append(h("h1",{text:"Leaving the hospital for rehab"}),
    h("h2",{text:reg.n}),
    h("p",{class:"ps-meta",text:reg.towns}),
    h("p",{class:"ps-meta",text: showAll ? "All nursing homes in this part of the state, highest rated first." : "Nursing homes rated 4 or 5 stars overall by Medicare, highest rated first."}),
    h("p",{class:"ps-meta",text:zeroLine()}),
    ...list.map(f => { const st = STATS[f.ccn] || {}, pend = (((SALES && SALES.homes) || {})[f.ccn] || []).some(e => e.pending), sff = ser(f.ccn,"sff")[LI];
      return h("div",{class:"ps-home"},
        h("div",null, h("strong",{text:f.name})),
        h("div",null, h("span",{text:f.town || f.city}), f.phone ? [" · ", h("span",{text:phone(f.phone)})] : null),
        h("div",null, h("span",{class:"ps-k",text:"Overall rating:"}), " ", h("span",{text:starsTxt(at(f.ccn,"overall",LI))}), " · ",
          h("span",{class:"ps-k",text:"Staffing rating:"}), " ", h("span",{text:starsTxt(at(f.ccn,"staffing",LI))})),
        rehabLines(f.ccn),
        h("div",null, h("span",{class:"ps-k",text:"Harm citations (3 yrs)"}), " ", h("span",{text:String(st.harm3||0)}), " · ",
          h("span",{class:"ps-k",text:"Immediate jeopardy (3 yrs)"}), " ", h("span",{text:String(st.ij3||0)})),
        (sff || pend) ? h("div",null, sff === "SFF" ? h("span",{text:"Special Focus Facility"}) : sff ? h("span",{text:"Special Focus Facility candidate"}) : null,
          sff && pend ? " · " : null, pend ? h("span",{text:"Sale pending"}) : null) : null); }),
    h("h2",{text:"Your rights when you choose"}), rehabRights(),
    h("h2",{text:"Tips for the move"}), rehabTips(),
    h("p",{class:"ps-src",text:"Online, this list also explains who pays for rehab and what to ask the nursing home."}));
};}

// "Which kind of care?": text from the visit checklist and the two sites' "learn more" boxes, in one place.
function viewCare(){
  const P = (t)=>h("p",{text:t});
  const ext = (href, text)=>h("a",{href, target:"_blank", rel:"noopener", text});
  app.append(h("section",{class:"care",style:"max-width:1000px"},
    h("h1",{text:"Nursing home or assisted living: which kind of care?"}),
    h("p",{class:"lede",text:"Long-term care for adults in Rhode Island generally falls into three categories: skilled nursing facilities (nursing homes), assisted living residences (also called ALRs or ALFs), and supportive residences for people with developmental disabilities or other special needs. Our sites cover the first two. This page explains the difference, who pays, and what the public data can and can't tell you."}),
    h("p",{class:"care-jump"}, h("span",{text:"Also on this page:"}), " ", h("a",{href:"#costs",text:"What care costs, and paying with Medicaid"})),
    h("h2",{text:"Who each one fits"}),
    h("div",{class:"grid g2"},
      h("div",{class:"card"},
        h("h3",{text:"Nursing homes"}),
        P("Nursing homes fit people who need most kinds of nursing care, or who can't move in and out of bed without help from two or more staff members."),
        P("They are inspected annually and when RIDOH receives complaints or incident reports. The state Department of Health (RIDOH) inspects them for the federal Centers for Medicare & Medicaid Services (CMS), which rates each home from 1 to 5 stars."),
        h("p",null, h("a",{href:"#home",text:"Look up a nursing home"}))),
      h("div",{class:"card"},
        h("h3",{text:"Assisted living residences"}),
        P("Assisted living residences fit people who may need help with daily activities like bathing and dressing, or with managing medications (including insulin). They also provide housekeeping, laundry, transportation, activities, and meals."),
        P("Some have a special license for a secure dementia care (“memory care”) unit. Some hold a “limited health services” license, which allows them to provide certain kinds of nursing care beyond typical assisted living: stage I and II pressure ulcer prevention and treatment; simple wound care, including postoperative suture care/removal and stasis ulcer care; ostomy care for residents with an established stoma; and urinary catheter care. Our assisted living site shows whether each residence has a dementia care unit or limited health services."),
        P("They are regulated only by the state (RIDOH), not by CMS, so they don't get star ratings. They are inspected every two years and when RIDOH receives complaints or incident reports."),
        h("p",null, ext("https://alinspections.abc-ri.org/","Look up an assisted living residence")))),
    h("h2",{text:"Who pays"}),
    h("div",{class:"grid g2"},
      h("div",{class:"card"},
        h("h3",{text:"Nursing homes"}),
        h("p",null, h("span",{text:"Medicare pays for a short stay for skilled nursing care or rehab after at least 3 days in a row as a hospital inpatient. It covers up to 100 days, and after day 20 the resident pays a daily share."}), " ", ext("https://www.medicare.gov/coverage/skilled-nursing-facility-care","Medicare's rules"), " · ", h("a",{href:"#hospital",text:"Leaving the hospital for rehab"})),
        h("p",null, h("span",{text:"Medicare does not pay for long-term care. For a long stay, residents pay privately or, if they qualify, through Medicaid."}), " ", ext("https://www.medicare.gov/coverage/long-term-care","Medicare's explanation"), " · ", h("a",{href:"#costs",text:"What care costs"}))),
      h("div",{class:"card"},
        h("h3",{text:"Assisted living residences"}),
        P("Medicare does not pay for assisted living. Most residences are private pay only, but some take part in state waiver programs that let residents pay through Medicaid or SSI. Some residences that accept Medicaid require residents to pay privately for 2 to 3 years before they can switch to Medicaid. Policies differ, so call each residence and ask. Our assisted living site shows which residences accept Medicaid."))),
    // Costs: CareScout's 2025 Cost of Care Survey for Rhode Island (medians; press release of March 2, 2026),
    // The POINT (oha.ri.gov/get-help), and the RI Bar Association's Lawyer Referral Service (ribar.com staff
    // contacts page, which lists its Referral Service for the Elderly under the same number). Checked November 9, 2026.
    h("h2",{id:"costs",text:"What care costs, and paying with Medicaid"}),
    h("div",{class:"grid g2"},
     h("div",{class:"card"},
      h("h3",{text:"What care costs"}),
      P("Typical costs in Rhode Island in 2025:"),
      h("ul",null,
        h("li",{text:"Nursing home, shared room: $145,270 a year (about $12,100 a month)"}),
        h("li",{text:"Nursing home, private room: $160,600 a year (about $13,400 a month)"}),
        h("li",{text:"Assisted living, one-bedroom: $93,366 a year (about $7,800 a month)"})),
      h("p",{class:"small"}, h("span",{text:"These are medians: half of places charge more and half charge less. Source:"}), " ",
        ext("https://www.businesswire.com/news/home/20260302310682/en/CareScout-Releases-2025-Cost-of-Care-Data-for-Rhode-Island","CareScout Cost of Care Survey, 2025"))),
     h("div",{class:"card"},
      h("h3",{text:"Paying with Medicaid"}),
      P("Medicaid can pay for long-term nursing home care, and for assisted living at residences that take part in the state's programs, for people whose income and savings are low enough to qualify. Many people pay privately until their savings are spent down, and then apply."),
      h("p",null, h("strong",{text:"Get free help."}), " ",
        h("span",{text:"The POINT, Rhode\u00A0Island's aging and disability resource center, can help you understand your options and apply for Medicaid and other programs. Call"}), " ",
        h("a",{href:"tel:+14014624444",text:"401-462-4444"}), "."),
      h("p",null, h("strong",{text:"Talk with an elder law attorney early."}), " ",
        h("span",{text:"Before you start spending savings on care, an elder law attorney can explain Medicaid's rules on income, savings, and gifts, and help you plan. Some mistakes can delay Medicaid coverage. The Rhode\u00A0Island Bar Association's lawyer referral service can help you find one:"}), " ",
        h("a",{href:"tel:+14014217799",text:"401-421-7799"}), "."))),
    h("h2",{text:"What the data can tell you"}),
    h("div",{class:"grid g2"},
      h("div",{class:"card"},
        h("h3",{text:"Reading nursing home data"}),
        h("ul",null,
          h("li",null, h("strong",{text:"Inspections."}), " ", h("span",{text:"Inspectors cite problems on a scale of A to L for how widespread and how harmful they were. G to I means actual harm. J, K, and L are “immediate jeopardy,” the most serious. Look for fewer and less severe citations, and fewer substantiated complaints."})),
          h("li",null, h("strong",{text:"Star ratings."}), " ", h("span",{text:"Medicare gives each home 1 to 5 stars overall, plus separate stars for inspections, staffing, and quality measures. They're complicated and imperfect, but a good place to start. Many problems go uncited."})),
          h("li",null, h("strong",{text:"Staffing."}), " ", h("span",{text:"Look at total nursing hours per resident per day (nurses and nursing assistants combined). Higher means more hands on direct care. Residents with higher needs require more."})),
          h("li",null, h("strong",{text:"Turnover."}), " ", h("span",{text:"The share of nursing staff who leave each year. Lower turnover means more consistent care and usually happier staff."})),
          h("li",null, h("strong",{text:"Ownership."}), " ", ext("https://doi.org/10.1136/bmj.b2732","A review of 82 studies"), " ", h("span",{text:"found that, on average, nonprofit nursing homes gave better care than for-profit homes."}))
        )),
      h("div",{class:"card"},
        h("h3",{text:"Reading assisted living data"}),
        h("ul",null,
          h("li",null, h("strong",{text:"Inspections."}), " ", h("span",{text:"RIDOH inspects each residence every two years, and more often when it receives a complaint. There is no scale of severity, the rules are fewer, and although RIDOH has the legal authority to fine assisted living residences, representatives have said its policy is not to use it. Look for fewer problems, fewer complaint investigations, and less severe findings."})),
          h("li",null, h("strong",{text:"No star ratings."}), " ", h("span",{text:"Assisted living is regulated by the state only, not by Medicare. The inspection reports are the only data available."})),
          h("li",null, h("strong",{text:"Staffing."}), " ", h("span",{text:"RIDOH does not track staffing ratios or turnover. The law requires only “sufficient” staff to meet residents' needs. Ask for the numbers yourself."})),
          h("li",null, h("strong",{text:"Bottom line."}), " ", h("span",{text:"Use the inspection data as a starting point, then spend as much time as you can visiting and asking around."}))
        ))),
    h("h2",{text:"Before you decide"}),
    P("Choosing a residence for yourself or someone you care for is never easy. Visit more than once, at different times of day and on weekends. Talk with residents and families, and ask friends about their own experiences. Then check the public data."),
    h("p",null, h("span",{text:"Bring our visit checklist with you:"}), " ", ext("visit-checklist.pdf","Visit checklist (PDF)"), " · ", ext("visit-checklist-large-print.pdf","Large print (PDF)")),
    ombudsBox()
  ));
}

function viewPrivacy(){
  const P = (t)=>h("p",{text:t});
  app.append(h("section",{class:"care",style:"max-width:800px"},
    h("h1",{text:"About this information and your privacy"}),
    h("p",{class:"lede",text:"This page covers snfdashboard.abc-ri.org, snfsales.abc-ri.org, and alinspections.abc-ri.org. It does not cover www.abc-ri.org."}),
    h("p",{class:"small",text:"Last updated November 27, 2026."}),
    h("h2",{text:"Who we are"}),
    P("These sites are published by Advocates for Better Care in Rhode\u00A0Island (ABC-RI), an independent advocacy organization run by volunteers. ABC-RI takes no money from any facility or owner listed here. We also testify on legislation and submit public comments on nursing home sales. The sites are not produced, reviewed, or endorsed by CMS, the Rhode\u00A0Island Department of Health (RIDOH), or any state agency."),
    h("h2",{text:"Where the information comes from"}),
    P("Inspection reports, ratings, staffing, fines, and cost reports come from CMS and RIDOH. Some facts come from other sources, including Brown University's LTCFocus, a listing compiled by the Alliance for Better Long Term Care, buyers' own applications to the state, and ABC-RI's research. Each source is named where it is used, and each site shows the date its data was last updated. Any of these sources can be late, incomplete, or wrong, and we can make mistakes too."),
    h("h2",{text:"What is ABC-RI's own work"}),
    P("The plain-language summaries are our own paraphrasing, and paraphrasing can introduce errors. If a summary conflicts with the report it summarizes, the report governs."),
    P("The ratings, owner groups, averages, and comparisons on these sites are ABC-RI's own analysis and opinion, based on the reports and data we cite. That includes the \"most serious,\" \"serious,\" and \"minor\" ratings, counting a Special Focus Facility as zero stars, and the comparisons of homes before and after a sale. Each site explains how we made them."),
    h("h2",{text:"This is not advice"}),
    P("These sites are a starting point if you or someone you care for is choosing a long-term care facility. They are not medical, legal, or financial advice. A facility can change quickly, for better or worse. Visit, ask questions, and confirm current services, costs, and ways to pay with the facility before you decide."),
    h("h2",{text:"No guarantee"}),
    P("We work hard to get this right, but we cannot promise that everything here is complete, current, or free of errors."),
    h("h2",{text:"Corrections"}),
    h("p",null, h("span",{text:"If you think something is wrong, email"}), " ", h("a",{href:"mailto:corrections@abc-ri.org",text:"corrections@abc-ri.org"}), ". ", h("span",{text:"Facilities and owners are welcome to write to us too. We read correction requests and fix errors we can confirm against the original report."})),
    h("h2",{text:"Using our work"}),
    P("You are welcome to link to, quote, and cite these sites, and to use the downloads for research, reporting, and advocacy. Please credit ABC-RI and the original source named with each download. Please do not present changed versions as ABC-RI's work, or suggest that ABC-RI endorses your use."),
    h("h2",{text:"Links to other sites"}),
    P("Many report links open on Google Drive, where RIDOH posts its reports. Opening one takes you to Google, under Google's privacy policy. Other links go to government, facility, research, and news sites, and to copies of state documents we saved on the Internet Archive. We do not control those sites."),
    h("h2",{text:"Your privacy"}),
    P("There are no accounts or ads. We do not sell information about visitors, and we do not collect names, emails, or anything else that identifies you, unless you email us, in which case we use your email only to reply. Nothing you type into a search or ZIP code box is sent to us."),
    h("ul",{class:"why-list"},
      h("li",{text:"We count visits, and which pages and homes are opened, with GoatCounter and, on each site's main page, Cloudflare Web Analytics. Neither uses cookies."}),
      h("li",{text:"If you sort by distance from \"My location\" or a ZIP code, the distance is worked out in your own browser. If you then open the map, OpenStreetMap receives requests for the map area around you."}),
      h("li",{text:"Your language, sorting, and filters (such as town or region) are saved in your own browser. Clearing your browser's site data removes them."}),
      h("li",{text:"The sites are hosted by GitHub, maps come from OpenStreetMap, and fonts come from Google. Like the two counters, each of these services sees the IP address of your device, as any website does."})),
    h("h2",{text:"Changes to this page"}),
    P("We may update this page and will change the date above when we do."),
    h("p",null, h("a",{href:"#home",text:"Look up a nursing home"}))));
}

function footer(){
  app.append(h("footer",null,
    h("p",null, h("strong",null, h("a",{href:"https://www.abc-ri.org/"}, "Advocates for Better Care ", h("span",{style:"white-space:nowrap",text:"in Rhode Island (ABC-RI)"}))), " ", h("span",{text:"is an independent advocacy organization dedicated to protecting the rights and improving the care of long-term care residents in\u00A0Rhode\u00A0Island."})),
    h("p",null, h("span",{text:"Our public data sites:"}), " ", h("strong",{text:"Nursing home dashboard (this site)"}), " \u00B7 ", h("a",{href:"https://snfsales.abc-ri.org/",text:"Nursing home sales"}), " \u00B7 ", h("a",{href:"https://alinspections.abc-ri.org/",text:"Assisted living inspections"}), " \u00B7 ", h("a",{href:"#care",text:"Nursing home vs assisted living"})),
    h("p",{text:"This page is published by ABC-RI. It is not produced, reviewed, or endorsed by CMS, the Rhode Island Department of Health (RIDOH), or any state agency, and it is not a substitute for their records."}),
    h("p",{text:"Every inspection summary on this site is drawn from the inspection reports CMS publicly posts for Rhode Island nursing homes or, for the few homes CMS doesn't cover, from RIDOH's own reports. The plain-language summaries are our own paraphrasing, written to be easier to read than the original regulatory language. They are not verbatim, and paraphrasing can introduce errors. The linked report for each entry is the official record; if anything here conflicts with that report, the report governs."}),
    h("p",null, h("span",{text:"After a citation, a nursing home must send RIDOH a plan of correction, and RIDOH must approve it. The plans we have read commonly list staff retraining and record audits. Our summaries cover what inspectors found, not the plan. The plan is what the nursing home says it will do. It is not an inspector's finding that the problem was fixed. CMS's copy of the report leaves the plan out. To read it, look up the home on"}), " ", h("a",{href:"https://health.ri.gov/find/licensees/index.php",target:"_blank",rel:"noopener",text:"RIDOH's Find Licenses page"}), h("span",{text:", open its inspection or complaint reports, and choose the file with \"POC\" in its name. The plan is in the right-hand column."})),
    h("p",{text:`Ratings, staffing, inspections, fines, and ownership come from the CMS Care Compare nursing home files, monthly releases January 2019 to ${D.meta.latest_label}. Owner groups, union, dementia, Medicaid, and spending figures are added by ABC-RI from the sources named on each home's page. Updated ${D.meta.built}.`}),
    h("p",null, "Spotted an error? Email ", h("strong",{text:"corrections@abc-ri.org"}), "."),
    h("p",null, h("a",{href:"#privacy",text:"About this information and your privacy"}))));
}

// The view to show. A home's own page (/home/CCN/, written by pipeline/scripts/home_pages.py) sets START_HASH
// to that home and START_TITLE to its own title.
function curHash(){ return location.hash || window.START_HASH || "#home"; }
function route(){
  document.documentElement.classList.remove("ps-on");
  const hsh = curHash().slice(1);
  app.textContent = "";
  app.classList.toggle("fac", hsh.startsWith("f-"));
  ["home","harms","patterns","owners","about","explore","hospital","care"].forEach(t => { const on = hsh===t || (t==="hospital" && hsh.startsWith("hospital=")) || (t==="care" && hsh==="costs") || (t==="home" && (hsh===""||hsh==="list")), a = document.getElementById("tab-"+t); a.classList.toggle("on", on); if (on) a.setAttribute("aria-current","page"); else a.removeAttribute("aria-current"); });
  if (hsh.startsWith("f-")) viewFacility(hsh.slice(2));
  else if (hsh==="harms") viewHarms();
  else if (hsh==="patterns") viewPatterns();
  else if (hsh==="owners") viewOwners();
  else if (hsh==="about") viewAbout();
  else if (hsh==="staffing") viewStaffing();
  else if (hsh==="care" || hsh==="costs") viewCare();
  else if (hsh==="privacy") viewPrivacy();
  else if (hsh==="ltcfocus") viewLtcfocus();
  else if (hsh==="explore") viewExplore();
  else if (hsh==="hospital" || hsh.startsWith("hospital=")) viewHospital(hsh.slice(9));
  else viewHome();
  footer();
  if (hsh === "costs") { const c = document.getElementById("costs"); if (c) c.scrollIntoView(); }
  else if (restoreY != null){ const y = restoreY; restoreY = null; window.scrollTo(0, y); requestAnimationFrame(() => window.scrollTo(0, y)); }
  else if (hsh !== "list") window.scrollTo(0,0);
  const f = hsh.startsWith("f-") && byCCN[hsh.slice(2)];
  // A home's own page keeps its own title (it was written for search results).
  document.title = (window.START_TITLE && "#" + hsh === window.START_HASH) ? window.START_TITLE : f ? f.name + " · Rhode Island Nursing Homes" : (hsh==="care" || hsh==="costs") ? "Nursing home vs assisted living · Rhode Island Nursing Homes" : hsh==="privacy" ? "About this information and your privacy · Rhode Island Nursing Homes" : hsh==="ltcfocus" ? "About the LTCFocus figures · Rhode Island Nursing Homes" : hsh==="explore" ? "Explore the LTCFocus data · Rhode Island Nursing Homes" : hsh==="staffing" ? "Staffing and quality · Rhode Island Nursing Homes" : hsh.startsWith("hospital") ? "Leaving the hospital · Rhode Island Nursing Homes" : (hsh==="home" || hsh==="" || hsh==="list") ? "Rhode Island nursing homes: ratings, staffing, inspections, and owners" : "Rhode Island Nursing Homes";
  if (f) gcEvent(f.name);
}
// GoatCounter visitor counts. The page view is counted when count.js loads; opening a home is
// counted as an event named home/<name>, the same way the sales and assisted living sites do it.
// count.js loads after this script, so a home opened from a shared link waits for it (up to 10 seconds).
function gcEvent(n, tries){
  try {
    const g = window.goatcounter;
    if (g && g.count) g.count({path: "home/" + n, title: n, event: true});
    else if ((tries||0) < 20) setTimeout(() => gcEvent(n, (tries||0) + 1), 500);
  } catch (e) {}
}
// Back and Forward return to where you were on the page (for example, your place in the list of homes).
// The scroll position is saved into each history entry as you scroll and just before you follow a link.
let restoreY = null, saveT = 0;
try { history.scrollRestoration = "manual"; } catch (e) {}
const saveY = () => { try { history.replaceState(Object.assign({}, history.state || {}, {y: Math.round(window.scrollY)}), ""); } catch (e) {} };
window.addEventListener("scroll", () => { clearTimeout(saveT); saveT = setTimeout(saveY, 150); }, {passive:true});
document.addEventListener("click", saveY, true);
window.addEventListener("popstate", e => { restoreY = e.state && typeof e.state.y === "number" ? e.state.y : null; });
// On a home's own page (/home/CCN/), any other view or home opens on the main site.
window.addEventListener("hashchange", () => {
  if (window.START_HASH && location.hash && location.hash !== window.START_HASH) { location.replace("/" + location.hash); return; }
  route();
});
if (window.START_HASH) {
  // Coming Back to a home's page returns to where the visitor was.
  if (history.state && typeof history.state.y === "number") restoreY = history.state.y;
  // Someone who has already started reading the page's own text (tapped, scrolled, or typed while the data
  // loaded) keeps it, so it doesn't change under them. Its "full record" links then show the full record here.
  else if (window.START_ENGAGED || (document.activeElement && document.activeElement !== document.body)) {
    app.addEventListener("click", e => {
      const a = e.target.closest && e.target.closest("a[data-full]");
      if (a && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) { e.preventDefault(); route(); }
    });
    return;
  }
  // If anything goes wrong while drawing the full record, put the page's own text back.
  const plain = Array.from(app.childNodes);
  try { route(); } catch (e) { app.classList.remove("fac"); app.replaceChildren(...plain); throw e; }
  return;
}
route();
})();
