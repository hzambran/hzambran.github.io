import {fetchFile, runR} from './engine.js';

import {monthlyRows,describe} from './explore.js';
import {indices,indexSeries} from './indices.js';
const indexParameters = new Map();
let sheet = null, annualFits = null;
const $ = id => document.getElementById(id);
const val = id => $(id).value;
const label = id => $(id).selectedOptions[0].text;
const day = 86400000;
const iso = time => new Date(time).toISOString().slice(0, 10);
const display = time => iso(time).split('-').reverse().join('/');
const fmt = (v, digits = 2) => Number.isFinite(v) ? v.toLocaleString('es-CL', {maximumFractionDigits:digits}) : '—';
const variables = {q:'Caudal', p:'Precipitación', t:'Temperatura media', tx:'Temperatura máxima',
                   tn:'Temperatura mínima', w:'Nivel estático de pozo'};
const defaults = {q:'09129002', p:'09129005', t:'04710001', tx:'04710001', tn:'04710001', w:'04320004'};
const lastStation = {...defaults};
const prompts = {
  series:'Actualiza el gráfico para explorar la serie y revisar su cobertura.',
  climate:'Construye el climograma para comparar los meses más lluviosos con los más cálidos.',
  pq:'Compara las estaciones para explorar cómo responde el caudal a la lluvia.',
  idf:'Estima intensidades de lluvia para duraciones de 1 a 3 días.',
  indices:'Calcula la ficha para ver las medias y la evolución anual de los índices de esta estación.',
  extremes:'Analiza los extremos para comprobar cómo cambia el ajuste al variar la cobertura anual.'
};
const tabs = [...document.querySelectorAll('nav button')];
let catalog, tab = 'series', graph, qq, range, selected = [];

// Contour lines echo the terrain of a catchment.
for (let i = -16; i < 30; i++) {
  const path = document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d', `M0 ${80+i*9} C190 ${70+i*8} 180 ${220+i*7} 330 ${130+i*8} S440 ${-55+i*10} 700 ${50+i*7}`);
  $('contours').append(path);
}

function clear() {
  graph?.destroy();
  qq?.destroy();
  qq = null;
  graph = null;
  $('chart').replaceChildren();
  $('legend').textContent = '';
  sheet = null;
  annualFits = null;
  for (const id of ['chartPanel','summary','fit','sheet','indexTools','trendPanel','png']) $(id).hidden = true;
  status(prompts[tab]);
}

function status(message, error = false) {
  $('status').classList.toggle('error',error);
  $('status').textContent = message;
}

function options(id, choices, initial) {
  $(id).replaceChildren(...choices.map(([key, text]) => new Option(text, key)));
  if (choices.some(([key]) => key === initial)) $(id).value = initial;
}

// Search the original name, commune and eight-digit DGA code.
function stationPicker(container, title, list, initial, key, anchor) {
  const input = container + 'Search', select = container + 'Code';
  $(container).innerHTML = `<label>${title}<input id="${input}" type="search" placeholder="Nombre, comuna o código"></label>
    <select id="${select}" required aria-label="${title}"></select><div class="stationInfo" id="${container}Info"></div>
    <button type="button" class="openMap" aria-haspopup="dialog" aria-label="${title} · Elegir en el mapa">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3zM9 3v15m6-12v15"/></svg>Elegir en el mapa</button>`;
  const normalize = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
  function filter() {
    const search = normalize(val(input).trim());
    const matches = list.filter(s => normalize([s.name,s.town,s.id].join(' ')).includes(search));
    options(select, matches.map(s => [s.id,(anchor?fmt(distance(anchor,s),1)+' km · ':'')+s.name+' · '+s.id]), search ? val(select) : initial);
    $(container+'Info').textContent = matches.length ? '' : 'Sin coincidencias';
  }
  filter();
  const change = ()=>{
    if (anchor) {
      $('auto').checked = false;
      $('match').textContent = '';
      datesChanged();
    } else stationChanged();
  };
  $(input).oninput = () => { filter(); change(); };
  $(select).onchange = change;
  $(container).querySelector('.openMap').disabled = !list.length;
  $(container).querySelector('.openMap').onclick = async () => {
    try {
      const {openMap} = await import('./map.js');
      await openMap({catalog, variables, tab, key, list, anchor, radius:Number(val('radius')), code:val(select), load, choose(id,variable,from,to) {
        if (tab === 'series' || tab === 'extremes') {
          lastStation[variable] = id;
          if (variable !== key) {
            $('variable').value = variable;
            configure();
          }
        }
        if (variable === key) {
          $(input).value = '';
          filter();
          $(select).value = id;
          change();
        }
        if ($('run').disabled) return;
        if (from || to) {
          const a = Math.max(range[0],from?Date.parse(from):range[0]);
          const b = Math.min(range[1],to?Date.parse(to):range[1]);
          if (a>b) return status('El filtro no coincide con el período común. Revisa las fechas.',true);
          $('from').value = iso(a);
          $('to').value = iso(b);
          for (const btn of $('period').children) btn.setAttribute('aria-pressed',false);
        }
        if (tab==='series') run();
      }});
    } catch (error) {
      $('stationMap').close();
      status('No se pudo abrir el mapa. Puedes buscar por nombre o código.',true);
      console.error(error);
    }
  };
}

// Great-circle distance, with overlapping station records required.
function distance(a,b) {
  const rad = Math.PI/180;
  const h = Math.sin((b.lat-a.lat)*rad/2)**2 +
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lon-a.lon)*rad/2)**2;
  return 12742*Math.asin(Math.sqrt(h));
}

// Both manual pickers and automatic selection use the same candidate set.
function neighbours(anchor,keys) {
  if (!anchor || !$('radius').validity.valid) return [];
  const radius = Number(val('radius'));
  return catalog[keys[0]].filter(s=>{
    if (!(distance(anchor,s)<=radius)) return false;
    const rows = [anchor,s,...keys.slice(1).map(k=>lookup(k,s.id))];
    return !rows.includes(undefined) && Math.max(...rows.map(r=>Date.parse(r.start))) <=
           Math.min(...rows.map(r=>Date.parse(r.end)));
  }).sort((a,b)=>distance(anchor,a)-distance(anchor,b) || Number(b.id===anchor.id)-Number(a.id===anchor.id));
}

const lookup = (key,id)=>catalog[key]?.find(s=>s.id===id);
const enabled = id=>$(id).checked;

function configure() {
  const pair = tab==='pq', climate = tab==='climate', index = tab==='indices';
  const variable = val('variable');
  const choices = Object.entries(variables).filter(([k])=>!index || !['q','w'].includes(k));
  options('variable',choices,choices.some(([k])=>k===variable)?variable:'p');
  $('variableName').textContent = index?'Filtrar estaciones por variable':'Variable';
  $('varLabel').hidden = pair || climate || tab==='idf';
  $('tempLabel').hidden = $('solidLabel').hidden = !climate;
  $('viewLabel').hidden = !pair;
  $('pairOptions').hidden = !climate && !pair;
  $('explore').hidden = tab!=='series';
  const normal = $('family').querySelector('[value="norm"]');
  if (val('variable').startsWith('t')) {
    if (!normal) $('family').add(new Option('Normal','norm'));
  } else normal?.remove();
  $('autoText').textContent = climate?'Buscar la temperatura más cercana':'Buscar la precipitación más cercana al caudal';
  $('annual').hidden = $('cdf').hidden = tab!=='extremes';
  if (tab==='extremes') showCDF();
  $('indices').hidden = !index;
  $('idf').hidden = tab!=='idf';
  $('other').replaceChildren();
  const key = pair || climate || tab==='idf' ? 'p' : val('variable');
  $('rain').hidden = tab!=='series' || key!=='p';
  // Start with the anchor. Only the companion is restricted by the radius.
  const primary = pair?'other':'station', secondary = pair?'station':'other';
  $('pairOptions').before($(primary));
  $('pairOptions').after($(secondary));
  $(secondary).replaceChildren();
  if (pair) stationPicker(primary,'Estación de caudal',catalog.q,lastStation.q,'q');
  else stationPicker(primary,climate || tab==='idf'?'Estación de precipitación':'Estación DGA',catalog[key],lastStation[key],key);
  $('coverage').value = key==='w' ? 0 : 90;
  $('run').textContent = {series:'Actualizar gráfico', climate:'Construir climograma', idf:'Calcular curvas IDF',
                           indices:'Calcular ficha climática', pq:'Comparar estaciones', extremes:'Analizar extremos'}[tab];
  stationChanged();
}

function stationChanged() {
  clear();
  $('match').textContent = '';
  if (tab==='climate' || tab==='pq') pairStations(true);
  if (tab==='indices') {
    const code = val('stationCode');
    const available = k=>lookup(k,code) || (k==='t' && lookup('tn',code) && lookup('tx',code));
    const choices = Object.values(indices).filter(def=>def.keys.every(available));
    const preferred = choices.find(d=>d.keys[0]===val('variable'));
    options('index',choices.map(d=>[d.id,d.code+' · '+d.title+' · '+d.group]),preferred?.id);
    indexChanged();
  }
  datesChanged();
}

