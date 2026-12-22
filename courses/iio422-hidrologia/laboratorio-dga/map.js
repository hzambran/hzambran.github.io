// Load the mapping libraries only when the station picker is opened.
import {fetchFile} from './engine.js';
import './vendor/leaflet/leaflet.js';
import './vendor/leaflet/leaflet.markercluster.js';
import './vendor/leaflet/topojson-client.min.js';

const $ = id => document.getElementById(id);
const dialog = $('stationMap');
const number = n => n.toLocaleString('es-CL', {maximumFractionDigits:1});
const date = d => d.split('-').reverse().join('/');
const day = 86400000;
let radiusLayer;
let map, clusters, highlight, context, stations, active, series, basins, riverIndex;
let index, matches;
const visibleRivers = new Map();

// Same zlib framing as the time series. No external GIS server is required.
async function readLayer(name) {
  const response = await fetchFile('data/map/' + name + '.bin');
  return new Response(response.body.pipeThrough(new DecompressionStream('deflate'))).json();
}

function tooltip(feature, layer) {
  const p = feature.properties;
  const text = document.createElement('span');
  text.textContent = p.COD_CUEN ? p.COD_CUEN + ' · ' + p.NOM_CUEN + ' · ' + number(p.Area_km2) + ' km²' :
    (p.name || 'Cauce') + (p.rank ? ' · Orden ' + p.rank : '');
  layer.bindTooltip(text, {sticky:true});
}

async function showBasins() {
  if (!$('showBasins').checked) return basins?.remove();
  try {
    if (!basins) {
      const data = await readLayer('bna');
      basins = L.geoJSON(topojson.feature(data,data.objects.Cuencas_BNA), {
        style:{color:'#366d65',weight:1.4,fillColor:'#7bbfa2',fillOpacity:0.16},
        onEachFeature(feature,layer) {
          tooltip(feature,layer);
          const {COD_CUEN:code,NOM_CUEN:name} = feature.properties;
          if (![...$('basin').options].some(o=>o.value===code))
            $('basin').add(new Option(code+' · '+name,code));
          layer.on('click',()=>{
            $('basin').value = $('basin').value===code ? '' : code;
            selectBasin();
          });
        }
      });
    }
    if ($('showBasins').checked) basins.addTo(map).bringToBack();
  } catch {
    $('showBasins').checked = false;
    $('mapNotice').textContent = 'No se pudieron cargar las cuencas BNA.';
  }
}

// Files are grouped by reach origin but queried by their full bounds. Discard
// stale requests after a pan, a zoom change or a layer toggle.
async function updateRivers() {
  const enabled = dialog.open && $('showRivers').checked;
  const zoom = map.getZoom();
  const notice = $('mapNotice');
  notice.textContent = enabled && zoom < 8 ? 'Acércate al zoom 8 para ver la red hídrica.' : '';
  if (enabled && zoom >= 8 && !riverIndex) {
    try {
      riverIndex = await (await fetchFile('data/map/rivers.json')).json();
      return updateRivers();
    } catch {
      notice.textContent = 'No se pudo leer el índice de la red hídrica.';
      return;
    }
  }
  const needed = new Set();
  if (enabled) for (const {file,z,bounds:[west,south,east,north]} of riverIndex || []) {
    if (z <= zoom && map.getBounds().intersects([[south,west],[north,east]])) needed.add(file);
  }
  for (const [file,item] of visibleRivers) {
    if (needed.has(file)) continue;
    item.layer?.remove();
    visibleRivers.delete(file);
  }
  if (enabled && zoom >= 8 && !needed.size) notice.textContent = 'Sin red hídrica en esta vista. Cobertura de Arica a Los Lagos.';
  for (const file of needed) {
    if (visibleRivers.has(file)) continue;
    const item = {};
    visibleRivers.set(file,item);
    readLayer(file).then(data => {
      if (visibleRivers.get(file) !== item) return;
      // Discard off-screen reaches in the canvas renderer at drawing time.
      item.layer = L.geoJSON(data, {
        style:f=>({color:'#1871bd',weight:f.properties.rank >= 6 ? 2 : 1,opacity:0.8}),
        onEachFeature:tooltip
      }).addTo(map);
    }).catch(() => {
      if (visibleRivers.get(file) !== item) return;
      visibleRivers.delete(file);
      notice.textContent = 'No se cargó toda la red hídrica. Vuelve a activar la capa.';
    });
  }
}

