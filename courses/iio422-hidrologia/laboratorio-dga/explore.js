// A partial calendar month never represents a full rainfall total or mean.
export function monthlyRows(rows,rain) {
  const months = [];
  let entry;
  for (const [date,x] of rows) {
    const month = date.getUTCMonth(), year = date.getUTCFullYear();
    if (!entry || month!==entry.date.getUTCMonth()) {
      entry = {date:new Date(Date.UTC(year,month,1)),days:new Date(Date.UTC(year,month+1,0)).getUTCDate(),n:0,sum:0};
      months.push(entry);
    }
    if (Number.isFinite(x)) {
      entry.n++;
      entry.sum += x;
    }
  }
  return months.map(({date,n,days,sum})=>[date,n===days?sum/(rain?1:n):null]);
}

// Linear detrended fluctuation analysis. Restart the profile after each gap.
// Fit log F against log window length using only well replicated scales.
function dfa(x,mean) {
  const scales = [];
  for (let size=8;size<=x.length/4;size*=2) {
    let blocks = 0, rss = 0, n = 0, total = 0, sum = 0, cross = 0;
    const profile = new Float64Array(size);
    for (const v of x) {
      if (Number.isFinite(v)) {
        total += v-mean;
        profile[n] = total;
        sum += total;
        cross += (n-(size-1)/2)*total;
        if (++n<size) continue;
        const b = 12*cross/(size*(size*size-1));
        for (let j=0;j<size;j++) rss += (profile[j]-sum/size-b*(j-(size-1)/2))**2;
        blocks++;
      }
      n = total = sum = cross = 0;
    }
    if (blocks<4) break;
    if (rss>0) scales.push([Math.log(size),0.5*Math.log(rss/(blocks*size))]);
  }
  if (scales.length<4) return {};
  const avg = i=>scales.reduce((s,r)=>s+r[i],0)/scales.length;
  const a = avg(0), b = avg(1);
  const slope = scales.reduce((s,[u,v])=>s+(u-a)*(v-b),0)/scales.reduce((s,[u])=>s+(u-a)**2,0);
  return {slope,from:Math.round(Math.exp(scales[0][0])),to:Math.round(Math.exp(scales.at(-1)[0])),scales:scales.length};
}

// Match smry's type-7 quantiles and e1071's type-3 standardized moments.
export function describe(rows,k) {
  const x = rows.map(r=>r[1]), sorted = x.filter(Number.isFinite).sort((a,b)=>a-b);
  const n = sorted.length;
  if (!n) return {n};
  const q = p=>{
    const pos = (n-1)*p, i = Math.floor(pos);
    return sorted[i]+(pos-i)*(sorted[Math.ceil(pos)]-sorted[i]);
  };
  const mean = sorted[0]===sorted.at(-1)?sorted[0]:sorted.reduce((s,v)=>s+v,0)/n;
  const moment = j=>sorted.reduce((s,v)=>s+(v-mean)**j,0);
  const ss = moment(2), sd = Math.sqrt(ss/(n-1));
  // Keep elapsed calendar steps, with only observed pairs in the numerator.
  let pairs = 0, cross = 0;
  for (let i=k;i<x.length;i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(x[i-k])) continue;
    cross += (x[i]-mean)*(x[i-k]-mean);
    pairs++;
  }
  return {n,mean,sd,min:q(0),q1:q(.25),median:q(.5),q3:q(.75),max:q(1),iqr:q(.75)-q(.25),
    cv:mean?sd/Math.abs(mean):NaN,skew:sd?moment(3)/n/sd**3:NaN,kurt:sd?moment(4)/n/sd**4-3:NaN,
    pairs,acf:ss && pairs>=2?cross/ss:NaN,hurst:ss?dfa(x,mean):{}};
}