function indexChanged() {
  const def = indices[val('index')];
  if (!def) return;
  $('paramLabel').hidden = !def.param;
  if (def.param) {
    const [title,value,min='',max=''] = def.param;
    $('paramName').textContent = title;
    Object.assign($('param'),{min,max,value:indexParameters.get(def.id)??value,step:max?1:'any'});
  }
  $('definition').textContent = def.group+' · '+def.title+' · '+def.unit+' · '+
    ({calendar:'calendario de referencia',year:'anual',month:'anual y mensual',summer:'noviembre a marzo',south:'julio a junio'})[def.period];
  $('param').disabled = !def.param;
  if (sheet) showIndex(def.id);
}

function pairStations(resetMode) {
  const climate = tab==='climate', container = climate?'other':'station';
  const anchor = climate?lookup('p',val('stationCode')):lookup('q',val('otherCode'));
  const modes = climate ? [['t,tn,tx','Media observada, mínima y máxima'],['tn,tx','Mínima, máxima y media estimada'],
    ['t','Media observada']] : [['p','Precipitación']];
  const candidates = new Map(modes.map(([keys])=>[keys,neighbours(anchor,keys.split(','))]));
  if (climate) {
    const available = modes.filter(([keys])=>candidates.get(keys).length);
    const km = keys=>distance(anchor,candidates.get(keys)[0]);
    available.sort(([a],[b])=>km(a)-km(b));
    options('temperature',available.map(([k,name])=>[k,name+' ('+candidates.get(k).length+')']),
            resetMode && enabled('auto')?available[0]?.[0]:val('temperature'));
  }
  const keys = climate?val('temperature'):'p';
  const list = candidates.get(keys) || [];
  const previous = $(container+'Code')?.value;
  if (!list.some(s=>s.id===previous)) $('auto').checked = true;
  const initial = enabled('auto')?list[0]?.id:previous;
  stationPicker(container,climate?'Estación de temperatura':'Estación de precipitación',list,initial,keys.split(',')[0],anchor);
  $('match').textContent = !anchor?'Selecciona la estación de referencia.':!list.length?
    'Sin estaciones con fechas comunes en el radio elegido. Amplía el radio o cambia la estación de referencia.':'';
}

function datesChanged() {
  clear();
  $('monthLabel').hidden = !(tab==='climate' || (tab==='pq' && val('view')==='monthly'));
  const temperature = val('temperature'), tempId = $('otherCode')?.value;
  const code = val('stationCode');
  const keys = tab==='climate' ? ['p',...temperature.split(',')] :
               tab==='pq' ? ['p','q'] : tab==='idf' ? ['p'] : [val('variable')];
  selected = keys.map(key=>{
    const container = tab==='pq' && key==='q' ? 'other' : 'station';
    const s = lookup(key,tab==='climate' && key!=='p'?tempId:val(container+'Code'));
    if (!s) return null;
    $(tab==='climate' && key!=='p'?'otherInfo':container+'Info').textContent = [s.id,s.town,s.elevation==null?'':s.elevation+' m s. n. m.'].filter(Boolean).join(' · ');
    return {...s,key};
  });
  for (const el of $('fields').querySelectorAll('input[type=number]')) el.disabled = !!el.closest('[hidden]');
  $('run').disabled = true;
  $('period').replaceChildren();
  if (tab==='climate' || tab==='pq') {
    if (selected.includes(null)) return status($('match').textContent || 'Selecciona una estación disponible dentro del radio.',true);
    const [p,s] = selected;
    $('match').textContent = fmt(distance(p,s),2)+' km entre estaciones · '+(enabled('auto')?'Más cercana':'Selección manual');
  }
  if (selected.includes(null)) return status('Busca otra estación por nombre, comuna o código.',true);
  range = [Math.max(...selected.map(s => Date.parse(s.start))), Math.min(...selected.map(s => Date.parse(s.end)))];
  if (tab==='indices') {
    // The picker filters stations. Each index uses the dates of its own inputs.
    selected = ['p','t','tx','tn'].flatMap(key=>{
      const s = lookup(key,code);
      return s ? [{...s,key}] : [];
    });
    range = [Math.min(...selected.map(s=>Date.parse(s.start))),Math.max(...selected.map(s=>Date.parse(s.end)))];
  }
  if (range[0] > range[1]) return status('Las series no coinciden en el tiempo. Cambia la selección.',true);
  for (const id of ['from','to']) {
    $(id).min = iso(range[0]);
    $(id).max = iso(range[1]);
  }
  for (const years of [1,5,10,0]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = years ? years + (years === 1 ? ' año' : ' años') : 'Todo';
    btn.onclick = () => { preset(years); clear(); };
    $('period').append(btn);
  }
  preset(tab === 'pq' && val('view') === 'original' ? 1 : 0);
  $('run').disabled = false;
}

function preset(years) {
  const d = new Date(range[1] + day);
  // Climdex presets end on the last complete calendar year, when available.
  if (tab==='indices' && years) d.setUTCMonth(0,1);
  const end = +d>range[0] ? +d-day : range[1];
  d.setUTCFullYear(d.getUTCFullYear() - years);
  $('from').value = iso(years ? Math.max(d.getTime(),range[0]) : range[0]);
  $('to').value = iso(end);
  [...$('period').children].forEach((b,i) => b.setAttribute('aria-pressed',[1,5,10,0][i] === years));
}

// Decompress just the selected station. No interpolation or invented dry days.
async function load(s, start, end) {
  const response = await fetchFile('data/' + s.key + '/' + s.id + '.bin');
  const buffer = await new Response(response.body.pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  const view = new DataView(buffer);
  const origin = Date.parse(s.start);
  if (view.byteLength !== 8 * (1 + (Date.parse(s.end) - origin) / day)) throw new Error('Serie incompleta.');
  let flagged = 0;
  const values = Array.from({length:1 + (end-start)/day}, (_,i) => {
    const x = view.getFloat64(8 * ((start-origin)/day + i),true);
    if ((s.key === 'p' && x < 0) || (s.key.startsWith('t') && Math.abs(x) > 60)) {
      flagged++;
      return NaN;
    }
    return x;
  });
  if (!values.some(Number.isFinite)) throw new Error('No hay datos válidos para ' + variables[s.key] +
    ' en el período.' + (flagged ? ' Lecturas excluidas por el filtro de plausibilidad: ' + flagged : ''));
  return {values,flagged};
}

function download(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
  a.download = name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),1000);
}

function table(headers, rows) {
  const tr = (row,tag) => '<tr>' + row.map(v => '<'+tag+'>'+v+'</'+tag+'>').join('') + '</tr>';
  return '<div class="table"><table><thead>' + tr(headers,'th') + '</thead><tbody>' +
    rows.map(row => tr(row,'td')).join('') + '</tbody></table></div>';
}

function factSheet(rows,unit,monthly,key) {
  const k = Number(val('lag')), stats = describe(rows,k);
  const {n,mean,min,q1,median,q3,max,iqr,sd,cv,skew,kurt,pairs,acf,hurst} = stats;
  const title = '<h2>Ficha '+(monthly?'mensual':'diaria')+' · '+unit+'</h2>';
  if (!n) return title+'<p class="hint">No hay meses completos en el período elegido.</p>';
  const metrics = items=>'<div class="metrics">'+items.map(([name,v])=>
    '<div>'+name+'<strong>'+v+'</strong></div>').join('')+'</div>';
  const basic = [['Total',fmt(rows.length)],['Observaciones',fmt(n)],['Sin datos',fmt(rows.length-n)],
    ['Cobertura',fmt(100*n/rows.length,1)+' %'],['Media',fmt(mean,3)],['Mediana',fmt(median,3)],
    ['Mínimo',fmt(min,3)],['Máximo',fmt(max,3)],['Q1',fmt(q1,3)],['Q3',fmt(q3,3)],
    ['Rango intercuartil',fmt(iqr,3)],['Desv. estándar',fmt(sd,3)],['Varianza',fmt(sd**2,3)],
    ['CV',key.startsWith('t')?'No aplica':fmt(cv,3)],['Asimetría',fmt(skew,3)],['Exceso de curtosis',fmt(kurt,3)]];
  if (key==='p' && !monthly) {
    const dry = Number(val('dry')), wet = Number(val('wet'));
    const a = rows.filter(r=>r[1]!=null && r[1]<dry).length;
    const b = rows.filter(r=>r[1]!=null && r[1]>=wet).length;
    basic.push(['Secos (< '+fmt(dry,4)+' mm)',fmt(a)],['Húmedos (≥ '+fmt(wet,4)+' mm)',fmt(b)],
               ['Intermedios',fmt(n-a-b)],['Frecuencia húmeda',fmt(100*b/n,1)+' %']);
  }
  const acfText = !Number.isFinite(acf)?'Se requieren variación y dos pares válidos.':
    (acf>0?'La correlación positiva puede reducir la muestra efectiva por debajo de '+fmt(n)+'.':
     'No se observa correlación positiva en este rezago.')+(n<rows.length?' Las lagunas pueden atenuar la estimación.':'');
  const h = hurst.slope, valid = h>0 && h<1;
  const hText = !Number.isFinite(h)?'Faltan bloques completos o variación suficiente para estimar H.':
    (valid?(h>0.5?'H > 0,5 sugiere persistencia y mayor incertidumbre en las tendencias.':'H ≤ 0,5 no sugiere persistencia positiva.'):
     'α fuera de (0, 1). No se interpreta como H de una serie estacionaria.')+
     ' DFA1 · '+hurst.scales+' escalas de '+hurst.from+' a '+hurst.to+(monthly?' meses.':' días.');
  return title+metrics(basic)+'<div class="memory"><div><b>ACF · k = '+k+(monthly?(k===1?' mes':' meses'):(k===1?' día':' días'))+
    '</b><strong>'+fmt(acf,4)+'</strong><p>'+fmt(pairs)+' pares. '+acfText+'</p></div>'+
    '<div><b>Hurst · H</b><strong>'+(valid?fmt(h,4):Number.isFinite(h)?'— (α = '+fmt(h,3)+')':'—')+
    '</strong><p>'+hText+'</p></div></div>';
}