function initialize() {
  map = L.map('map',{preferCanvas:true,minZoom:2,maxZoom:17,zoomSnap:0.5,worldCopyJump:false});
  const base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
    noWrap:true, attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com/">Leaflet</a> · DGA · IDE Chile');
  L.control.scale({imperial:false}).addTo(map);
  clusters = L.markerClusterGroup({
    maxClusterRadius:35, showCoverageOnHover:false, animate:false, removeOutsideVisibleBounds:true,
    iconCreateFunction:group=>L.divIcon({className:'dgaCluster',html:String(group.getChildCount()),iconSize:[34,34]})
  }).addTo(map);
  $('showBase').onchange = () => $('showBase').checked ? base.addTo(map) : base.remove();
  $('showBasins').onchange = showBasins;
  $('showRivers').onchange = updateRivers;
  map.on('moveend',updateRivers);
  $('country').onclick = () => map.fitBounds([[-56.6,-109.5],[-17.4,-66.1]],{padding:[18,18]});
  $('island').onclick = () => {
    // Only the rainfall network has stations on Rapa Nui in this snapshot.
    map.setView([-27.12,-109.35],11,{animate:false});
    if (!['p','all'].includes($('mapVariable').value)) {
      $('mapVariable').value = 'p';
      active = null;
      renderStations();
    }
  };
  $('locate').onclick = () => map.setView([active.lat,active.lon],10);
  $('closeMap').onclick = () => dialog.close();
  dialog.onclose = updateRivers;
  new ResizeObserver(()=>{if (dialog.open) map.invalidateSize();}).observe($('map'));
  showBasins();
}

function selectBasin() {
  const code = $('basin').value;
  if (code && !$('showBasins').checked) {
    $('showBasins').checked = true;
    showBasins();
  }
  const bounds = L.latLngBounds();
  basins?.eachLayer(layer=>{
    if (layer.feature.properties.COD_CUEN===code) {
      layer.setStyle({color:'#b64312',weight:3.5,fillColor:'#ffbb45',fillOpacity:0.29});
      bounds.extend(layer.getBounds());
    } else basins.resetStyle(layer);
  });
  if (bounds.isValid()) map.fitBounds(bounds,{padding:[18,18],maxZoom:11,animate:false});
  renderStations();
}

// Intersect inclusive runs with the requested interval. Count gaps and days
// outside the observed record in the denominator.
function coverage(s) {
  const origin = Date.parse(s.start);
  const first = (($('mapFrom').value ? $('mapFrom').valueAsNumber : origin)-origin)/day;
  const last = (($('mapTo').value ? $('mapTo').valueAsNumber : Date.parse(s.end))-origin)/day;
  const runs = index[s.key][s.id];
  let n = 0;
  for (let i=0;i<runs.length && runs[i]<=last;i+=2)
    n += Math.max(0,Math.min(last,runs[i+1])-Math.max(first,runs[i])+1);
  return {n,days:last-first+1};
}

