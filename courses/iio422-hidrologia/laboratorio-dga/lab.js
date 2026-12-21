import {fetchFile, runR} from './engine.js';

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
      await openMap({catalog, variables, tab, key, list, code:val(select), load, choose(id,variable) {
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
        if (tab === 'series') run();
      }});
    } catch (error) {
      $('stationMap').close();
      status('No se pudo abrir el mapa. Puedes buscar por nombre o código.',true);
      console.error(error);
    }
  };
}

function configure() {
  const pair = tab === 'pq', climate = tab === 'climate';
  $('varLabel').hidden = pair || climate;
  $('tempLabel').hidden = !climate;
  $('viewLabel').hidden = !pair;
  $('annual').hidden = tab !== 'extremes';
  $('other').replaceChildren();
  const key = pair || climate ? 'p' : val('variable');
  stationPicker('station',pair ? 'Estación de precipitación' : 'Estación DGA',
                climate ? climateStations : catalog[key], climate ? '04710001' : pair ? defaults.p : lastStation[key],key);
  if (pair) stationPicker('other','Estación de caudal',catalog.q,defaults.q,'q');
  $('coverage').value = key === 'w' ? 0 : 90;
  $('run').textContent = {series:'Actualizar gráfico', climate:'Construir climograma',
                           pq:'Comparar estaciones', extremes:'Analizar extremos'}[tab];
  stationChanged();
}

function stationChanged() {
  clear();
  const code = val('stationCode');
  if (tab === 'climate') {
    const choices = [];
    const has = key => catalog[key].some(s => s.id === code);
    if (has('t')) choices.push(['t','Media observada']);
    if (has('tn') && has('tx')) {
      choices.push(['tn,tx','Mínima, máxima y media estimada']);
      if (has('t')) choices.push(['t,tn,tx','Media observada, mínima y máxima']);
    }
    options('temperature',choices,val('temperature'));
  }
  datesChanged();
}

function datesChanged() {
  clear();
  $('monthLabel').hidden = !(tab === 'climate' || (tab === 'pq' && val('view') === 'monthly'));
  const keys = tab === 'climate' ? ['p',...val('temperature').split(',')] :
               tab === 'pq' ? ['p','q'] : [val('variable')];
  selected = keys.map(key => {
    const container = tab === 'pq' && key === 'q' ? 'other' : 'station';
    const s = catalog[key]?.find(s => s.id === val(container+'Code'));
    if (!s) return null;
    $(container+'Info').textContent = [s.id, s.town, s.elevation == null ? '' : s.elevation + ' m s. n. m.'].filter(Boolean).join(' · ');
    return {...s,key};
  });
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
  const counts = await runR('course.plot(mode, first, values, ids, month)',
    {mode, first:iso(start), values:columns.flatMap(c=>c.values), ids, month:Number(val('month'))}, canvas);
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
  const description = climate ? 'Media de totales de precipitación y de temperaturas mensuales. ' +
    (val('temperature')==='tn,tx'?'Tmedia = (Tmín + Tmáx) / 2.':'') :
    'Medianas de la lluvia acumulada y del caudal medio por mes. Las barras de error y la banda muestran los cuartiles.';
  $('summary').innerHTML = mode === 'original' ?
    '<h2>'+fmt(counts[0])+' días con mediciones simultáneas</h2><p class="hint">Precipitación en mm y caudal en m³/s. Se conservan las lagunas de cada serie.</p>' :
    '<h2>Meses completos en común</h2><p class="hint">'+description+'</p>' +
    table('Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov Dic'.split(' '),[counts]);
  $('summary').hidden = false;
}

async function run() {
  clear();
  const start = Date.parse(val('from')), end = Date.parse(val('to'));
  if (!(start <= end)) return status('Revisa el orden de las fechas.',true);
  $('fields').disabled = true;
  tabs.forEach(b=>b.disabled=true);
  status('Leyendo observaciones…');
  try {
    const columns = await Promise.all(selected.map(s=>load(s,start,end)));
    const s = selected[0], unit = s.unit === 'm3/s'?'m³/s':s.unit;
    const paired = tab === 'pq' || tab === 'climate';
    $('kicker').textContent = paired ? (tab==='pq'?'hydroTSM · plot_pq':'hydroTSM · climograph') :
      variables[s.key]+' · '+unit+(tab==='extremes'?' · '+label('tail'):'');
    $('heading').textContent = tab==='pq' ? 'P · '+s.name+' / Q · '+selected[1].name : s.name;
    $('meta').textContent = [...new Set(selected.map(st=>st.id))].join(' / ')+' · '+display(start)+' – '+display(end);
    const flagged = columns.reduce((sum,col)=>sum+col.flagged,0);
    $('note').textContent = flagged ? fmt(flagged)+' lecturas excluidas por el filtro de plausibilidad.' : '';
    $('download').textContent = '↓ CSV';
    $('chartPanel').hidden = false;
    if (paired) {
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
        $('download').onclick = () => download(['fecha,'+s.key+' ('+unit+')',
          ...rows.map(([date,x])=>iso(date)+','+(x??''))].join('\n'),s.id+'-'+s.key);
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
  $('variable').onchange = configure;
  $('temperature').onchange = $('view').onchange = datesChanged;
  tabs.forEach(button=>button.onclick=()=>{
    if (['series','extremes'].includes(tab) && val('stationCode')) lastStation[val('variable')] = val('stationCode');
    tab = button.dataset.tab;
    tabs.forEach(b=>b.setAttribute('aria-pressed',b===button));
    configure();
    run();
  });
  configure();
  await run();
}
init().catch(error=>status(error.message,true));