// Use one monthly calendar for the plot, statistics and CSV.
async function explore(rows,unit,s) {
  const scale = val('scale'), kind = val('plotType'), rain = s.key==='p';
  const months = monthlyRows(rows,rain), monthly = scale==='monthly';
  const data = monthly?months:rows;
  $('summary').innerHTML = (monthly?'':factSheet(rows,unit,false,s.key))+
    (scale==='daily'?'':factSheet(months,unit,true,s.key));
  $('summary').hidden = false;
  $('kicker').textContent += ' · '+(scale==='both'?'Diaria y mensual':label('scale'));
  if (monthly && !months.some(r=>r[1]!=null)) {
    $('chartPanel').hidden = true;
    throw new Error('No hay meses completos. Amplía el período o selecciona la frecuencia diaria.');
  }
  if (kind==='interactive') draw(data,variables[s.key],unit,false,s.key==='w');
  else {
    status('Preparando figura en R…');
    const canvas = document.createElement('canvas');
    canvas.className = 'figure';
    const title = s.name+' · '+variables[s.key]+' · '+display(rows[0][0])+' – '+display(rows.at(-1)[0]);
    await runR('explore.plot(first,daily,monthly,scale,kind,unit,title)',
      {first:iso(rows[0][0]),daily:rows.map(r=>r[1]??NaN),monthly:months.map(r=>r[1]??NaN),scale,kind,unit,title},
      canvas,{width:kind==='all'?1260:920,height:scale==='both'?760:440,pointsize:14});
    $('chart').className = 'plot';
    $('chart').append(canvas);
    $('png').hidden = false;
    $('zoom').hidden = true;
    $('png').onclick = ()=>saveFigure(canvas,[s.id,s.key,scale,kind]);
  }
  const dry = Number(val('dry')), wet = Number(val('wet'));
  const category = x=>x==null?'':x<dry?'seco':x>=wet?'húmedo':'intermedio';
  const codes = rain && !monthly;
  const extra = scale==='both';
  $('download').onclick = ()=>{
    const lines = ['fecha,'+s.key+' ('+unit+')'+(codes?',clase':'')+(extra?',frecuencia':'')];
    for (const [date,x] of data) lines.push([iso(date),x,...(codes?[category(x)]:[]),...(extra?['diaria']:[])].join(','));
    if (extra) for (const [date,x] of months) lines.push([iso(date),x,...(codes?['']:[]),'mensual'].join(','));
    download(lines.join('\n'),s.id+'-'+s.key+'-'+scale);
  };
}

function saveFigure(canvas,parts) {
  const link = document.createElement('a');
  link.href = canvas.toDataURL();
  link.download = parts.join('-')+'.png';
  link.click();
}