function renderStations() {
  const {tab,list,key,variables} = context;
  const filter = $('mapVariable').value;
  const basin = $('basin').value, minimum = $('minimum').valueAsNumber;
  const valid = ['mapFrom','mapTo','minimum'].every(id=>$(id).validity.valid) &&
    !($('mapFrom').valueAsNumber > $('mapTo').valueAsNumber);
  const allowed = filter===key ? new Set(list.map(s=>s.id)) : null;
  matches = new Map();
  if (valid) for (const [id,group] of stations) {
    if ((basin && !index.basins[id].includes(basin)) || (allowed && !allowed.has(id))) continue;
    const eligible = group.filter(s=>{
      const {n,days} = coverage(s);
      return n>0 && 100*n>=minimum*days;
    });
    if (eligible.some(s=>filter==='all'||s.key===filter)) matches.set(id,eligible);
  }
  const rows = [...matches.values()].map(group=>group[0]);
  $('mapCount').textContent = number(rows.length) + ' estaciones';
  $('filterCount').textContent = !valid ? 'Revisa las fechas y el porcentaje (0–100).' :
    rows.length ? $('mapCount').textContent + ' · Cobertura sobre todos los días del período' : 'Sin estaciones. Amplía los filtros.';
  clusters.clearLayers();
  $('locate').disabled = !rows.length;
  document.querySelector('.mapSide').hidden = !rows.length;
  if (!rows.length) {
    active = series = null;
    highlight?.remove();
    return;
  }
  const icon = L.divIcon({className:'dgaPoint',iconSize:[17,17]});
  clusters.addLayers(rows.map(s=>{
    const title = s.id + ' · ' + s.name;
    const text = document.createElement('span');
    text.textContent = title;
    return L.marker([s.lat,s.lon],{title,icon}).bindTooltip(text).on('click',()=>{
      inspect(s);
      if (matchMedia('(max-width:800px)').matches) $('stationCard').scrollIntoView({block:'nearest'});
    });
  }));
  // Keep the station when possible, otherwise stay near the current map centre.
  const center = map.getCenter();
  const distance = s => center.distanceTo([s.lat,s.lon]);
  const target = rows.find(s=>s.id===active?.id) ||
    rows.reduce((nearest,s)=>distance(s)<distance(nearest) ? s : nearest);
  inspect(target);
  if (!basin && !map.getBounds().contains([target.lat,target.lon])) map.panTo([target.lat,target.lon]);
  $('mapTitle').textContent = context.anchor ? variables[key]+' · ≤ '+number(context.radius)+' km de '+context.anchor.name :
    tab === 'climate' ? 'Estaciones para climograma' :
    tab === 'pq' ? 'Estación de ' + variables[key].toLowerCase() : 'Estaciones DGA';
}

function inspect(s) {
  active = s;
  highlight?.remove();
  highlight = L.marker([s.lat,s.lon],{interactive:false,keyboard:false,zIndexOffset:1000,
    icon:L.divIcon({className:'dgaHighlight',iconSize:[31,31]})}).addTo(map);
  $('mapCode').textContent = 'DGA · ' + s.id;
  $('mapName').textContent = s.name;
  $('mapTown').textContent = [s.town,s.region].filter(Boolean).join(' · ');
  $('mapCoords').textContent = Math.abs(s.lat).toFixed(5)+'° S · '+Math.abs(s.lon).toFixed(5)+'° O' +
    (s.elevation == null ? '' : ' · '+number(s.elevation)+' m s. n. m.');
  const options = matches.get(s.id).filter(item=>['series','extremes','climate','pq'].includes(context.tab) || item.key===context.key).map(item=>new Option(context.variables[item.key],item.key));
  $('mapSeries').replaceChildren(...options);
  const preferred = $('mapVariable').value === 'all' ? context.key : $('mapVariable').value;
  if (options.some(o=>o.value===preferred)) $('mapSeries').value = preferred;
  showCoverage();
}

