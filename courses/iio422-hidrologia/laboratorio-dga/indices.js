import {runR} from './engine.js';

// Each definition declares its daily inputs. Never mix station codes.
export const indices = {};
// Climpact uses R95p/R99p for amounts in mm and the TOT suffix for shares.
const core = new Set(('FD SU ID TR GSL TXx TNx TXn TNn TN10p TX10p TN90p TX90p WSDI CSDI DTR '+
  'Rx1day Rx5day SDII R10mm R20mm Rnnmm CDD CWD R95p R99p PRCPTOT').split(' '));
function add(id, keys, title, unit='días', period='year', base=false, param=null) {
  const [metric,source] = id.split('_');
  const extra = ['ETR','HWM_EHF','HWA_EHF'].includes(id) || source==='ECF';
  const code = source && !extra ? source.replace('TX','Tx').replace('TN','Tn')+'-'+metric : id;
  const group = core.has(id)?'Climdex · núcleo':extra?'Adicional · fuera del núcleo':'Climpact · fuera del núcleo';
  indices[id] = {id,code,group,core:core.has(id),keys:keys.split(' '),title,unit,period,base,param};
}
add('PRCPTOT','p','Total en días con P ≥ 1 mm','mm');
add('Rx1day','p','Máxima precipitación diaria','mm','month');
add('Rx5day','p','Máximo acumulado en 5 días consecutivos','mm','month');
add('RXdday','p','Máximo acumulado en días consecutivos','mm','month',false,['Duración (días)',3,1,365]);
add('SDII','p','Intensidad media en días con P ≥ 1 mm','mm/día');
add('R10mm','p','Días con P ≥ 10 mm');
add('R20mm','p','Días con P ≥ 20 mm');
add('Rnnmm','p','Días con P ≥ umbral','días','year',false,['Umbral (mm)',25,0]);
add('CDD','p','Racha más larga con P < 1 mm');
add('CWD','p','Racha más larga con P ≥ 1 mm');
for (const q of [95,99]) {
  add('R'+q+'p','p','Total sobre el percentil '+q+' de días húmedos','mm','year',true);
  add('R'+q+'pTOT','p','Aporte al total húmedo por encima de P'+q,'%','year',true);
}
for (const n of [3,6,12]) {
  add('SPI'+n,'p','Precipitación estandarizada · '+n+' meses','σ','month',true);
  add('SPEI'+n,'p t','Balance P − ETP estandarizado · '+n+' meses','σ','month',true);
}
add('FD','tn','Heladas · Tmín < 0 °C');
add('SU','tx','Días de verano · Tmáx > 25 °C');
add('ID','tx','Días de hielo · Tmáx < 0 °C');
add('TR','tn','Noches tropicales · Tmín > 20 °C');
add('GSL','t','Estación de crecimiento · julio a junio','días','south');
for (const [code,key,name] of [['TX','tx','Tmáx'],['TN','tn','Tmín'],['TM','t','Tmedia']]) {
  add(code+'m',key,'Media de '+name,'°C','month');
  if (key==='t') continue;
  add(code+'x',key,'Máxima de '+name,'°C','month');
  add(code+'n',key,'Mínima de '+name,'°C','month');
  for (const q of [10,90]) add(code+q+'p',key,name+(q===10?' < ':' > ')+'P'+q,'%','year',true);
}
add('TXgt50p','tx','Tmáx > P50','%','year',true);
add('WSDI','tx','Días en rachas ≥ 6 días con Tmáx > P90','días','year',true);
add('CSDI','tn','Días en rachas ≥ 6 días con Tmín < P10','días','year',true);
add('TX95t','tx','Umbral diario P95 de Tmáx','°C','calendar',true);
add('WSDId','tx','Días en rachas con Tmáx > P90','días','year',true,['Duración mínima (días)',3,1,365]);
add('CSDId','tn','Días en rachas con Tmín < P10','días','year',true,['Duración mínima (días)',3,1,365]);
add('TXdTNd','tx tn','Rachas con Tmáx y Tmín sobre P95','rachas','year',true,['Duración mínima (días)',3,2,10]);
add('DTR','tx tn','Amplitud térmica diaria media','°C','month');
add('ETR','tx tn','Amplitud térmica extrema','°C','month');
for (const [id,title,threshold] of [['CDDcoldn','Refrigeración',18],['GDDgrown','Crecimiento',10],['HDDheatn','Calefacción',18]])
  add(id,'t','Grados día · '+title,'°C·día','year',false,['Temperatura base (°C)',threshold]);
