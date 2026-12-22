// Load R on demand. Package archives are local to avoid cross-origin worker requests.
const packages = ['lmom_3.3', 'lattice_0.23-1', 'zoo_1.9-1', 'xts_0.14.3',
  'class_7.3-24', 'classInt_0.4-11', 'KernSmooth_2.23-27', 'cpp11_0.5.5',
  'proxy_0.4-29', 'e1071_1.7-17', 'timechange_0.4.0', 'hydroTSM_0.8-35'];
let runtime;
export async function fetchFile(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('No se pudo cargar ' + path);
  return response;
}

async function initR() {
  const { WebR, ChannelType } = await import('./vendor/webr/webr.js');
  const r = new WebR({baseUrl: new URL('./vendor/webr/', location.href).href,
                      channelType: ChannelType.PostMessage});
  await r.init();
  for (const name of packages) {
    const archive = await fetchFile('vendor/packages/' + name + '.tgz');
    await r.FS.writeFile('/tmp/' + name + '.tgz', new Uint8Array(await archive.arrayBuffer()));
  }
  await r.evalRVoid(`for (f in list.files("/tmp", pattern="tgz$", full.names=TRUE)) {
    utils::untar(f, exdir=.libPaths()[1], tar="internal")
    unlink(f)
  }
  suppressPackageStartupMessages(library(hydroTSM))`);
  for (const file of ['plots.R','frequency.R']) await r.evalRVoid(await (await fetchFile(file)).text());
  return r;
}

export async function runR(code, env, canvas, size = {}) {
  runtime ??= initR().catch(error => { runtime = null; throw error; });
  const r = await runtime;
  const shelter = await new r.Shelter();
  try {
    // Unavailable model scores are R NA. Keep the other models and the selected fit.
    if (!canvas) {
      const result = await shelter.evalR(code, {env});
      return (await result.toArray()).map(v => v ?? NaN);
    }
    const {images, result} = await shelter.captureR(code, {
      env, captureGraphics:{width:920, height:560, pointsize:15, bg:'white', ...size}
    });
    const image = images.at(-1);
    if (!image) throw new Error('No se generó el gráfico.');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    images.forEach(img => img.close());
    return await result.toArray();
  } finally {
    await shelter.purge();
  }
}