async function showCoverage() {
  const {key,tab,variables,load} = context;
  const current = stations.get(active.id).find(s=>s.key===$('mapSeries').value);
  series = current;
  const target = $('mapVariable').hidden ? key : current.key;
  $('chooseStation').textContent = 'Usar estación · ' + (tab==='climate' ? 'Climograma' : variables[target]);
  $('chooseStation').onclick = () => {
    dialog.close();
    context.choose(current.id,target,$('mapFrom').value,$('mapTo').value);
  };
  $('mapHelp').textContent = target!==current.key ? 'Estás consultando otra serie. El análisis usará '+variables[target].toLowerCase()+'.' :
    tab==='climate' ? (key==='p'?'Se usará la precipitación de esta estación.':'Se usará la temperatura de esta estación.') :
    tab==='pq' ? 'Esta selección cambia solo la estación de '+variables[key].toLowerCase()+'.' :
    'La serie elegida se usará en el análisis.';
  const panel = $('coverageInfo');
  const {n:valid,days} = coverage(current);
  panel.textContent = 'Filtro · '+number(valid)+' de '+number(days)+' días · '+number(100*valid/days)+' %';
  panel.append(document.createElement('br'),'Registro · '+date(current.start)+' – '+date(current.end));
  $('yearBars').replaceChildren();
  $('yearEnds').replaceChildren();
  $('yearDetail').textContent = 'Calculando cobertura…';
  try {
    const start = Date.parse(current.start), end = Date.parse(current.end);
    const {values,flagged} = await load(current,start,end);
    if (current !== series) return;
    const n = current.n - flagged;
    panel.append(document.createElement('br'),number(n)+(n===1?' día válido de ':' días válidos de ')+number(values.length)+
      ' · '+number(100*n/values.length)+' %');
    if (flagged) panel.append(document.createElement('br'),number(flagged)+' lecturas excluidas');
    const first = new Date(start).getUTCFullYear(), last = new Date(end).getUTCFullYear();
    const counts = Array(last-first+1).fill(0);
    values.forEach((x,i)=>{if (Number.isFinite(x)) counts[new Date(start+i*day).getUTCFullYear()-first]++;});
    const detail = $('yearDetail');
    detail.textContent = 'Cobertura anual · Selecciona una barra para ver los días válidos.';
    for (const [i,count] of counts.entries()) {
      const year = first+i;
      const days = (Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/day;
      const percent = 100*count/days;
      const bar = document.createElement('button');
      bar.title = year+' · '+count+' de '+days+' días · '+number(percent)+' %';
      bar.setAttribute('aria-label',bar.title);
      bar.style.setProperty('--level',percent+'%');
      bar.tabIndex = i === 0 ? 0 : -1;
      bar.onkeydown = event => {
        if (event.key === 'ArrowLeft') bar.previousElementSibling?.focus();
        if (event.key === 'ArrowRight') bar.nextElementSibling?.focus();
      };
      bar.onmouseenter = bar.onfocus = bar.onclick = () => {detail.textContent = bar.title;};
      $('yearBars').append(bar);
    }
    for (const year of new Set([first,last])) {
      const tick = document.createElement('span');
      tick.textContent = year;
      $('yearEnds').append(tick);
    }
  } catch (error) {
    if (series === current) $('yearDetail').textContent = error.message;
  }
}

export async function openMap(options) {
  context = options;
  const {catalog,key,tab,variables,code} = options;
  index ??= await readLayer('coverage');
  if (!stations) {
    stations = new Map();
    for (const [type,rows] of Object.entries(catalog)) for (const row of rows) {
      if (!stations.has(row.id)) stations.set(row.id,[]);
      stations.get(row.id).push({...row,key:type});
    }
  }
  const flexible = tab==='series' || tab==='extremes';
  $('island').hidden = !flexible && !options.list.some(s=>s.lon < -100);
  const filter = $('mapVariable');
  filter.replaceChildren(...Object.entries(variables).map(([k,v])=>new Option(v,k)),new Option('Todas las estaciones','all'));
  filter.value = key;
  filter.hidden = !flexible;
  filter.onchange = renderStations;
  $('basin').onchange = selectBasin;
  for (const id of ['mapFrom','mapTo','minimum']) $(id).onchange = renderStations;
  $('resetMap').onclick = ()=>{
    $('mapFrom').value = $('mapTo').value = $('basin').value = '';
    $('minimum').value = 0;
    filter.value = key;
    selectBasin();
  };
  $('mapSeries').onchange = showCoverage;
  dialog.showModal();
  dialog.scrollTop = 0;
  if (!map) initialize();
  map.invalidateSize();
  active = stations.get(code)?.[0];
  const start = active || options.list[0];
  map.setView([start.lat,start.lon],8,{animate:false});
  radiusLayer?.remove();
  if (options.anchor) {
    const {lat,lon} = options.anchor;
    radiusLayer = L.circle([lat,lon],{radius:1000*options.radius,interactive:false,
      color:'#7545b5',weight:2,dashArray:'6 4',fillOpacity:0.04}).addTo(map);
    map.fitBounds(radiusLayer.getBounds(),{padding:[16,16],maxZoom:12,animate:false});
  }
  selectBasin();
  updateRivers();
}