for (const n of [5,10]) {
  add('TMge'+n,'t','Tmedia ≥ '+n+' °C');
  add('TMlt'+n,'t','Tmedia < '+n+' °C');
}
for (const n of [30,35]) add('TXge'+n,'tx','Tmáx ≥ '+n+' °C');
for (const n of [2,-2,-20]) add('TNlt'+String(n).replace('-','m'),'tn','Tmín < '+n+' °C');
add('TXbdTNbd','tx tn','Rachas con Tmáx y Tmín bajo P5','rachas','year',true,['Duración mínima (días)',3,2,10]);
for (const [suffix,key] of [['EHF','t'],['TX90','tx'],['TN90','tn'],['ECF','t']]) {
  const cold = suffix==='ECF';
  for (const [metric,name,unit] of [['N','Número','olas'],['F','Días','días'],['D','Duración máxima','días'],
                                  ['M','Temperatura media','°C'],['A','Pico de la ola más extrema','°C']])
    add((cold?'CW':'HW')+metric+'_'+suffix,key,name+' · olas de '+(cold?'frío':'calor'),unit,
        cold || (suffix==='EHF' && 'NFD'.includes(metric))?'year':'summer',true);
}
for (const [metric,name,unit] of [['MD','Duración media','días'],['PI','Intensidad máxima media','°C²'],
  ['PS','Severidad máxima media','adim.'],['LI','Carga de intensidad','°C²·día'],['LS','Carga de severidad','días']])
  add('HW'+metric+'_EHF','t',name+' · olas de calor',unit,'year',true);

const day = 86400000;
const sum = a=>a.reduce((v,x)=>v+x,0);
const mean = a=>sum(a)/a.length;
const finite = Number.isFinite;

// Hyndman & Fan type 8, as in climdex.pcic.
function quantile(sorted,q) {
  const pos = Math.max(0,Math.min(sorted.length-1,(sorted.length+1/3)*q-2/3));
  const i = Math.floor(pos);
  return sorted[i]+(pos-i)*(sorted[Math.ceil(pos)]-sorted[i]);
}

// Moving calendar-day windows on a 365-day year. Leap day uses 28 February.
function thresholds(base,key,q,radius,bootstrap) {
  const windows = Array.from({length:365},()=>[]);
  for (const d of base) if (!d.leap && finite(d[key])) {
    for (let i=-radius;i<=radius;i++) windows[(d.doy+i+365)%365].push(d);
  }
  const years = [...new Set(base.map(d=>d.year))];
  for (const window of windows) window.sort((a,b)=>a[key]-b[key]);
  const cache = new Map();
  return d=>{
    const year = bootstrap && years.includes(d.year) ? d.year : 0;
    const token = 365*year+d.doy;
    if (!cache.has(token)) {
      const sample = windows[d.doy];
      if (sample.length < years.length*(2*radius+1)*0.7)
        throw new Error('Faltan datos en las ventanas de referencia. Cambia la base.');
      // Zhang et al. Replace the target year with each other year in turn.
      const values = year ? years.filter(y=>y!==year).map(y=>{
        const xs = [];
        for (const row of sample) {
          if (row.year!==year) xs.push(row[key]);
          if (row.year===y) xs.push(row[key]);
        }
        return quantile(xs,q);
      }) : [quantile(sample.map(row=>row[key]),q)];
      cache.set(token,values);
    }
    return cache.get(token);
  };
}

// Missing observations always break a spell.
function spells(rows,test,min=1) {
  const events = [];
  let current = [];
  for (const d of rows) {
    if (d.ok && test(d)) {
      current.push(d);
      if (current.length===min) events.push(current);
    } else current = [];
  }
  return events;
}

function wave(rows,metric,cold) {
  const events = spells(rows,d=>d.event,3);
  const means = events.map(event=>mean(event.map(d=>d.x)));
  if (metric==='N') return events.length;
  if (metric==='F') return sum(events.map(e=>e.length));
  if (metric==='D') return Math.max(0,...events.map(e=>e.length));
  if (!events.length) return NaN;
  if (metric==='M') return mean(means);
  const extreme = cold ? Math.min : Math.max;
  return extreme(...events[means.indexOf(extreme(...means))].map(d=>d.x));
}

