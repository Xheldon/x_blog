/* 旅行记录详情页交互：Day 切换、Leaflet 地图联动、票根底部弹层、照片灯箱、
   移动端时间轴滚动驱动地图。内容全部由服务端渲染，本脚本只做状态切换；
   Leaflet（CDN）不可用时页面仍可正常阅读，仅地图为空。 */
(function () {
  'use strict';
  var root = document.getElementById('trip');
  var dataEl = document.getElementById('trip-data');
  if (!root || !dataEl) return;

  var data;
  try {
    data = JSON.parse(dataEl.textContent);
  } catch (e) {
    return;
  }
  var TILE = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';
  var MOBILE = window.matchMedia('(max-width: 899px)');
  var views = root.querySelectorAll('.trip-view');
  var mapLabel = document.getElementById('trip-map-label');
  var mapCaption = document.getElementById('trip-map-caption');
  var mapWrap = root.querySelector('.trip-mapwrap');
  var state = { view: '0', sel: null };
  var map = null;
  var layer = null;
  var selectionLayer = null;
  var scrollT;
  var followScroll = true;

  function $all(sel, ctx) {
    return Array.prototype.slice.call((ctx || root).querySelectorAll(sel));
  }
  function dayOf(v) {
    return data.days[Number(v)] || null;
  }
  function activeView() {
    return root.querySelector('.trip-view[data-view="' + state.view + '"]');
  }

  // ---------- 地图 ----------
  function numIcon(n, active) {
    var width = Math.max(24, String(n).length * 7 + 10);
    return window.L.divIcon({
      className: '',
      iconSize: [width, 24],
      iconAnchor: [width / 2, 12],
      html: '<div class="trip-marker' + (active ? ' is-active' : '') + '">' + n + '</div>',
    });
  }
  function popupContent(nodes) {
    var content = document.createElement('div');
    nodes.forEach(function (n) {
      var entry = document.createElement('div');
      var title = document.createElement('b');
      title.textContent = n.n + ' · ' + [n.t, n.title].filter(Boolean).join(' ');
      entry.appendChild(title);
      [n.map.display, n.map.note, n.desc, n.cost].forEach(function (text) {
        if (!text || text === n.title) return;
        var line = document.createElement('div');
        line.textContent = text;
        entry.appendChild(line);
      });
      content.appendChild(entry);
    });
    return content;
  }
  function syncMap() {
    if (!map) return;
    layer.clearLayers();
    selectionLayer.clearLayers();
    var L = window.L;
    if (state.view === 'all') {
      var pts = data.cities.map(function (c) {
        return [c.lat, c.lng];
      });
      data.cities.forEach(function (c, i) {
        L.marker([c.lat, c.lng], { icon: numIcon(i + 1) })
          .bindTooltip(c.name, { permanent: true, direction: 'right', offset: [14, 0] })
          .addTo(layer);
      });
      if (pts.length > 1) {
        L.polyline(data.loop ? pts.concat([pts[0]]) : pts, { color: '#0085a1', weight: 2, dashArray: '6 6' }).addTo(layer);
      }
      if (pts.length) map.fitBounds(pts, { padding: [50, 50], animate: false });
      return;
    }
    var day = dayOf(state.view);
    if (!day) return;
    var dpts = [];
    var bounds = [];
    var groups = new Map();
    day.nodes.forEach(function (n) {
      if (!n.map) return;
      var points = n.map.points;
      bounds.push.apply(bounds, points);
      if (n.map.kind !== 'range') dpts.push.apply(dpts, points);
      // 路段的编号放在目的地。沿途消费只标两端，共用地点的条目合并显示编号。
      var pins = n.map.kind === 'range' ? points : points.slice(-1);
      pins.forEach(function (point) {
        var key = point.join(',');
        if (!groups.has(key)) groups.set(key, { point: point, nodes: [] });
        var nodes = groups.get(key).nodes;
        if (nodes.indexOf(n) === -1) nodes.push(n);
      });
    });
    groups.forEach(function (g) {
      var numbers = g.nodes.map(function (n) { return n.n; }).join('·');
      L.marker(g.point, { icon: numIcon(numbers), title: numbers })
        .bindPopup(function () { return popupContent(g.nodes); }, { offset: [0, -6], maxHeight: 190 })
        .addTo(layer);
    });
    if (dpts.length > 1) L.polyline(dpts, { color: '#111', weight: 2, opacity: 0.55, dashArray: '1 7', interactive: false }).addTo(layer);
    if (bounds.length) map.fitBounds(bounds, { padding: [46, 46], maxZoom: 14, animate: false });
    if (state.sel != null) focusNode(state.sel, true);
  }
  function focusNode(idx, pan) {
    var day = dayOf(state.view);
    var n = day && day.nodes[idx];
    if (!map || !n || !n.map) return;
    var loc = n.map;
    var points = loc.points;
    var end = points[points.length - 1];
    var L = window.L;
    selectionLayer.clearLayers();
    map.closePopup();
    var caption = [loc.display || n.title, loc.note].filter(Boolean).join(' · ');
    if (mapCaption) mapCaption.textContent = n.n + ' · ' + caption;
    if (mapLabel) mapLabel.textContent = day.label + ' · ' + n.n + ' · ' + (loc.display || n.title);
    if (points.length > 1) {
      L.polyline(points, { color: '#0085a1', weight: 3, dashArray: '6 6', interactive: false }).addTo(selectionLayer);
      if (loc.kind === 'route') {
        points.slice(0, -1).forEach(function (p, i) {
          if (p[0] === end[0] && p[1] === end[1]) return;
          L.marker(p, { icon: numIcon(i === 0 ? data.ui.startPin : data.ui.viaPin, true), zIndexOffset: 950, interactive: false, keyboard: false }).addTo(selectionLayer);
        });
      }
      map.fitBounds(points, { paddingTopLeft: [36, 46], paddingBottomRight: [36, 48], maxZoom: 16, animate: false });
    } else {
      map.setView(end, Math.max(map.getZoom(), pan ? 13 : 15), { animate: false });
    }
    (loc.kind === 'range' ? points : [end]).forEach(function (p) {
      var marker = L.marker(p, { icon: numIcon(n.n, true), zIndexOffset: 1000, title: n.title })
        .bindPopup(function () { return popupContent([n]); }, { offset: [0, -6], maxHeight: 155 })
        .addTo(selectionLayer);
      if (!pan && points.length === 1) marker.openPopup();
    });
  }
  function initMap() {
    var L = window.L;
    var el = document.getElementById('trip-map');
    if (!L || !el) return;
    if (el.clientWidth < 50 || el.clientHeight < 50) {
      setTimeout(initMap, 150);
      return;
    }
    map = L.map(el, {
      zoomControl: !MOBILE.matches,
      scrollWheelZoom: false,
      attributionControl: false,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
    });
    map.setView([30, 128], 4);
    L.tileLayer(TILE, { maxZoom: 16 }).addTo(map);
    layer = L.layerGroup().addTo(map);
    selectionLayer = L.layerGroup().addTo(map);
    syncMap();
    var t;
    window.addEventListener('resize', function () {
      clearTimeout(t);
      t = setTimeout(function () {
        map.invalidateSize();
        syncMap();
      }, 200);
    });
  }

  // ---------- 视图切换 ----------
  function setView(v, opts) {
    opts = opts || {};
    v = String(v);
    if (v !== 'all' && !dayOf(v)) v = '0';
    state.view = v;
    state.sel = null;
    Array.prototype.forEach.call(views, function (el) {
      el.classList.toggle('is-active', el.getAttribute('data-view') === v);
    });
    $all('.trip-tab, .trip-pill').forEach(function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-day') === v);
    });
    var day = dayOf(v);
    var view = activeView();
    // 点城市链时高亮被点的那个城市；点日期页签时高亮那天到达的城市（服务端算好的 data-chain）
    var chainIdx = opts.chainIdx != null ? String(opts.chainIdx) : view ? view.getAttribute('data-chain') : '-1';
    $all('.chain-city').forEach(function (c) {
      c.classList.toggle('is-active', v !== 'all' && c.getAttribute('data-chain') === chainIdx);
    });
    $all('.tl-node.is-active').forEach(function (n) {
      n.classList.remove('is-active');
    });
    if (mapLabel) mapLabel.textContent = day ? day.label + ' · ' + day.dateShort : data.title + ' · ' + data.ui.wholeTrip;
    if (mapCaption) {
      mapCaption.textContent =
        v === 'all'
          ? data.ui.mapSummary
          : data.ui.mapHint;
    }
    var pill = root.querySelector('.trip-pill[data-day="' + v + '"]');
    if (pill && pill.parentElement.clientWidth) {
      var rail = pill.parentElement;
      rail.scrollLeft = pill.offsetLeft - (rail.clientWidth - pill.offsetWidth) / 2;
    }
    syncMap();
    var fragment = day ? '#d' + day.no : '#all';
    $all('a[data-trip-lang]', document).forEach(function (link) { link.hash = fragment; });
    if (opts.hash !== false && window.history && history.replaceState) history.replaceState(null, '', fragment);
  }
  function selectNode(idx, pan) {
    var view = activeView();
    var day = dayOf(state.view);
    if (!view || !day || !day.nodes[idx] || !day.nodes[idx].map) return;
    state.sel = idx;
    $all('.tl-node', view).forEach(function (n) {
      n.classList.toggle('is-active', Number(n.getAttribute('data-node')) === idx);
    });
    focusNode(idx, pan);
  }
  function holdSelection() {
    followScroll = false;
    clearTimeout(scrollT);
  }

  // ---------- 灯箱 / 底部弹层 ----------
  var lb = document.getElementById('trip-lb');
  var lbState = null;
  function renderLb() {
    if (!lbState) return;
    var p = lbState.photos[lbState.idx];
    var stage = document.getElementById('lb-stage');
    stage.innerHTML = '';
    if (p.src) {
      var img = document.createElement('img');
      img.src = p.src;
      img.alt = p.caption || p.label;
      stage.appendChild(img);
    } else {
      var s = document.createElement('span');
      s.textContent = p.label;
      stage.appendChild(s);
    }
    document.getElementById('lb-stamp').textContent = '[' + lbState.stamp + ']';
    document.getElementById('lb-cap').textContent = p.caption || data.ui.noCaption;
    document.getElementById('lb-idx').textContent = lbState.idx + 1 + ' / ' + lbState.photos.length;
  }
  function openLb(photos, idx, stamp) {
    lbState = { photos: photos, idx: idx, stamp: stamp };
    renderLb();
    lb.hidden = false;
  }
  function stepLb(d) {
    if (!lbState) return;
    lbState.idx = (lbState.idx + d + lbState.photos.length) % lbState.photos.length;
    renderLb();
  }
  function closeLb() {
    lb.hidden = true;
    lbState = null;
  }
  var sheet = document.getElementById('trip-sheet');
  function openSheet(el) {
    document.getElementById('sheet-title').textContent = el.getAttribute('data-sheet-title') || '';
    var lines = document.getElementById('sheet-lines');
    lines.innerHTML = '';
    [el.getAttribute('data-sheet-line1'), el.getAttribute('data-sheet-line2')].forEach(function (t) {
      if (!t) return;
      var div = document.createElement('div');
      div.textContent = t;
      lines.appendChild(div);
    });
    document.getElementById('sheet-cost').textContent = el.getAttribute('data-sheet-cost') || '';
    sheet.hidden = false;
  }

  // ---------- 事件委托 ----------
  root.addEventListener('click', function (e) {
    var t = e.target;
    var photo = t.closest('.tl-photo');
    if (photo) {
      e.preventDefault();
      var wrap = photo.closest('.tl-photos');
      try {
        openLb(JSON.parse(wrap.getAttribute('data-photos')), Number(photo.getAttribute('data-idx')) || 0, wrap.getAttribute('data-stamp') || '');
      } catch (err) {
        /* 数据异常时忽略 */
      }
      return;
    }
    if (t.closest('#lb-prev')) {
      e.stopPropagation();
      stepLb(-1);
      return;
    }
    if (t.closest('#lb-next')) {
      e.stopPropagation();
      stepLb(1);
      return;
    }
    if (t.closest('#trip-lb')) {
      closeLb();
      return;
    }
    if (t.closest('#trip-sheet')) {
      if (!t.closest('.sheet-card')) sheet.hidden = true;
      return;
    }
    var node = t.closest('.tl-node');
    if (node) {
      holdSelection();
      var idx = Number(node.getAttribute('data-node'));
      selectNode(idx, false);
      if (node.classList.contains('tl-ticket') && (MOBILE.matches || node.getAttribute('data-map-kind') === 'none')) openSheet(node);
      return;
    }
    // 切换只改高亮与内容，不滚动页面：点城市链时用户还要看页头的日期页签
    var jump = t.closest('[data-day]');
    if (jump) {
      holdSelection();
      var city = jump.closest('.chain-city');
      var flight = jump.closest('.chain-flight');
      if (flight) {
        // 点航班：高亮到达城市，选中当天对应票根，地图框到起降两端
        setView(jump.getAttribute('data-day'), { chainIdx: flight.getAttribute('data-to-chain') });
        var info = data.flights[flight.getAttribute('data-chain')];
        var nodeIdx = flight.getAttribute('data-node-idx');
        if (nodeIdx != null) selectNode(Number(nodeIdx), true);
        var selected = dayOf(state.view).nodes[nodeIdx];
        if (map && info && info.from && info.to && !(selected && selected.map && selected.map.kind === 'route')) {
          map.fitBounds([info.from, info.to], { padding: [46, 46], animate: false });
        }
        return;
      }
      setView(jump.getAttribute('data-day'), { chainIdx: city ? city.getAttribute('data-chain') : null });
    }
  });
  root.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.tl-node[role="button"]')) {
      e.preventDefault();
      e.target.click();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (!lbState) return;
    if (e.key === 'Escape') closeLb();
    else if (e.key === 'ArrowLeft') stepLb(-1);
    else if (e.key === 'ArrowRight') stepLb(1);
  });

  // 移动端：时间轴滚到哪个节点，地图平移到该点并高亮编号
  // 点击条目或切换日期时可能还有尚未处理的滚动。等下一次手势才恢复跟随。
  function resumeFollowing() { followScroll = true; }
  ['pointerdown', 'touchstart', 'wheel'].forEach(function (type) {
    window.addEventListener(type, resumeFollowing, { capture: true, passive: true });
  });
  document.addEventListener('keydown', function (e) {
    if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].indexOf(e.key) !== -1) resumeFollowing();
  }, true);
  window.addEventListener(
    'scroll',
    function () {
      if (!followScroll || !MOBILE.matches || state.view === 'all' || !map) return;
      clearTimeout(scrollT);
      scrollT = setTimeout(function () {
        if (!followScroll) return;
        var view = activeView();
        if (!view) return;
        var anchor = mapWrap.getBoundingClientRect().bottom + 90;
        var best = null;
        var bestDist = Infinity;
        $all('.tl-node', view).forEach(function (el) {
          var d = Math.abs(el.getBoundingClientRect().top - anchor);
          if (d < bestDist) {
            bestDist = d;
            best = Number(el.getAttribute('data-node'));
          }
        });
        if (best != null && best !== state.sel) selectNode(best, true);
      }, 120);
    },
    { passive: true }
  );

  // ---------- 初始化：支持 #all / #d4 直达 ----------
  function showFromHash() {
    var day = data.days.find(function (d) { return '#d' + d.no === location.hash; });
    setView(location.hash === '#all' ? 'all' : day ? day.idx : '0', { hash: false });
  }
  window.addEventListener('hashchange', showFromHash);
  showFromHash();
  initMap();
})();