function draw(rows, title, unit, annual, well, average, trend) {
  $('chart').className = '';
  $('zoom').hidden = false;
  const points = annual || well || rows.length < 30;
  const span = annual ? 183*day : day;
  const x = {valueFormatter:v=>annual?iso(v).slice(0,4):display(v)};
  if (tab==='indices' && title==='TX95t') {
    x.valueFormatter = v=>display(v).slice(0,5);
    x.axisLabelFormatter = v=>display(v).slice(0,5);
  }
  // Keep readable year labels on narrow screens and when zooming.
  if (annual) x.ticker = (min,max,pixels)=>{
    const first = new Date(min).getUTCFullYear(), last = new Date(max).getUTCFullYear();
    const step = Math.max(1,Math.ceil((last-first)/Math.max(1,Math.floor(pixels/62))));
    const ticks = [];
    for (let year=first;year<=last;year++) {
      const v = Date.UTC(year,tab==='extremes'?Number(val('annualMonth'))-1:0,1);
      if (v>=min && v<=max && !(year%step)) ticks.push({v,label:String(year)});
    }
    return ticks;
  };
  // Keep gaps in the observations. Fit only across the observed year span.
  const fitted = trend && Number.isFinite(trend.slope);
  if (fitted) {
    for (const row of rows) row.push(fittedValue(trend,row[0]));
  }
  graph = new Dygraph($('chart'),rows,{
    underlayCallback: Number.isFinite(average) ? (ctx,area,g)=>{
      const y = g.toDomYCoord(average);
      ctx.save();
      ctx.strokeStyle = '#bd6024';
      ctx.setLineDash([6,4]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(area.x,y);
      ctx.lineTo(area.x+area.w,y);
      ctx.stroke();
      ctx.restore();
    } : null,
    labels:fitted?['Fecha',title,'Sen']:['Fecha',title],
    series:fitted?{Sen:{drawPoints:false,strokeWidth:2.5,strokePattern:significant(trend)?null:[4,4]}}:{},
    labelsDiv:$('legend'),legend:'always',labelsUTC:true,
    dateWindow:rows.length === 1 ? [+rows[0][0]-span,+rows[0][0]+span] : null,
    colors:['#007c82','#7545b5'],strokeWidth:well && !annual ? 0 : 1.4,drawPoints:points,pointSize:3,
    fillGraph:!points,fillAlpha:0.16,gridLineColor:'#deeaef',gridLineWidth:1,
    showRangeSelector:rows.length>2 && !well,rangeSelectorHeight:38,rangeSelectorPlotStrokeColor:'#1a8186',
    rangeSelectorPlotFillColor:'#a8d7d7',rangeSelectorPlotFillGradientColor:'#e4f5f5',
    ylabel:unit, axes:{x,y:{valueFormatter:v => fmt(v,4)+' '+unit,axisLabelWidth:48}}
  });
  $('reset').onclick = () => graph.resetZoom();
}

// Match lmom's k = −ξ, the Pearson III skew sign and the original X scale.
function showCDF() {
  const family = val('family'), low = val('tail')==='low';
  const log = family==='lp' || family==='ln';
  const y = log?'ln(x)':family==='ln3'?'ln(x − γ)':'x';
  const jac = log?'x ':family==='ln3'?'(x − γ) ':'';
  const gaussian = 'f(x) = exp(−z² / 2) / ['+jac+'σ √(2π)]<br>'+
    'F(x) = (1 / √(2π)) ∫<sub>−∞</sub><sup>z</sup> exp(−t² / 2) dt';
  let parameters = 'μ ∈ ℝ es la media y σ > 0 la desviación estándar de '+y+'. z = ('+y+' − μ) / σ.';
  let domain = log?'x > 0':family==='ln3'?'x > γ':'x ∈ ℝ';
  let formula = gaussian;
  if (family==='ln3') parameters += ' γ ∈ ℝ es el umbral inferior.';
  if (family==='gev') {
    const prefix = low?'1 − ':'';
    const bound = low?'−μ − σ/k':'μ + σ/k';
    parameters = 'μ ∈ ℝ es la ubicación, σ > 0 la escala y k = −ξ ∈ ℝ la forma de la GEV de '+
      (low?'−X. z = (−x − μ) / σ.':'X. z = (x − μ) / σ.');
    domain = 'k > 0 ⇒ x '+(low?'> ':'< ')+bound+' · k < 0 ⇒ x '+(low?'< ':'> ')+bound+' · k = 0 ⇒ x ∈ ℝ';
    formula = '<b>k ≠ 0</b> · 1 − k z > 0<br>'+
      'f(x) = (1 − k z)<sup>1/k − 1</sup> exp[−(1 − k z)<sup>1/k</sup>] / σ<br>'+
      'F(x) = '+prefix+'exp[−(1 − k z)<sup>1/k</sup>]<br>'+
      '<b>k = 0</b> · Gumbel<br>f(x) = exp[−z − exp(−z)] / σ<br>'+
      'F(x) = '+prefix+'exp[−exp(−z)]';
  } else if (family==='pe3' || family==='lp') {
    const bound = log?'exp(μ − 2σ/g)':'μ − 2σ/g';
    domain = 'g > 0 ⇒ x > '+bound+' · g < 0 ⇒ '+(log?'0 < ':'')+'x < '+bound+' · g = 0 ⇒ '+domain;
    parameters += ' g ∈ ℝ es la asimetría de '+y+'. Para g ≠ 0, a = 4/g² y u = a + 2z/g.';
    formula = '<b>g ≠ 0</b> · u > 0<br>'+
      'f(x) = 2 u<sup>a−1</sup> exp(−u) / ['+jac+'σ |g| Γ(a)]<br>'+
      'F(x) = γ(a,u) / Γ(a) &nbsp; (g > 0)<br>F(x) = 1 − γ(a,u) / Γ(a) &nbsp; (g < 0)<br>'+
      'γ(a,u) = ∫<sub>0</sub><sup>u</sup> t<sup>a−1</sup> exp(−t) dt &nbsp; · &nbsp; Γ(a) = ∫<sub>0</sub><sup>∞</sup> t<sup>a−1</sup> exp(−t) dt<br>'+
      '<b>g = 0</b><br>'+gaussian;
  }
  $('cdf').innerHTML = '<small>'+label('family')+' · '+label('tail')+'</small>'+
    '<h2 id="cdfTitle">Densidad f(x) y distribución acumulada F(x)</h2>'+
    '<p><b>Parámetros</b> · '+parameters+'</p><div class="formula">'+formula+'</div>'+
    '<p><b>Dominio</b> · '+domain+'</p><p class="hint">F(x) = Pr(X ≤ x). '+
    (family==='norm'?'':'Fuera del dominio, f(x) = 0. En el límite inferior y por debajo, F(x) = 0. En el superior y por encima, F(x) = 1.')+'</p>';
}

async function extremes(rows, unit, station) {
  const low = val('tail') === 'low';
  const startMonth = Number(val('annualMonth')), month = startMonth-1;
  const yearOf = d=>d.getUTCFullYear()-Number(d.getUTCMonth()<month);
  const boundary = year=>Date.UTC(year,month,1);
  const years = new Map();
  for (const [date,x] of rows) {
    const year = yearOf(date);
    if (!years.has(year)) years.set(year,{year,n:0,value:null,date:''});
    if (Number.isFinite(x)) years.get(year).n++;
  }
  status('Calculando extremos con hydroTSM::daily2annual…');
  const result = await runR('annual.extremes(values, first, startMonth, low)',
    {values:rows.map(r=>r[1]??NaN),first:iso(rows[0][0]),startMonth,low});
  for (let i=0;i<result.length;i+=2) {
    if (!Number.isFinite(result[i]) || !Number.isFinite(result[i+1])) continue;
    const date = new Date(result[i]*day), a = years.get(yearOf(date));
    a.value = result[i+1];
    a.date = iso(date);
  }
  const all = [...years.values()];
  for (const a of all) {
    const days = (boundary(a.year+1)-boundary(a.year))/day;
    a.percent = 100*a.n/days;
    a.keep = Number.isFinite(a.value) && a.percent >= Number(val('coverage'));
  }
  const data = all.filter(a => a.keep).map(a => a.value);
  const detail = all.map(a => [month?a.year+'/'+(a.year+1):a.year,a.date,fmt(a.value,4),a.n,fmt(a.percent,1)+' %',a.keep?'Sí':'No']);
  $('summary').innerHTML = `<h2>${data.length} de ${all.length} años incluidos</h2>
    <p class="hint">Año completo desde ${label('annualMonth').toLowerCase()} · El gráfico indica el año de inicio. ${station.key==='w'?'Muestreo irregular de pozos. Los extremos observados pueden subestimar la variabilidad real.':''}</p>
    <details><summary>Revisar valores y cobertura anual</summary>${table(['Año','Fecha',unit,'Días','Cobertura','Usado'],detail)}</details>`;
  $('summary').hidden = false;
  $('download').onclick = () => download(['anio,fecha,valor,dias,cobertura_pct,incluido,inicio,fin',
    ...all.map(a=>[a.year,a.date,a.value,a.n,a.percent,a.keep,iso(boundary(a.year)),iso(boundary(a.year+1)-day)].join(','))].join('\n'),
    [station.id,station.key,val('tail')].join('-'));
  if (!data.length) throw new Error('Ningún año supera el umbral. Revisa las fechas y la cobertura.');
  draw(all.map(a=>[new Date(boundary(a.year)),a.keep?a.value:null]),label('tail'),unit,true,false);
  if (data.length < 10 || new Set(data).size === 1)
    throw new Error('Para ajustar se necesitan al menos 10 años válidos y extremos que varíen.');
  const method = val('method'), temperature = station.key.startsWith('t');
  const B = Number(val('replicas')), confidence = Number(val('confidence'));
  const models = [...$('family').options];
  const fits = [];
  // Fit each eligible family once. A support or convergence failure affects one row only.
  for (const {value:family,text:name} of models) {
    status('Ajustando '+name+' · '+(fits.length+1)+' de '+models.length+' · '+B+' réplicas por distribución…');
    try {
      const output = await runR('frequency(data, low, family, method, B, temperature, confidence)',
                                {data,low,family,method,B,temperature,confidence});
      const result = output.slice(0,-13);
      const [ks,ad,pks,pad,nks,nad,AIC,AICc,BIC] = result;
      fits.push({family,name,ks,ad,pks,pad,nks,nad,AIC,AICc,BIC,
        params:result.slice(9,-6-data.length),levels:result.slice(-6-data.length,-data.length),
        fitted:result.slice(-data.length),count:output.at(-13),lower:output.slice(-12,-6),upper:output.slice(-6)});
    } catch (error) {
      fits.push({family,name,error:error.message.replace(/^Error in `[^`]*`: /,'')});
    }
  }
  annualFits = {fits,data,unit,low};
  renderFits();
}

// Rank on full precision. Retain rejected and inconclusive results for comparison.
function fitComparison(fits) {
  const criterion = val('criterion'), alpha = parseInt(val('alpha'))/100;
  const score = fit=>Number.isFinite(fit[criterion])?fit[criterion]:Infinity;
  const sorted = [...fits].sort((a,b)=>score(a)-score(b));
  const best = score(sorted[0]);
  const headers = ['Distribución','p · KS','p · AD','AIC','AICc','BIC','Δ '+criterion];
  const test = val('test')==='ks'?'pks':'pad';
  const ranked = sorted.filter(fit=>Number.isFinite(score(fit)));
  const rejected = ranked.filter(fit=>fit[test]<=alpha);
  let warning = '';
  if (!ranked.length) warning = 'Ninguna distribución pudo ajustarse a estos datos.';
  else if (rejected.length===ranked.length) warning = 'La prueba seleccionada rechaza todos los ajustes disponibles.';
  else if (rejected.some(fit=>score(fit)===best)) warning = 'La prueba seleccionada rechaza un ajuste con el menor '+criterion+'.';
  else if (ranked.some(fit=>score(fit)===best && !Number.isFinite(fit[test])))
    warning = 'El menor '+criterion+' tiene una prueba de ajuste no concluyente.';
  const pCell = p=>Number.isFinite(p) && p<=alpha?
    '<span class="rejected">'+fmt(p,4)+' · Rechazo</span>':fmt(p,4);
  const rows = sorted.map(fit=>{
    const delta = score(fit)-best;
    const select = '<button type="button" data-family="'+fit.family+'" aria-pressed="'+
      (fit.family===val('family'))+'">'+fit.name+'</button>';
    const badge = fit.error?'Sin ajuste':delta===0?'Menor '+criterion:'';
    const name = select+(badge?'<span class="'+(fit.error?'unavailable':'bestFit')+'">'+badge+'</span>':'');
    const values = [pCell(fit.pks),pCell(fit.pad),fmt(fit.AIC,3),fmt(fit.AICc,3),fmt(fit.BIC,3),fmt(delta,3)];
    return [name,...values.map((v,i)=>'<span class="mobileLabel" aria-hidden="true">'+headers[i+1]+'</span>'+v)];
  });
  return '<section id="comparison"><h2>Comparación de distribuciones</h2>'+
    '<p class="hint">'+label('method')+' · Orden por '+criterion+'. Selecciona una distribución para ver su fórmula y ajuste.</p>'+
    (warning?'<p class="fitWarning">'+warning+'</p>':'')+table(headers,rows)+
    '<p class="hint">'+(val('method')==='mle'?'El menor '+criterion+' indica el mejor ajuste relativo. ':
      'Con MOM o PWM el mínimo es orientativo. Usa MLE para comparar formalmente los criterios. ')+
    'Δ mide la diferencia con el mínimo. El resaltado no implica que el modelo supere las pruebas. '+
    'Rechazo si p ≤ '+val('alpha')+'. El guion indica un valor no disponible.</p></section>';
}

// Plot the estimated curve independently of the two percentile limits.
function returnLevels(fit,unit) {
  const {levels,lower,upper,count} = fit;
  const periods = [2,5,10,20,50,100], confidence = label('confidence');
  const band = [...lower,...upper].every(Number.isFinite);
  const values = band?[...levels,...lower,...upper]:levels;
  const min = Math.min(...values), range = Math.max(...values)-min || 1;
  const x = i=>104+520*Math.log(periods[i]/2)/Math.log(50);
  const y = v=>232-208*(v-min)/range;
  const points = a=>a.map((v,i)=>x(i)+','+y(v));
  const ticks = Array.from({length:5},(_,i)=>{
    const v = min+range*i/4;
    return '<path d="M104 '+y(v)+'h520"/><text x="94" y="'+(y(v)+5)+'" text-anchor="end">'+fmt(v,3)+'</text>';
  }).join('');
  const curve = '<svg viewBox="0 0 660 302" role="img" aria-label="Nivel de retorno en '+unit+(band?' con intervalo de confianza del '+confidence:'')+'">'+
    ticks+(band?'<polygon points="'+[...points(lower),...points(upper).reverse()].join(' ')+'"/>':'')+
    '<polyline points="'+points(levels).join(' ')+'"/>'+
    periods.map((t,i)=>'<circle cx="'+x(i)+'" cy="'+y(levels[i])+'" r="4"/>'+
      '<text text-anchor="middle" x="'+x(i)+'" y="260">'+t+'</text>').join('')+
    '<text text-anchor="middle" x="364" y="291">Período de retorno (años) · escala logarítmica</text></svg>';
  return '<section id="returnLevels"><h2>Niveles de retorno · '+unit+'</h2>'+
    '<p class="hint">'+label('family')+' · '+label('method')+' · '+label('tail')+' desde '+label('annualMonth').toLowerCase()+
    '. '+count+' de '+val('replicas')+' réplicas válidas. '+(band?'La banda muestra el IC puntual del '+confidence+
    ' por bootstrap paramétrico.':'Se omiten los intervalos porque falló al menos la mitad de los reajustes.')+'</p>'+
    (band && count<0.95*Number(val('replicas'))?'<p class="fitWarning">Más del 5 % de los reajustes falló. Intervalo exploratorio condicionado a los reajustes válidos. La cobertura real puede ser inferior a la nominal.</p>':'')+
    '<div class="returnPlot">'+curve+'</div>'+
    table(['T (años)','Estimación','Inferior · '+confidence,'Superior · '+confidence],
      periods.map((t,i)=>[t,fmt(levels[i],3),fmt(lower[i],3),fmt(upper[i],3)]))+'</section>';
}

// Changing the displayed family, test, significance or ranking reuses the same simulations.
function renderFits() {
  qq?.destroy();
  qq = null;
  const {fits,data,unit,low} = annualFits;
  const family = val('family'), method = val('method'), test = val('test');
  const fit = fits.find(row=>row.family===family);
  const comparison = fitComparison(fits);
  $('fit').hidden = false;
  if (fit.error) {
    $('fit').innerHTML = '<h2>Sin ajuste · '+label('family')+'</h2><p class="hint"></p>'+comparison;
    $('fit').querySelector('p').textContent = fit.error;
    return;
  }
  const {ks,ad,pks,pad,nks,nad,AIC,AICc,BIC,params,fitted} = fit;
  const names = {gev:['μ','σ','k = −ξ'],lp:['μ ln','σ ln','Asimetría g de ln(X)'],ln:['μ ln','σ ln'],
    ln3:['Umbral γ','μ ln(X − γ)','σ ln(X − γ)'],pe3:['μ','σ','Asimetría g'],norm:['μ','σ']}[family];
  const decision = p=>!Number.isFinite(p)?'No concluyente':
    p<=parseInt(val('alpha'))/100?'Se rechaza H₀':'No se rechaza H₀';
  const tests = [['Kolmogorov–Smirnov · D',ks,pks,nks],['Anderson–Darling · A²',ad,pad,nad]];
  const diagnostics = tests.map(([name,stat,p,n])=>[name,fmt(stat,5),fmt(p,4),fmt(Math.sqrt(p*(1-p)/n),3),n+'/'+val('replicas'),decision(p)]);
  const notes = [Number.isFinite(pks) && Number.isFinite(pad) && decision(pks)!==decision(pad)?
    'Las pruebas difieren. La decisión del encabezado corresponde a la prueba seleccionada.':'',
    family==='gev' && low?'Parámetros de −X.':'',
    family==='ln3' && method==='mle'?'Se estima un máximo local interior.':'',
    new Set(data).size<data.length?'Hay empates. Interpreta las pruebas con cautela.':'',
    !Number.isFinite(pks) || !Number.isFinite(pad)?'Sin decisión cuando faltan réplicas válidas o precisión numérica.':''].join(' ');
  $('fit').innerHTML = `<small>${label('family')} · ${label('method')}</small>
    <h2>${decision(test==='ks'?pks:pad)} · ${label('test')}</h2>
    <p class="hint">H₀ · Los extremos siguen la distribución seleccionada. Se rechaza si p ≤ α = ${val('alpha')}. ${notes}</p>
    <h2>Parámetros estimados</h2>${table(names,[params.map(v=>fmt(v,6))])}
    <h2>Bondad de ajuste e información</h2>
    ${table(['Prueba','Estadístico','p','EE de p','Réplicas','Decisión'],diagnostics)}
    ${table(['AIC','AICc','BIC'],[[fmt(AIC,3),fmt(AICc,3),fmt(BIC,3)]])}
    ${comparison}
    <h2>Cuantiles observados y ajustados</h2>
    <p class="hint">Cada punto representa un año. La línea diagonal indica coincidencia entre los cuantiles del modelo y los observados, ordenados con posiciones de Weibull.</p>
    <div id="qq"></div>
    ${returnLevels(fit,unit)}
    <p class="hint">Probabilidad anual de ${low?'no excedencia':'excedencia'} de 1/T. Los niveles para T mayor que el registro son extrapolaciones.</p>`;
  const ordered = [...data].sort((a,b)=>a-b);
  const limits = [Math.min(...ordered,...fitted), Math.max(...ordered,...fitted)];
  qq = new Dygraph($('qq'),fitted.map((x,i)=>[x,x,ordered[i]]),{
    labels:['Ajustado','Referencia','Observado'],colors:['#ca652b','#007c82'],
    xlabel:'Ajustado · '+unit, ylabel:'Observado · '+unit,
    dateWindow:limits, valueRange:limits, gridLineColor:'#deeaef',
    series:{Observado:{drawPoints:true,pointSize:3,strokeWidth:0}}
  });
}

async function hydro(columns,start) {
  const climate = tab === 'climate';
  const mode = climate ? 'climate' : val('view');
  const ids = climate ? selected.map(s=>({p:'pcp',t:'tmean',tx:'tmx',tn:'tmn'})[s.key]) : ['p','q'];
  if (columns[0].values.length < 3) throw new Error('Selecciona un intervalo de al menos tres días.');
  status('Preparando el gráfico en R · La primera carga incluye hydroTSM…');
  const canvas = document.createElement('canvas');
  canvas.className = 'figure';
  const counts = await runR('course.plot(mode, first, values, ids, month, solid, details=TRUE)',
    {mode, first:iso(start), values:columns.flatMap(c=>c.values), ids, month:Number(val('month')), solid:Number(val('solid'))}, canvas);
  $('chart').className = 'plot';
  $('chart').append(canvas);
  $('zoom').hidden = true;
  $('download').textContent = '↓ PNG';
  $('download').onclick = ()=>saveFigure(canvas,[mode,...selected.map(s=>s.id)]);
  const description = climate ? 'Precipitación mensual media y temperatura diaria media. Azul oscuro: precipitación con Tmedia ≤ '+fmt(Number(val('solid')))+' °C. ' +
    (val('temperature')==='tn,tx'?'Tmedia = (Tmín + Tmáx) / 2.':'') :
    'Medianas de la lluvia acumulada y del caudal medio por mes. Las barras de error y la banda muestran los cuartiles.';
  const months = 'Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov Dic'.split(' ');
  const order = months.map((m,i)=>(i+Number(val('month'))-1)%12);
  const names = climate?['P (mm)','Tmín (°C)','Tmedia (°C)','Tmáx (°C)']:['P (mm)','Q (m³/s)'];
  const means = order.map(i=>[months[i],...names.map((_,j)=>fmt(counts[12*(j+1)+i]))]);
  const note = mode==='original'?fmt(counts.at(-1))+' días con mediciones simultáneas.':description;
  $('summary').innerHTML = '<h2>Meses completos en común</h2><p class="hint">'+note+'</p>'+
    table(order.map(i=>months[i]),[order.map(i=>counts[i])])+
    '<h2>Medias mensuales</h2><p class="hint">Cada mes completo tiene el mismo peso. Se promedian los totales mensuales de lluvia y las medias mensuales de las demás variables. El guion indica datos no disponibles.</p>'+
    '<div class="normals">'+table(['Mes',...names],means)+'</div>';
  $('summary').hidden = false;
}

async function run() {
  clear();
  const start = Date.parse(val('from')), end = Date.parse(val('to'));
  if (tab==='series' && val('variable')==='p' && Number(val('dry'))>Number(val('wet')))
    return status('El umbral seco no puede superar al húmedo.',true);
  if (!(start <= end)) return status('Revisa el orden de las fechas.',true);
  $('fields').disabled = true;
  tabs.forEach(b=>b.disabled=true);
  status('Leyendo observaciones…');
  try {
    if (tab==='indices') {
      await buildSheet(start,end);
      return;
    }
    const columns = await Promise.all(selected.map(s=>load(s,start,end)));
    const s = selected[0], unit = s.unit === 'm3/s'?'m³/s':s.unit;
    const paired = tab === 'pq' || tab === 'climate';
    $('kicker').textContent = paired ? (tab==='pq'?'hydroTSM · plot_pq':'hydroTSM · climograph') :
      variables[s.key]+' · '+unit+(tab==='extremes'?' · '+label('tail'):'');
    $('heading').textContent = tab==='pq' ? 'P · '+s.name+' / Q · '+selected[1].name :
      tab==='climate' && selected[1].id!==s.id ? 'P · '+s.name+' / T · '+selected[1].name : s.name;
    $('meta').textContent = [...new Set(selected.map(st=>st.id))].join(' / ')+' · '+display(start)+' – '+display(end);
    const flagged = columns.reduce((sum,col)=>sum+col.flagged,0);
    $('note').textContent = flagged ? fmt(flagged)+' lecturas excluidas por el filtro de plausibilidad.' : '';
    $('download').textContent = '↓ CSV';
    $('chartPanel').hidden = false;
    if (tab==='idf') {
      $('download').hidden = true;
      await drawIDF(columns[0].values,s,start);
      $('download').hidden = false;
    } else if (paired) {
      $('download').hidden = true;
      await hydro(columns,start);
      $('download').hidden = false;
    } else {
      $('download').hidden = false;
      const rows = columns[0].values.map((x,i)=>[new Date(start+i*day),Number.isFinite(x)?x:null]);
      if (tab==='extremes') await extremes(rows,unit,s);
      else await explore(rows,unit,s);
    }
    status('');
  } catch (error) {
    if (!graph && $('summary').hidden) $('chartPanel').hidden = true;
    status(error.message.replace(/^Error in `[^`]*`: /,''),true);
    console.warn(error.message);
  } finally {
    $('fields').disabled = false;
    tabs.forEach(b=>b.disabled=false);
  }
}

async function init() {
  catalog = await (await fetchFile('data/stations.json')).json();
  options('variable',Object.entries(variables),'q');
  $('fields').disabled = false;
  $('controls').onsubmit = event => { event.preventDefault(); run(); };
  $('fit').onclick = event=>{
    const button = event.target.closest('button[data-family]');
    if (!button) return;
    $('family').value = button.dataset.family;
    showCDF();
    renderFits();
    $('cdf').scrollIntoView({block:'start'});
  };
  $('controls').onchange = event => {
    if (tab==='extremes') {
      const id = event.target.id;
      if (id==='family' || id==='tail') showCDF();
      if (annualFits && ['family','criterion','alpha','test'].includes(id)) return renderFits();
    }
    if (event.target.type==='date') [...$('period').children].forEach(b=>b.setAttribute('aria-pressed',false));
    if (event.target.type!=='search' && event.target.id!=='index') clear();
  };
  // Each monthly plot starts in April and remembers its own manual override.
  const startMonths = {climate:'4', pq:'4'};
  const radii = {climate:'25', pq:'25'};
  options('month','Enero Febrero Marzo Abril Mayo Junio Julio Agosto Septiembre Octubre Noviembre Diciembre'.split(' ').map((name,i)=>[String(i+1),name]),startMonths.climate);
  options('annualMonth',Array.from($('month').options,o=>[o.value,o.text]),'1');
  $('month').onchange = ()=>{ startMonths[tab] = val('month'); };
  $('index').onchange = indexChanged;
  $('param').onchange = ()=>{
    if ($('param').validity.valid) indexParameters.set(val('index'),Number(val('param')));
  };
  $('auto').onchange = $('temperature').onchange = $('radius').onchange = ()=>{
    if ($('radius').validity.valid) radii[tab] = val('radius');
    pairStations(false);
    datesChanged();
  };
  $('variable').onchange = configure;
  $('view').onchange = datesChanged;
  $('plotType').onchange = ()=>{
    if (val('plotType')==='interactive' && val('scale')==='both') $('scale').value='daily';
    if (val('plotType')==='all') $('scale').value='both';
  };
  $('scale').onchange = ()=>{
    if (val('scale')==='both' && val('plotType')==='interactive') $('plotType').value='all';
  };
  tabs.forEach(button=>button.onclick=()=>{
    if (['series','extremes'].includes(tab) && val('stationCode')) lastStation[val('variable')] = val('stationCode');
    if (tab==='pq' && val('otherCode')) lastStation.q = val('otherCode');
    if (['climate','pq','idf'].includes(tab) && val('stationCode')) lastStation.p = val('stationCode');
    if (tab==='indices' && val('stationCode')) lastStation[val('variable')] = val('stationCode');
    tab = button.dataset.tab;
    if (startMonths[tab]) {
      $('month').value = startMonths[tab];
      $('radius').value = radii[tab];
    }
    $('auto').checked = true;
    tabs.forEach(b=>b.setAttribute('aria-pressed',b===button));
    configure();
    if (!$('run').disabled && $('controls').checkValidity()) run();
  });
  configure();
  await run();
}
init().catch(error=>status(error.message,true));

async function drawIDF(p,s,start) {
  if (p.length<3650) throw new Error('Selecciona al menos diez años para ajustar la GEV.');
  status('Calculando máximos móviles y ajustando tres distribuciones GEV en R…');
  const periods = [1,2,5,10,25,50,100,500];
  const ari = val('return')==='ari', unit = label('rate');
  const values = await runR('idf(p, first, coverage, ari)',{p,first:iso(start),coverage:Number(val('idfCover')),ari});
  const counts = [0,9,18].map(i=>values[i]);
  const rows = [1,2,3].map((d,i)=>[d,...values.slice(9*i+1,9*i+9).map(x=>Number.isFinite(x)?x/Number(val('rate')):null)]);
  const columns = periods.map((t,i)=>i+1).filter(i=>rows.some(row=>row[i]!=null));
  if (!columns.length) throw new Error('Sin intensidades físicas. Revisa los datos de la estación.');
  $('kicker').textContent = 'Intensidad · duración · frecuencia / GEV';
  $('heading').textContent = 'Curvas IDF · '+s.name;
  $('zoom').hidden = false;
  $('chart').className = '';
  graph = new Dygraph($('chart'),rows.map(row=>[row[0],...columns.map(i=>row[i])]),{
    labels:['Días',...columns.map(i=>'T = '+periods[i-1])],labelsDiv:$('legend'),legend:'always',
    colors:['#007e83','#064f77','#4d81c2','#6442a6','#984c87','#c64242','#d17d11','#62462d'],
    drawPoints:true,pointSize:4,strokeWidth:2,xlabel:'Duración (días)',ylabel:unit,
    dateWindow:[0.96,3.04],axes:{x:{ticker:()=>[1,2,3].map(v=>({v,label:String(v)}))},
      y:{valueFormatter:v=>fmt(v,3)}}});
  $('reset').onclick = ()=>graph.resetZoom();
  const detail = periods.map((t,i)=>[t,...rows.map(r=>fmt(r[i+1],3))]);
  const crossing = periods.some((t,i)=>rows.slice(1).some((r,j)=>r[i+1]!=null && rows[j][i+1]!=null && r[i+1]>rows[j][i+1]));
  $('summary').innerHTML = '<h2>Intensidad media · '+unit+'</h2>'+
    '<p class="hint">GEV · L-momentos · '+label('return')+'. Años usados para 1, 2 y 3 días: '+counts.join(' / ')+'.</p>'+
    table(['T (años)','1 día','2 días','3 días'],detail)+
    '<p class="hint">'+(ari?'F = exp(−1/T). Para T = 1 la probabilidad anual de excedencia es 63,2 %.':
    'F = 1 − 1/T. Para T = 1 no existe cuantil interior.')+
    ' Los guiones indican cuantiles no disponibles o negativos. T mayores que los años usados son extrapolaciones, especialmente 500 años.'+
    (crossing?' Los ajustes independientes producen intensidades no monótonas. Revisa los máximos antes de interpretar.':'')+'</p>';
  $('summary').hidden = false;
  $('download').onclick = ()=>download(['T_anios,1d_'+unit+',2d_'+unit+',3d_'+unit,
    ...periods.map((t,i)=>[t,...rows.map(r=>r[i+1])].join(','))].join('\n'),s.id+'-IDF-'+val('return'));
}

// Load each available series once, without restricting precipitation to the
// shorter temperature record (or vice versa).
async function buildSheet(start,end) {
  const first = Number(val('baseFrom')), last = Number(val('baseTo'));
  if (first>last) throw new Error('Revisa el orden de los años de referencia.');
  const station = selected[0], records = {}, failures = {};
  await Promise.all(selected.map(async s=>{
    const origin = Date.parse(s.start), end = Date.parse(s.end);
    try {
      const {values} = await load(s,origin,end);
      records[s.key] = {values,origin,end};
    } catch (error) {
      failures[s.key] = error.message;
    }
  }));
  const estimated = !lookup('t',station.id) && !!(records.tn && records.tx);
  // Climpact defines the EHF mean as the midpoint of TX and TN when available.
  let heatRecords = records;
  if (records.tn && records.tx) {
    const {tn,tx} = records;
    const origin = Math.max(tn.origin,tx.origin), until = Math.min(tn.end,tx.end);
    const values = Array.from({length:1+(until-origin)/day},(_,i)=>
      (tn.values[i+(origin-tn.origin)/day]+tx.values[i+(origin-tx.origin)/day])/2);
    if (until>=origin) {
      const midpoint = {values,origin,end:until};
      if (estimated) records.t = midpoint;
      heatRecords = {...records,t:midpoint};
    }
  }
  const entries = new Map(), missing = new Map();
  const defs = [...$('index').options].map(o=>indices[o.value]);
  const group = id=>id.startsWith('SP') ? 'Sequía' : id.includes('_') ? 'Olas de calor y frío' :
    indices[id].keys.includes('p') ? 'Precipitación' : 'Temperatura';
  // Defer the webR calculations until the other indicators are ready.
  const ordered = [...defs].sort((a,b)=>Number(a.id.startsWith('SP'))-Number(b.id.startsWith('SP')));
  let tick = 0;
  for (const [i,def] of ordered.entries()) {
    const {id,keys} = def;
    if (performance.now()-tick>100 || id.startsWith('SP')) {
      status('Calculando ficha · '+(i+1)+' de '+defs.length+' · '+id+(id.startsWith('SP')?' en R…':'…'));
      await new Promise(resolve=>setTimeout(resolve,0));
      tick = performance.now();
    }
    try {
      const absent = keys.find(k=>!records[k]);
      if (absent) throw new Error(failures[absent] || 'Falta una serie de temperatura válida.');
      const param = indexParameters.get(id) ?? def.param?.[1];
      const midpoint = id.endsWith('_EHF') && def.period==='year' && heatRecords!==records;
      const result = await indexSeries(def,midpoint?heatRecords:records,start,end,station.lat,first,last,param);
      result.midpoint = midpoint;
      entries.set(id,{...result,group:group(id)});
      if (!result.calendar && !result.valid.length) missing.set(id,'Solo hay datos mensuales. Elige el índice para verlos.');
    } catch (error) {
      missing.set(id,error.message);
    }
  }
  sheet = {station,entries,missing,first,last,start,end,estimated};
  const ready = [...entries.values()].filter(item=>item.valid.length);
  if (ready.length) {
    status('Calculando tendencias anuales en R…');
    try {
      await calculateTrends(ready);
    } catch (error) {
      console.warn(error.message);
      sheet.trendError = true;
    }
  }
  $('sheetName').textContent = station.name+' · '+station.id;
  $('sheetMeta').textContent = display(start)+' – '+display(end)+' · Base '+first+'–'+last+
    (estimated?' · Tmedia estimada con Tmín y Tmáx':'');
  $('sheet').hidden = false;
  // A reference calendar has no annual observations or trend.
  const cards = [...entries.values()].filter(r=>r.valid.length || r.calendar);
  const groups = [...new Set(cards.map(item=>item.group))];
  options('familyFilter',[['','Todos ('+cards.length+')'],...groups.map(g=>[g,g+' ('+cards.filter(r=>r.group===g).length+')'])],'');
  $('indexClass').value = '';
  $('indexClass').onchange = $('familyFilter').onchange = ()=>renderCards(cards);
  $('trendAlpha').onchange = $('trendCorrection').onchange = ()=>{
    renderCards(cards);
    showIndex(val('index'),$('monthlyMode').getAttribute('aria-pressed')==='true');
  };
  $('familyFilter').disabled = !cards.length;
  $('sheetCSV').disabled = !ready.length;
  $('sheetCSV').onclick = ()=>exportSheet(ready);
  renderCards(cards);
  const reasons = new Map();
  for (const [id,reason] of missing) {
    if (!reasons.has(reason)) reasons.set(reason,[]);
    reasons.get(reason).push(indices[id].code+' ('+indices[id].group+')');
  }
  $('unavailable').hidden = !missing.size;
  $('unavailable').open = !ready.length;
  $('unavailable').querySelector('summary').textContent = 'Sin media anual ('+missing.size+') · Ver motivos';
  $('unavailable').querySelector('div').replaceChildren(...[...reasons].map(([reason,ids])=>{
    const line = document.createElement('p');
    line.textContent = ids.join(', ')+' — '+reason;
    return line;
  }));
  showIndex(val('index'));
}

// Transfer only complete year/value pairs, once per station. Keep full
// precision for the tests, line coordinates and downloads.
async function calculateTrends(items) {
  const rows = items.flatMap(item=>item.valid);
  const year = rows.map(row=>row[0].getUTCFullYear());
  const x = rows.map(row=>row[1]);
  const counts = items.map(item=>item.valid.length);
  const results = await runR('station.trends(year, x, counts)',{year,x,counts});
  if (results.length!==6*items.length) throw new Error('Resultados de tendencia incompletos.');
  items.forEach((item,i)=>{
    const [slope,level,s,tau,p,bh] = results.slice(i*6,i*6+6);
    const first = item.valid[0][0].getUTCFullYear();
    const last = item.valid.at(-1)[0].getUTCFullYear();
    item.trend = {slope,level,s,tau,p,bh,first,last};
  });
}

function fittedValue(trend,date) {
  const year = date.getUTCFullYear();
  if (!Number.isFinite(trend?.slope) || year<trend.first || year>trend.last) return null;
  return trend.level+trend.slope*(year-trend.first);
}

const adjusted = ()=>val('trendCorrection')==='bh';
const testP = trend=>adjusted()?trend.bh:trend.p;
const significant = trend=>Number.isFinite(testP(trend)) && testP(trend)<=Number(val('trendAlpha'));
const slopeUnit = unit=>unit==='%'?'pp':unit.includes('/')?'('+unit+')':unit;
const signed = x=>(x>0?'+':'')+(x!==0 && Math.abs(x)<0.0001?x.toExponential(2).replace('.',','):fmt(x,4));
const pText = p=>p<0.0001?'&lt; 0,0001':'= '+fmt(p,4);

function trendLabel({trend,valid}) {
  if (!trend) return 'Tendencia no disponible';
  if (valid.length<2) return 'Faltan años';
  if (!Number.isFinite(trend.tau)) return 'Serie constante';
  if (valid.length<3) return 'Solo dos años';
  if (!significant(trend)) return 'No significativa';
  return trend.s>0?'Aumento significativo':'Descenso significativo';
}

function trendCard(item) {
  const {trend:t,def} = item;
  const badge = t && significant(t)?' significant':'';
  const slope = Number.isFinite(t?.slope)?'Sen '+signed(t.slope)+' '+slopeUnit(def.unit)+'/año':'';
  return '<span class="trendCard'+badge+'"><span>'+slope+'</span><span>'+trendLabel(item)+'</span></span>';
}

function renderTrend(item) {
  const {trend:t,valid,def} = item;
  const panel = $('trendPanel');
  panel.className = '';
  if (!Number.isFinite(t?.slope)) {
    panel.textContent = t?'Se necesitan dos años válidos para estimar la pendiente de Sen.':'Tendencia no disponible.';
    return;
  }
  const unit = slopeUnit(def.unit);
  const tested = Number.isFinite(t.p);
  if (significant(t)) panel.className = 'significant';
  const method = valid.length<10?'exacta':'aproximación normal';
  const stats = tested ? 'S = '+t.s+' · τ<sub>b</sub> = '+fmt(t.tau,3)+' · p '+pText(t.p)+
    (adjusted()?' · p ajustado '+pText(t.bh):'') : 'Prueba no aplicable';
  panel.innerHTML = '<div><b>Pendiente de Sen</b><strong>'+signed(t.slope)+' '+unit+'/año</strong>'+
    '<span>'+signed(10*t.slope)+' '+unit+'/década</span></div>'+
    '<div><b>Mann–Kendall · '+valid.length+' años</b><strong>'+trendLabel(item)+'</strong>'+
    '<span>'+stats+'</span></div>'+
    '<div><b>'+t.first+'–'+t.last+'</b><span>'+(tested?'Prueba bilateral · '+method+
    '<br>α = '+label('trendAlpha')+(adjusted()?' · Ajuste BH':' · Por índice'):
    'Se requieren al menos tres años con variación.')+'</span></div>';
}

// Preserve missing years as gaps, including in the small charts.
function sparkline({annual,valid,trend}) {
  const values = valid.map(r=>r[1]);
  const fitted = Number.isFinite(trend?.slope);
  if (fitted) values.push(trend.level,fittedValue(trend,valid.at(-1)[0]));
  const low = Math.min(...values), high = Math.max(...values);
  const y = x=>high===low?15:27-24*(x-low)/(high-low);
  const start = annual[0][0].getUTCFullYear();
  const width = annual.at(-1)[0].getUTCFullYear()-start;
  const pos = year=>width?2+80*(year-start)/width:42;
  const points = annual.map(([date,x])=>x===null?null:[pos(date.getUTCFullYear()),y(x)]);
  const path = points.map((p,i)=>p?(points[i-1]?'L':'M')+p.join(' '):'').join(' ');
  const isolated = points.map((p,i)=>p && !points[i-1] && !points[i+1]?
    '<circle cx="'+p[0]+'" cy="'+p[1]+'" r="1.5"/>':'').join('');
  const line = fitted?'<path stroke="#7545b5" stroke-dasharray="'+(significant(trend)?'none':'3 3')+
    '" d="M'+pos(trend.first)+' '+y(trend.level)+'L'+pos(trend.last)+' '+y(fittedValue(trend,valid.at(-1)[0]))+'"/>':'';
  return '<svg viewBox="0 0 84 30" aria-hidden="true"><path d="'+path+'"/>'+isolated+line+'</svg>';
}

function renderCards(ready) {
  const group = val('familyFilter');
  const category = val('indexClass');
  const visible = ready.filter(r=>(!group || r.group===group) && (!category || r.def.core===(category==='core')));
  const colors = {'Precipitación':'#18609b','Sequía':'#845518','Temperatura':'#ac481f','Olas de calor y frío':'#734695'};
  const tested = visible.filter(item=>Number.isFinite(item.trend?.p));
  const count = tested.filter(item=>significant(item.trend)).length;
  $('trendCount').textContent = sheet.trendError?'No se pudieron calcular las tendencias en R. Vuelve a calcular la ficha.':
    tested.length?count+' de '+tested.length+' tendencias significativas':'Sin series aptas para la prueba';
  $('sheetCount').textContent = ready.length && !visible.length ? 'Sin resultados para estos filtros.' : ready.length ? 'La recta de Sen en violeta es continua si la tendencia es significativa y discontinua en los demás casos. Selecciona un índice para ver la prueba de Mann–Kendall.' :
    'Sin años válidos. Amplía el período o revisa la base de referencia.';
  $('cards').replaceChildren(...visible.map(item=>{
    const {def,average,valid,param} = item;
    const btn = document.createElement('button');
    btn.dataset.index = def.id;
    btn.style.setProperty('--accent',colors[item.group]);
    btn.setAttribute('aria-pressed',def.id===val('index'));
    const range = item.calendar ? sheet.first+'–'+sheet.last : valid[0][0].getUTCFullYear()+(valid.length>1?'–'+valid.at(-1)[0].getUTCFullYear():'');
    btn.title = def.group+' · '+def.title+' · '+range;
    const title = def.id==='Rnnmm'?'Días con P ≥ '+fmt(param)+' mm':
      def.param?.[3]?def.title+' · '+param+' días':def.title+(def.param?' · '+fmt(param)+' °C':'');
    btn.innerHTML = item.calendar ?
      '<span class="row"><b>'+def.code+'</b><span class="count">'+range+'</span></span><span class="caption"></span><strong>365 días</strong><span class="count">Calendario de referencia</span>' :
      '<span class="row"><b>'+def.code+'</b><span class="count">'+valid.length+(valid.length===1?' año':' años')+' · '+range+
      '</span></span><span class="caption"></span><span class="row"><strong>'+fmt(average,def.unit==='σ'?3:2)+
      ' <span class="unit">'+def.unit+'</span></strong>'+sparkline(item)+'</span>'+trendCard(item);
    btn.querySelector('.caption').textContent = title;
    const badge = document.createElement('span');
    badge.className = 'classification'+(def.core?' core':'');
    badge.textContent = def.group;
    btn.append(badge);
    btn.onclick = ()=>{
      $('index').value = def.id;
      indexChanged();
      $('chartPanel').scrollIntoView({block:'start'});
    };
    return btn;
  }));
}

// Export the unrounded annual values alongside the mean for reproducibility.
function exportSheet(ready) {
  const years = [...new Set(ready.flatMap(r=>r.annual.map(row=>row[0].getUTCFullYear())))].sort();
  const rows = ready.map(({def,annual,average,param,valid,trend:t})=>{
    const values = new Map(annual.map(([date,x])=>[date.getUTCFullYear(),x]));
    return [sheet.station.id,def.id,def.unit,param,def.base?sheet.first:'',def.base?sheet.last:'',
            valid.length,average,...years.map(y=>values.get(y)),slopeUnit(def.unit)+'/año',
            t?.slope,t?.first,t?.level,t?.s,t?.tau,t?.p,t?.bh,val('trendAlpha'),val('trendCorrection'),
            Number.isFinite(t?.p)?Number(significant(t)):null,def.code,def.group].map(v=>Number.isNaN(v)?'':v).join(',');
  });
  download([['codigo','indice','unidad','parametro','base_desde','base_hasta','anios_validos','media',...years,
    'unidad_sen','pendiente_sen','primer_anio','sen_primer_anio','S','tau_b','p_mk','p_bh','alfa','ajuste','significativa','codigo_indice','clasificacion'].join(','),
            ...rows].join('\n'),sheet.station.id+'-indices-extremos-anual');
}

function showIndex(id,monthly=false) {
  graph?.destroy();
  graph = null;
  const item = sheet.entries.get(id);
  for (const card of $('cards').children) card.setAttribute('aria-pressed',card.dataset.index===id);
  $('chartPanel').hidden = $('summary').hidden = !item;
  if (!item) return status(id+' · '+sheet.missing.get(id),true);
  status('');
  const {station,estimated,first,last} = sheet;
  const {def,valid,average,param} = item;
  const {unit,period} = def;
  if (item.calendar) {
    $('indexTools').hidden = $('trendPanel').hidden = true;
    $('download').hidden = false;
    $('download').textContent = '↓ CSV';
    $('kicker').textContent = def.code+' · '+def.group;
    $('heading').textContent = def.title+' · '+station.name;
    $('meta').textContent = station.id+' · Base '+first+'–'+last;
    $('note').textContent = 'Percentil 95 en ventanas centradas de cinco días. El 29 de febrero usa el umbral del 28. Este calendario no tiene tendencia anual.';
    draw(item.calendar,id,unit,false,false);
    const stamp = d=>iso(d).slice(5);
    $('summary').innerHTML = '<details><summary>Consultar los 365 umbrales</summary>'+
      table(['Mes-día','P95 (°C)'],item.calendar.map(([d,x])=>[stamp(d),fmt(x,3)]))+'</details>';
    $('download').onclick = ()=>download(['mes_dia,TX95t,base_desde,base_hasta,clasificacion',
      ...item.calendar.map(([d,x])=>[stamp(d),x,first,last,def.group].join(','))].join('\n'),station.id+'-'+id);
    return;
  }
  monthly ||= !valid.length;
  const output = monthly ? item.monthly : item.annual;
  const stamp = date=>iso(date).slice(0,monthly?7:4);
  $('indexTools').hidden = $('download').hidden = false;
  $('annualMode').disabled = !valid.length;
  $('monthlyMode').hidden = !item.monthly.some(r=>r[1]!==null);
  $('annualMode').setAttribute('aria-pressed',!monthly);
  $('monthlyMode').setAttribute('aria-pressed',monthly);
  $('annualMode').onclick = ()=>showIndex(id);
  $('monthlyMode').onclick = ()=>showIndex(id,true);
  $('meanLine').hidden = monthly;
  $('meanLine').textContent = 'Media anual · '+fmt(average,4)+' '+unit;
  $('kicker').textContent = 'Evolución '+(monthly?'mensual':'anual')+' · '+def.code+' / '+unit+' · '+def.group;
  $('heading').textContent = def.title+' · '+station.name;
  $('meta').textContent = station.id+' · '+display(sheet.start)+' – '+display(sheet.end)+
    (period==='summer'?' · Noviembre a marzo':period==='south'?' · Julio a junio':'');
  $('note').textContent = ((estimated || item.midpoint) && def.keys.includes('t')?'Tmedia = (Tmín + Tmáx) / 2. ':'')+
    (def.base?'Referencia '+first+'–'+last+'. ':'')+(def.param?def.param[0]+' = '+param+'. ':'')+
    (id.startsWith('SP')?(monthly?'':'Media de 12 índices mensuales válidos por año. ')+
      'Acumulaciones de meses completos. Ajuste por mes con ≥10 valores de referencia. '+
      (id.startsWith('SPEI')?'ETP de Thornthwaite con índice térmico de referencia. Distribución logística generalizada.':'Gamma mixta con masa en cero.'):
    id.endsWith('p') && id.startsWith('T')?'Ventana de 5 días y bootstrap de Zhang dentro de la base.':
    id.endsWith('_EHF') && period==='year'?'Cada EHF positivo incluye los dos días anteriores. Una ola que cruza el 1 de enero cuenta en ambos años. La severidad divide el EHF por el P85 de los EHF positivos de la base.':
    id.includes('_')?'Rachas ≥ 3 días. TX90 y TN90 usan excedencias de P90 en ventanas de 15 días. EHF y ECF usan 3 y 30 días previos.':
    period==='month'?'Los extremos, rangos y medias se calculan con las observaciones diarias de cada período.':
    'Se excluyen los años con más de 15 días sin datos. Las lagunas interrumpen las rachas.');
  const points = output.map(([date,x])=>[monthly?date:new Date(Date.UTC(date.getUTCFullYear(),0,1)),x]);
  $('trendPanel').hidden = monthly;
  if (!monthly) renderTrend(item);
  draw(points,def.code,unit,!monthly,false,monthly?undefined:average,monthly?null:item.trend);
  const detail = output.map(([date,x,missing])=>[stamp(date),fmt(x,4),missing]);
  const periods = monthly ? (output.length===1?' mes':' meses') : (output.length===1?' año':' años');
  $('summary').innerHTML = '<h2>'+output.filter(r=>r[1]!==null).length+' de '+output.length+periods+' con resultado</h2>'+
    '<p class="hint">Se omiten los períodos parciales. El año indica el inicio del período. El guion indica datos insuficientes o índice indefinido.</p>'+
    table([monthly?'Mes':'Año',def.code+' ('+unit+')','Días no válidos'],detail);
  $('download').textContent = '↓ CSV';
  $('download').onclick = ()=>download(['periodo,'+id+' ('+unit+'),dias_no_validos'+(monthly?'':',sen_estimado')+',codigo_indice,clasificacion',
    ...output.map(([date,x,n])=>[stamp(date),x,n,...(monthly?[]:[fittedValue(item.trend,date)]),def.code,def.group].join(','))].join('\n'),
    station.id+'-'+id+(monthly?'-mensual':'-anual'));
}