// Prepare thresholds once, independently of the analysis interval.
function prepare(rows,base,id,key,n) {
  if (/^R9/.test(id)) {
    const wet = base.map(d=>d.p).filter(x=>x>=1).sort((a,b)=>a-b);
    if (wet.length<10) throw new Error('La base requiere al menos 10 días húmedos.');
    return quantile(wet,Number(id.slice(1,3))/100);
  }
  if (id==='TX95t') return thresholds(base,'tx',0.95,2);
  if (id==='Rx5day' || id==='RXdday') {
    const width = id==='Rx5day'?5:n;
    for (let i=width-1;i<rows.length;i++) rows[i].total = sum(rows.slice(i-width+1,i+1).map(d=>d.p));
  } else if (id==='TXbdTNbd' || id==='TXdTNd') {
    const cold = id==='TXbdTNbd', q = cold?0.05:0.95;
    const low = thresholds(base,'tn',q,2), high = thresholds(base,'tx',q,2);
    for (const d of rows) d.event = cold ? d.tn<low(d)[0] && d.tx<high(d)[0] : d.tn>low(d)[0] && d.tx>high(d)[0];
  } else if (id.endsWith('HF') || id.endsWith('CF')) {
    // EHF uses the preceding 30 days and the three days ending today.
    const cold = id.endsWith('CF');
    const limit = quantile(base.map(d=>d.x).filter(finite).sort((a,b)=>a-b),cold?0.05:0.95);
    for (let i=0;i<rows.length;i++) {
      const avg = i>=32 ? mean(rows.slice(i-2,i+1).map(d=>d.x)) : NaN;
      const prev = i>=32 ? mean(rows.slice(i-32,i-2).map(d=>d.x)) : NaN;
      const factor = (avg-limit)*Math.max(1,cold?prev-avg:avg-prev);
      // Missing 33-day windows cannot be treated as days without heat.
      rows[i].ok = finite(factor);
      rows[i].event = cold ? factor<0 : factor>0;
      rows[i].factor = factor;
    }
    if (!cold && !['HWM_EHF','HWA_EHF'].includes(id)) {
      // A positive EHF flags its whole three-day window. Merge overlaps.
      for (let i=2;i<rows.length;i++) if (rows[i].factor>0) {
        rows[i-2].event = rows[i-1].event = true;
        rows[i-2].ok = rows[i-1].ok = true;
      }
      if (id==='HWPS_EHF' || id==='HWLS_EHF') {
        const positive = base.map(d=>d.factor).filter(x=>x>0).sort((a,b)=>a-b);
        if (!positive.length) throw new Error('La base no tiene EHF positivo para estimar la severidad.');
        return quantile(positive,0.85);
      }
    }
  } else if (id.endsWith('p') || /^[WC]SDI/.test(id) || id.endsWith('90')) {
    const below = id.includes('10p') || id.startsWith('CSDI');
    const q = below ? 0.1 : id==='TXgt50p' ? 0.5 : 0.9;
    const limits = thresholds(base,key,q,id.endsWith('90')?7:2,id.endsWith('p'));
    for (const d of rows) if (d.ok)
      d.event = mean(limits(d).map(v=>Number(below?d.x<v:d.x>v)));
  }
}

