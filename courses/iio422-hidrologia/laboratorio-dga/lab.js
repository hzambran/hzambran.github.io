import {fetchFile, runR} from './engine.js';

import {indices,compute} from './indices.js';
const tempSites = new Map();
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
  indices:'Selecciona un índice para explorar su evolución.',
  extremes:'Analiza los extremos para comprobar cómo cambia el ajuste al variar la cobertura anual.'
};
const tabs = [...document.querySelectorAll('nav button')];
let catalog, tab = 'series', graph, qq, range, selected = [], climateStations;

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
  for (const id of ['chartPanel','summary','fit']) $(id).hidden = true;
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
function stationPicker(container, title, list, initial, key) {
  const input = container + 'Search', select = container + 'Code';
  $(container).innerHTML = `<label>${title}<input id="${input}" type="search" placeholder="Nombre, comuna o código"></label>
    <select id="${select}" required aria-label="${title}"></select><div class="stationInfo" id="${container}Info"></div>
    <button type="button" class="openMap" aria-haspopup="dialog" aria-label="${title} · Elegir en el mapa">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3zM9 3v15m6-12v15"/></svg>Elegir en el mapa</button>`;
  const normalize = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
  function filter() {
    const search = normalize(val(input).trim());
    const matches = list.filter(s => normalize([s.name,s.town,s.id].join(' ')).includes(search));
    options(select, matches.map(s => [s.id,s.name + ' · ' + s.id]), search ? val(select) : initial);
    $(container+'Info').textContent = matches.length ? '' : 'Sin coincidencias';
  }
  filter();
  $(input).oninput = () => { filter(); stationChanged(); };
  $(select).onchange = stationChanged;
  $(container).querySelector('.openMap').onclick = async () => {
    try {
      const {openMap} = await import('./map.js');
      await openMap({catalog, variables, tab, key, list, code:val(select), load, choose(id,variable,from,to) {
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
          stationChanged();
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

function closest(anchor,keys) {
  if (!anchor) return;
  let best, km = Infinity;
  for (const s of catalog[keys[0]]) {
    const dist = distance(anchor,s);
    if (dist>km || (dist===km && s.id!==anchor.id)) continue;
    const rows = [anchor,s,...keys.slice(1).map(k=>lookup(k,s.id))];
    if (rows.includes(undefined) || Math.max(...rows.map(r=>Date.parse(r.start))) >
                                    Math.min(...rows.map(r=>Date.parse(r.end)))) continue;
    best = s;
    km = dist;
  }
  return best;
}
const lookup = (key,id)=>catalog[key]?.find(s=>s.id===id);
const enabled = id=>$(id).checked;

function configure() {
  const pair = tab==='pq', climate = tab==='climate', index = tab==='indices';
  const variable = val('variable');
  const choices = Object.entries(variables).filter(([k])=>!index || !['q','w'].includes(k));
  options('variable',choices,choices.some(([k])=>k===variable)?variable:'p');
  $('varLabel').hidden = pair || climate || tab==='idf';
  $('tempLabel').hidden = $('solidLabel').hidden = !climate;
  $('viewLabel').hidden = !pair;
  $('autoLabel').hidden = !climate && !pair;
  $('autoText').textContent = climate?'Buscar la temperatura más cercana':'Buscar la precipitación más cercana al caudal';
  $('annual').hidden = tab!=='extremes';
  $('indices').hidden = !index;
  $('idf').hidden = tab!=='idf';
  $('other').replaceChildren();
  const key = pair || climate || tab==='idf' ? 'p' : val('variable');
  $('rain').hidden = tab!=='series' || key!=='p';
  const list = climate && !enabled('auto') ? climateStations : catalog[key];
  const initial = list.some(s=>s.id===lastStation[key]) ? lastStation[key] : '04710001';
  stationPicker('station',pair || climate || tab==='idf' ? 'Estación de precipitación' : 'Estación DGA',list,initial,key);
  if (pair) stationPicker('other','Estación de caudal',catalog.q,lastStation.q,'q');
  $('coverage').value = key==='w' ? 0 : 90;
  $('run').textContent = {series:'Actualizar gráfico', climate:'Construir climograma', idf:'Calcular curvas IDF',
                           indices:'Calcular índice', pq:'Comparar estaciones', extremes:'Analizar extremos'}[tab];
  stationChanged();
}

function stationChanged() {
  clear();
  const code = val('stationCode');
  $('match').textContent = '';
  if (tab==='climate') {
    const choices = [];
    tempSites.clear();
    const p = lookup('p',code);
    for (const [keys,name] of [['t','Media observada'],['tn,tx','Mínima, máxima y media estimada'],
                              ['t,tn,tx','Media observada, mínima y máxima']]) {
      const s = enabled('auto') ? closest(p,keys.split(',')) :
        keys.split(',').every(k=>lookup(k,code)) ? lookup(keys.split(',')[0],code) : null;
      if (s) {
        tempSites.set(keys,s);
        choices.push([keys,name+(enabled('auto')?' · '+fmt(distance(p,s))+' km':'')]);
      }
    }
    choices.sort((a,b)=>distance(p,tempSites.get(a[0]))-distance(p,tempSites.get(b[0])));
    options('temperature',choices,enabled('auto')?choices[0]?.[0]:val('temperature'));
  }
  if (tab==='pq') {
    const auto = enabled('auto');
    for (const el of $('station').querySelectorAll('select,input,button')) el.disabled = auto;
    if (auto) {
      const q = lookup('q',val('otherCode'));
      const p = closest(q,['p']);
      $('stationCode').value = p?.id || '';
      if (p) $('match').textContent = 'P · '+p.name+' · '+p.id+' · '+fmt(distance(p,q))+' km de Q';
    }
  }
  if (tab==='indices') {
    const key = val('variable');
    const available = k=>lookup(k,code) || (k==='t' && lookup('tn',code) && lookup('tx',code));
    const choices = Object.values(indices).filter(def=>def.keys.every(available) &&
      (def.keys.includes(key) || (key.startsWith('t') && !lookup('t',code) && def.keys.includes('t'))));
    options('index',choices.map(d=>[d.id,d.id+' · '+d.title]),val('index'));
    if (choices.length) return indexChanged();
  }
  datesChanged();
}

function indexChanged() {
  const def = indices[val('index')];
  if (!def) return;
  $('base').hidden = !def.base;
  $('paramLabel').hidden = !def.param;
  if (def.param) {
    const [title,value,min='',max=''] = def.param;
    $('paramName').textContent = title;
    Object.assign($('param'),{min,max,value,step:max?1:'any'});
  }
  $('definition').textContent = def.title+' · '+def.unit+' · '+
    ({year:'anual',month:'mensual',summer:'noviembre a marzo',south:'julio a junio'})[def.period];
  datesChanged();
}

function datesChanged() {
  clear();
  $('monthLabel').hidden = !(tab==='climate' || (tab==='pq' && val('view')==='monthly'));
  const temperature = val('temperature'), tempId = tempSites.get(temperature)?.id;
  const code = val('stationCode');
  const keys = tab==='climate' ? ['p',...temperature.split(',')] :
               tab==='pq' ? ['p','q'] : tab==='idf' ? ['p'] : tab==='indices' ?
               (indices[val('index')]?.keys || ['']).flatMap(k=>k==='t' && !lookup('t',code)?['tn','tx']:[k]) : [val('variable')];
  selected = keys.map(key=>{
    const container = tab==='pq' && key==='q' ? 'other' : 'station';
    const s = lookup(key,tab==='climate' && key!=='p'?tempId:val(container+'Code'));
    if (!s) return null;
    if (tab==='climate' && key!=='p') {
      const p = lookup('p',code);
      $('match').textContent = 'T · '+s.name+' · '+s.id+' · '+fmt(distance(p,s))+' km de P';
    } else $(container+'Info').textContent = [s.id,s.town,s.elevation==null?'':s.elevation+' m s. n. m.'].filter(Boolean).join(' · ');
    return {...s,key};
  });
  for (const el of $('fields').querySelectorAll('input[type=number]')) el.disabled = !!el.closest('[hidden]');
  $('run').disabled = true;
  $('period').replaceChildren();
  if (selected.includes(null)) return status('Busca otra estación por nombre, comuna o código.',true);
  range = [Math.max(...selected.map(s => Date.parse(s.start))), Math.min(...selected.map(s => Date.parse(s.end)))];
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
  d.setUTCFullYear(d.getUTCFullYear() - years);
  $('from').value = iso(years ? Math.max(d.getTime(),range[0]) : range[0]);
  $('to').value = iso(range[1]);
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

function summary(rows,unit) {
  const values = rows.map(row => row[1]).filter(Number.isFinite).sort((a,b) => a-b);
  const n = values.length;
  const mean = values.reduce((a,b) => a+b,0) / n;
  const sd = n > 1 ? Math.sqrt(values.reduce((sum,x) => sum+(x-mean)**2,0)/(n-1)) : NaN;
  const median = (values[Math.floor(n/2)] + values[Math.floor((n-1)/2)]) / 2;
  const stats = [['Observaciones',fmt(n)],['Sin datos',fmt(rows.length-n)],['Cobertura',fmt(100*n/rows.length,1)+' %'],
                 ['Media',fmt(mean)],['Mínimo',fmt(values[0])],['Mediana',fmt(median)],['Máximo',fmt(values.at(-1))],['Desv. estándar',fmt(sd)]];
  if (val('variable')==='p') {
    const dry = Number(val('dry')), wet = Number(val('wet'));
    const a = values.filter(x=>x<dry).length, b = values.filter(x=>x>=wet).length;
    stats.push(['Secos (< '+fmt(dry,4)+' mm)',fmt(a)],['Húmedos (≥ '+fmt(wet,4)+' mm)',fmt(b)],
               ['Intermedios',fmt(n-a-b)],['Frecuencia húmeda',fmt(100*b/n,1)+' %']);
  }
  $('summary').innerHTML = '<h2>Resumen del período · '+ unit +'</h2><div class="metrics">' +
    stats.map(([title,v]) => '<div>'+title+'<strong>'+v+'</strong></div>').join('') + '</div>';
  $('summary').hidden = false;
}

function draw(rows, title, unit, annual, well) {
  $('chart').className = '';
  $('zoom').hidden = false;
  const points = annual || well || rows.length < 30;
  graph = new Dygraph($('chart'),rows,{
    labels:['Fecha',title],labelsDiv:$('legend'),legend:'always',labelsUTC:true,
    dateWindow:rows.length === 1 ? [+rows[0][0]-day,+rows[0][0]+day] : null,
    colors:['#007c82'],strokeWidth:well && !annual ? 0 : 1.4,drawPoints:points,pointSize:3,
    fillGraph:!points,fillAlpha:0.16,gridLineColor:'#deeaef',gridLineWidth:1,
    showRangeSelector:rows.length>2 && !well,rangeSelectorHeight:38,rangeSelectorPlotStrokeColor:'#1a8186',
    rangeSelectorPlotFillColor:'#a8d7d7',rangeSelectorPlotFillGradientColor:'#e4f5f5',
    ylabel:unit, axes:{x:{valueFormatter:v => annual ? iso(v).slice(0,4) : display(v)},
                        y:{valueFormatter:v => fmt(v,4)+' '+unit,axisLabelWidth:48}}
  });
  $('reset').onclick = () => graph.resetZoom();
}

async function extremes(rows, unit, station) {
  const low = val('tail') === 'low';
  const years = new Map();
  for (const [date,x] of rows) {
    const year = date.getUTCFullYear();
    if (!years.has(year)) years.set(year,{year,n:0,value:null,date:''});
    const a = years.get(year);
    if (!Number.isFinite(x)) continue;
    if (!a.n || (low ? x < a.value : x > a.value)) {
      a.value = x;
      a.date = iso(date);
    }
    a.n++;
  }
  const all = [...years.values()];
  for (const a of all) {
    const days = (Date.UTC(a.year+1,0,1)-Date.UTC(a.year,0,1))/day;
    a.percent = 100*a.n/days;
    a.keep = a.n > 0 && a.percent >= Number(val('coverage'));
  }
  const data = all.filter(a => a.keep).map(a => a.value);
  const detail = all.map(a => [a.year,a.date,fmt(a.value,4),a.n,fmt(a.percent,1)+' %',a.keep?'Sí':'No']);
  $('summary').innerHTML = `<h2>${data.length} de ${all.length} años incluidos</h2>
    <p class="hint">Se aplica el umbral al año calendario completo. ${station.key==='w'?'Muestreo irregular de pozos. Los extremos observados pueden subestimar la variabilidad real.':''}</p>
    <details><summary>Revisar valores y cobertura anual</summary>${table(['Año','Fecha',unit,'Días','Cobertura','Usado'],detail)}</details>`;
  $('summary').hidden = false;
  $('download').onclick = () => download(['anio,fecha,valor,dias,cobertura_pct,incluido',
    ...all.map(a=>[a.year,a.date,a.value,a.n,a.percent,a.keep].join(','))].join('\n'),
    [station.id,station.key,val('tail')].join('-'));
  if (!data.length) throw new Error('Ningún año supera el umbral. Revisa las fechas y la cobertura.');
  draw(all.map(a=>[new Date(Date.UTC(a.year,0,1)),a.keep?a.value:null]),label('tail'),unit,true,false);
  if (data.length < 10 || new Set(data).size === 1)
    throw new Error('Para ajustar se necesitan al menos 10 años válidos y extremos que varíen.');
  const family = val('family'), method = val('method'), test = val('test'), criterion = val('criterion');
  status('Ajustando en R · 199 réplicas con reestimación…');
  const result = await runR('frequency(data, low, family, method, test, criterion)',
                            {data, low, family, method, test, criterion});
  const [stat,p,n] = result;
  const scores = result.slice(3,6);
  const paramNames = family === 'gev' ? ['μ','σ','k'] : family === 'lp' ? ['μ ln','σ ln','Asimetría ln'] : ['μ ln','σ ln'];
  const params = paramNames.map((name,i)=> name + ' = '+fmt(result[6+i],5));
  const decision = !Number.isFinite(p) ? 'Resultado no concluyente' :
    p <= parseInt(val('alpha'))/100 ? 'Se rechaza el modelo' : 'No se rechaza el modelo';
  const levels = result.slice(-6-data.length,-data.length);
  const fitted = result.slice(-data.length);
  const uncertainty = Number.isFinite(p) ? 'Error estándar de Monte Carlo ≈ ' + fmt(Math.sqrt(p*(1-p)/n),3) + '.' : '';
  const best = Math.min(...scores.filter(Number.isFinite));
  const comparison = scores.map((v,i)=>[['GEV','Log-Pearson III','Log-normal'][i],fmt(v),fmt(v-best)]);
  const positive = data.every(x=>x>0);
  $('fit').innerHTML = `<small>${label('family')} · ${label('method')}</small><h2>${decision}</h2>
    <p>${label('test')} · ${test==='ks'?'D':'A²'} = ${fmt(stat,4)} · <strong>p = ${fmt(p,4)}</strong> · α = ${val('alpha')}</p>
    <p class="hint">${params.join(' · ')}${family==='gev' && low?' · Ajuste de −X':''}. Bootstrap con ${n} de 199 réplicas válidas. ${uncertainty} ${new Set(data).size<data.length?'Hay empates. Interpreta la prueba con cautela.':''}</p>
    <h2>Cuantiles observados y ajustados</h2>
    <p class="hint">Cada punto representa un año. La línea diagonal indica coincidencia entre los cuantiles del modelo y los observados, ordenados con posiciones de Weibull.</p>
    <div id="qq"></div>
    <h2>Niveles de retorno · ${unit}</h2>${table(['2 años','5 años','10 años','20 años','50 años','100 años'],[levels.map(v=>fmt(v,3))])}
    <p class="hint">Probabilidad anual de ${low?'no excedencia':'excedencia'} de 1/T. Los niveles para T mayor que el registro son extrapolaciones.</p>
    <h2>Comparación por ${criterion} · MLE</h2>${table(['Distribución',criterion,'Δ'],comparison)}
    <p class="hint">${positive?'El menor criterio indica mejor ajuste relativo entre los modelos estimables.':'Solo GEV admite ceros o negativos. No se pueden comparar las tres familias.'} La decisión de rechazo usa la prueba seleccionada. El guion indica un ajuste no disponible.</p>`;
  $('fit').hidden = false;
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
  const counts = await runR('course.plot(mode, first, values, ids, month, solid)',
    {mode, first:iso(start), values:columns.flatMap(c=>c.values), ids, month:Number(val('month')), solid:Number(val('solid'))}, canvas);
  $('chart').className = 'plot';
  $('chart').append(canvas);
  $('zoom').hidden = true;
  $('download').textContent = '↓ PNG';
  $('download').onclick = () => {
    const link = document.createElement('a');
    link.href = canvas.toDataURL();
    link.download = [mode,...selected.map(s=>s.id)].join('-')+'.png';
    link.click();
  };
  const description = climate ? 'Precipitación mensual media y temperatura diaria media. Azul oscuro: precipitación con Tmedia ≤ '+fmt(Number(val('solid')))+' °C. ' +
    (val('temperature')==='tn,tx'?'Tmedia = (Tmín + Tmáx) / 2.':'') :
    'Medianas de la lluvia acumulada y del caudal medio por mes. Las barras de error y la banda muestran los cuartiles.';
  const months = 'Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov Dic'.split(' ');
  const order = months.map((m,i)=>(i+Number(val('month'))-1)%12);
  $('summary').innerHTML = mode === 'original' ?
    '<h2>'+fmt(counts[0])+' días con mediciones simultáneas</h2><p class="hint">Precipitación en mm y caudal en m³/s. Se conservan las lagunas de cada serie.</p>' :
    '<h2>Meses completos en común</h2><p class="hint">'+description+'</p>' +
    table(order.map(i=>months[i]),[order.map(i=>counts[i])]);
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
    const origin = tab==='indices'?range[0]:start;
    const columns = await Promise.all(selected.map(s=>load(s,origin,tab==='indices'?range[1]:end)));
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
    if (tab==='idf' || tab==='indices') {
      $('download').hidden = true;
      if (tab==='idf') await drawIDF(columns[0].values,s,start);
      else await drawIndex(columns,s,origin,start,end);
      $('download').hidden = false;
    } else if (paired) {
      $('download').hidden = true;
      await hydro(columns,start);
      $('download').hidden = false;
    } else {
      $('download').hidden = false;
      const rows = columns[0].values.map((x,i)=>[new Date(start+i*day),Number.isFinite(x)?x:null]);
      if (tab==='extremes') await extremes(rows,unit,s);
      else {
        draw(rows,variables[s.key],unit,false,s.key==='w');
        summary(rows,unit);
        const rain = s.key==='p', dry = Number(val('dry')), wet = Number(val('wet'));
        const category = x=>x==null?'':x<dry?'seco':x>=wet?'húmedo':'intermedio';
        $('download').onclick = () => download(['fecha,'+s.key+' ('+unit+')'+(rain?',clase':''),
          ...rows.map(([date,x])=>iso(date)+','+(x??'')+(rain?','+category(x):''))].join('\n'),s.id+'-'+s.key);
      }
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
  const has = key => new Set(catalog[key].map(s=>s.id));
  const t = has('t'), tn = has('tn'), tx = has('tx');
  climateStations = catalog.p.filter(s=>t.has(s.id) || (tn.has(s.id) && tx.has(s.id)));
  options('variable',Object.entries(variables),'q');
  $('fields').disabled = false;
  $('controls').onsubmit = event => { event.preventDefault(); run(); };
  $('controls').onchange = event => {
    if (event.target.type==='date') [...$('period').children].forEach(b=>b.setAttribute('aria-pressed',false));
    if (event.target.type!=='search') clear();
  };
  // Each monthly plot starts in April and remembers its own manual override.
  const startMonths = {climate:'4', pq:'4'};
  options('month','Enero Febrero Marzo Abril Mayo Junio Julio Agosto Septiembre Octubre Noviembre Diciembre'.split(' ').map((name,i)=>[String(i+1),name]),startMonths.climate);
  $('month').onchange = ()=>{ startMonths[tab] = val('month'); };
  $('index').onchange = indexChanged;
  $('auto').onchange = ()=>{
    if (val('stationCode')) lastStation.p = val('stationCode');
    if (tab==='pq' && val('otherCode')) lastStation.q = val('otherCode');
    configure();
  };
  $('variable').onchange = configure;
  $('temperature').onchange = $('view').onchange = datesChanged;
  tabs.forEach(button=>button.onclick=()=>{
    if (['series','extremes'].includes(tab) && val('stationCode')) lastStation[val('variable')] = val('stationCode');
    if (tab==='pq' && val('otherCode')) lastStation.q = val('otherCode');
    if (['climate','pq','idf'].includes(tab) && val('stationCode')) lastStation.p = val('stationCode');
    if (tab==='indices' && val('stationCode')) lastStation[val('variable')] = val('stationCode');
    tab = button.dataset.tab;
    if (startMonths[tab]) $('month').value = startMonths[tab];
    $('auto').checked = tab==='climate' && !climateStations.some(s=>s.id===lastStation.p);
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

async function drawIndex(columns,s,origin,start,end) {
  const def = indices[val('index')], first = Number(val('baseFrom')), last = Number(val('baseTo'));
  const data = Object.fromEntries(selected.map((st,i)=>[st.key,columns[i].values]));
  const estimated = def.keys.includes('t') && !data.t;
  if (estimated) data.t = data.tn.map((x,i)=>(x+data.tx[i])/2);
  const {id,unit,period} = def;
  status('Calculando '+id+'…');
  const output = await compute(def,data,origin,start,end,s.lat,first,last,Number(val('param')));
  const stamp = date=>iso(date).slice(0,period==='month'?7:4);
  const valid = output.filter(r=>r[1]!=null);
  $('kicker').textContent = 'Climdex · '+id+' / '+unit;
  $('heading').textContent = def.title+' · '+s.name;
  $('note').textContent = (estimated?'Tmedia = (Tmín + Tmáx) / 2. ':'')+
    (def.base?'Referencia '+first+'–'+last+'. ':'')+(def.param?def.param[0]+' = '+val('param')+'. ':'')+
    (id.startsWith('SP')?'Acumulaciones de meses completos. Ajuste por mes con ≥10 valores de referencia. '+
      (id.startsWith('SPEI')?'ETP de Thornthwaite con índice térmico de referencia. Distribución logística generalizada.':'Gamma mixta con masa en cero.'):
    id.endsWith('p') && id.startsWith('T')?'Ventana de 5 días y bootstrap de Zhang dentro de la base.':
    id.includes('_')?'Rachas ≥ 3 días. TX90 y TN90 usan excedencias de P90 en ventanas de 15 días. EHF y ECF usan 3 y 30 días previos.':
    'Las rachas se delimitan por período. Las lagunas interrumpen la continuidad.');
  draw(output.map(([date,x])=>[date,x]),id,unit,period!=='month',false);
  const detail = output.map(([date,x,missing])=>[stamp(date),fmt(x,4),missing]);
  $('summary').innerHTML = '<h2>'+valid.length+' de '+output.length+' períodos con resultado</h2>'+
    '<p class="hint">Se omiten los períodos parciales. El año indica el inicio del período. El guion indica datos insuficientes o índice indefinido.</p>'+
    table(['Período',id+' ('+unit+')','Días no válidos'],detail);
  $('summary').hidden = false;
  $('download').onclick = ()=>download(['periodo,'+id+' ('+unit+'),dias_no_validos',
    ...output.map(([date,x,n])=>[stamp(date),x,n].join(','))].join('\n'),s.id+'-'+id);
}