function statistic(rows,id,n,threshold) {
  const valid = rows.filter(d=>d.ok);
  const xs = valid.map(d=>d.x);
  const wet = xs.filter(x=>x>=1);
  const count = test=>xs.filter(test).length;
  if (id.endsWith('_EHF') && !['HWM_EHF','HWA_EHF'].includes(id)) {
    const events = spells(rows,d=>d.event);
    const lengths = events.map(e=>e.length);
    const metric = id.split('_')[0];
    if (metric==='HWN') return events.length;
    if (metric==='HWF') return sum(lengths);
    if (metric==='HWD') return Math.max(0,...lengths);
    if (metric==='HWMD') return mean(lengths);
    const scale = metric.endsWith('S')?threshold:1;
    const positive = events.map(event=>event.map(d=>d.factor).filter(v=>v>0)).filter(a=>a.length);
    return (metric.startsWith('HWP')?mean(positive.map(v=>Math.max(...v))):sum(positive.flat()))/scale;
  }
  if (/^[HC]W._/.test(id)) return wave(rows,id[2],id.startsWith('C'));
  if (/^R9/.test(id)) {
    const total = sum(wet.filter(x=>x>threshold));
    return id.endsWith('TOT') ? 100*total/sum(wet) : total;
  }
  if (id.endsWith('p')) return 100*mean(valid.map(d=>d.event));
  if (['TXm','TNm','TMm'].includes(id)) return mean(xs);
  if (['TXx','TNx'].includes(id) || id==='Rx1day') return Math.max(...xs);
  if (/^T.n$/.test(id)) return Math.min(...xs);
  if (id.includes('ge')) return count(x=>x>=Number(id.split('ge')[1]));
  if (id.includes('lt')) return count(x=>x<Number(id.split('lt')[1].replace('m','-')));
  switch (id) {
    case 'PRCPTOT': return sum(wet);
    case 'RXdday': case 'Rx5day': return Math.max(...rows.map(d=>d.total).filter(finite));
    case 'SDII': return mean(wet);
    case 'R10mm': return count(x=>x>=10);
    case 'R20mm': return count(x=>x>=20);
    case 'Rnnmm': return count(x=>x>=n);
    case 'CDD': case 'CWD':
      return Math.max(0,...spells(rows,d=>id==='CDD'?d.p<1:d.p>=1).map(e=>e.length));
    case 'FD': case 'ID': return count(x=>x<0);
    case 'SU': return count(x=>x>25);
    case 'TR': return count(x=>x>20);
    case 'CDDcoldn': case 'GDDgrown': return sum(xs.map(x=>Math.max(0,x-n)));
    case 'HDDheatn': return sum(xs.map(x=>Math.max(0,n-x)));
    case 'DTR': return mean(valid.map(d=>d.tx-d.tn));
    case 'ETR': return Math.max(...rows.map(d=>d.tx).filter(finite))-Math.min(...rows.map(d=>d.tn).filter(finite));
    case 'TXdTNd': case 'TXbdTNbd': return spells(rows,d=>d.event,n).length;
    case 'WSDId': case 'CSDId': return sum(spells(rows,d=>d.event,n).map(e=>e.length));
    case 'WSDI': case 'CSDI': return sum(spells(rows,d=>d.event,6).map(e=>e.length));
    case 'GSL': {
      const start = spells(rows,d=>d.x>5,6)[0]?.[0];
      if (!start) return 0;
      const end = spells(rows,d=>d.month<6 && d.time>start.time && d.x<5,6)[0]?.[0];
      return ((end?.time ?? rows.at(-1).time+day)-start.time)/day;
    }
    default: throw new Error('Índice desconocido.');
  }
}

// Group calendar days into complete output periods, including the austral summer.
function bounds(d,period) {
  const y = d.year, m = d.month;
  if (period==='month') return [Date.UTC(y,m,1),Date.UTC(y,m+1,1)];
  if (period==='year') return [Date.UTC(y,0,1),Date.UTC(y+1,0,1)];
  const summer = period==='summer';
  const start = summer ? 10 : 6;
  const year = y-Number(m<start);
  return [Date.UTC(year,start,1),Date.UTC(year+1,summer?3:6,1)];
}

// Monthly Thornthwaite PET with latitude correction and reference heat index.
async function drought(groups,id,lat,first,last) {
  const balance = id.startsWith('SPEI');
  const scale = Number(id.match(/\d+/)[0]);
  const monthly = groups.map(([time,rows])=>{
    const {year,month} = rows[0];
    const complete = rows.length===(Date.UTC(year,month+1,1)-time)/day && rows.every(d=>d.ok);
    return {time,year,month,days:rows.length,p:complete?sum(rows.map(d=>d.p)):NaN,
            temp:complete && balance ? Math.max(0,mean(rows.map(d=>d.t))) : NaN};
  });
  if (balance) {
    const ref = monthly.filter(d=>d.year>=first && d.year<=last && finite(d.temp));
    const heat = sum(Array.from({length:12},(_,i)=>(mean(ref.filter(d=>d.month===i).map(d=>d.temp))/5)**1.514));
    if (!(heat>0)) throw new Error('No hay normales térmicas suficientes para estimar la ETP.');
    const a = 6.75e-7*heat**3-7.71e-5*heat**2+0.01792*heat+0.49239;
    for (const d of monthly) {
      const julian = (d.time-Date.UTC(d.year,0,1))/day+15;
      const decl = 0.409*Math.sin(2*Math.PI*julian/365-1.39);
      const hours = 24/Math.PI*Math.acos(-Math.tan(lat*Math.PI/180)*Math.tan(decl));
      d.p -= 16*(10*d.temp/heat)**a*(hours/12)*(d.days/30);
    }
  }
  const values = monthly.map((d,i)=>i+1<scale?NaN:sum(monthly.slice(i-scale+1,i+1).map(m=>m.p)));
  const months = monthly.map(d=>d.month+1), years = monthly.map(d=>d.year);
  return runR('drought(values, months, years, first, last, balance)',{values,months,years,first,last,balance});
}

export async function compute(def,columns,origin,start,end,lat,first,last,n) {
  const {id,keys,period} = def;
  const rows = columns[keys[0]].map((x,i)=>{
    const time = origin+i*day, date = new Date(time);
    const year = date.getUTCFullYear(), month = date.getUTCMonth(), dom = date.getUTCDate();
    const leap = month===1 && dom===29;
    const doy = (Date.UTC(2001,month,leap?28:dom)-Date.UTC(2001,0,1))/day;
    const row = {time,year,month,doy,leap,x,ok:keys.every(k=>finite(columns[k][i]))};
    for (const key of keys) row[key] = columns[key][i];
    return row;
  });
  const base = rows.filter(d=>d.year>=first && d.year<=last);
  if (def.base && (last-first<9 || base.filter(d=>d.ok).length<0.7*365.25*(last-first+1)))
    throw new Error('Elige una base de al menos 10 años con 70 % de días válidos en la estación.');
  const threshold = prepare(rows,base,id,keys[0],n);
  if (period==='calendar') return Array.from({length:365},(_,doy)=>
    [new Date(Date.UTC(2001,0,1)+doy*day),threshold({doy})[0]]);
  const groups = new Map();
  for (const d of rows) {
    const [a,b] = bounds(d,period);
    if (d.time>=b) continue;
    if (!groups.has(a)) groups.set(a,[]);
    groups.get(a).push(d);
  }
  const standard = id.startsWith('SP') ? await drought([...groups],id,lat,first,last) : null;
  const output = [];
  let i = 0;
  for (const [time,group] of groups) {
    const [,until] = bounds(group[0],period);
    const z = standard?.[i++];
    if (time<start || until>end+day || group.length!==(until-time)/day) continue;
    const missing = group.filter(d=>!d.ok).length;
    const value = standard ? z : missing>(period==='month'?3:15) ? NaN : statistic(group,id,n,threshold);
    output.push([new Date(time),finite(value)?value:null,missing]);
  }
  if (!def.allowEmpty && !output.some(r=>r[1]!==null))
    throw new Error('Sin períodos completos con datos suficientes. Revisa las fechas, la cobertura y la base.');
  return output;
}

// Annual SPI/SPEI here describes the mean of twelve monthly scores at the
// chosen scale. Never replace a missing monthly score with a zero.
function annualScores(months) {
  const groups = new Map();
  for (const row of months) {
    const year = row[0].getUTCFullYear();
    if (!groups.has(year)) groups.set(year,[]);
    groups.get(year).push(row);
  }
  const years = [];
  for (const rows of groups.values()) {
    if (rows.length!==12) continue;
    const values = rows.map(r=>r[1]);
    years.push([rows[0][0],values.every(finite)?mean(values):null,sum(rows.map(r=>r[2]))]);
  }
  return years;
}

// Align only the inputs for this index, preserving longer single-variable
// records. The reference period remains independent of the display window.
export async function indexSeries(def,records,start,end,lat,first,last,param) {
  const {id,keys,period} = def;
  const origin = Math.max(...keys.map(k=>records[k].origin));
  const until = Math.min(...keys.map(k=>records[k].end));
  if (origin>end || until<start || origin>until) throw new Error('Sin observaciones en común en estas fechas.');
  const data = {};
  for (const k of keys) {
    const record = records[k];
    data[k] = record.values.slice((origin-record.origin)/day,1+(until-record.origin)/day);
  }
  const calculate = spec=>compute(spec,data,origin,start,end,lat,first,last,param);
  const native = await calculate(period==='month' ? {...def,allowEmpty:true} : def);
  if (period==='calendar') return {def,calendar:native,annual:[],monthly:[],valid:[]};
  const monthly = period==='month' ? native : [];
  let annual = native;
  if (period==='month') {
    // Recompute maxima, minima, means and ranges from daily observations.
    // An average of monthly maxima is not the annual maximum.
    if (id.startsWith('SP')) annual = annualScores(monthly);
    else annual = await calculate({...def,period:'year',allowEmpty:true});
  }
  const valid = annual.filter(r=>finite(r[1]));
  if (!valid.length && !monthly.some(r=>finite(r[1])))
    throw new Error('Sin períodos completos con datos suficientes.');
  return {def,annual,monthly,valid,average:mean(valid.map(r=>r[1])),param};
}
