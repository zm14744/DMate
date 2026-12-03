/* First-paint visuals contain no study data. Account wallpaper is read only
   for the identity already verified by the server that rendered this page. */
(() => {
  'use strict';
  const script = document.currentScript;
  const scope = script?.dataset.scope || 'online', owner = script?.dataset.owner || '';
  const offlineKey = 'dmate:offline:appearance-paint:v1';
  const defaults = {mode:'dark',accent:'blue',backgroundFit:'cover',mask:35,blur:0,panelOpacity:100,bubbleOpacity:100};
  const accents = {
    blue:['#3b82f6','59,130,246','#2563eb','#1d4ed8','#60a5fa','#93c5fd'],
    purple:['#8b5cf6','139,92,246','#7c3aed','#6d28d9','#a78bfa','#c4b5fd']
  };
  const number = (value,min,max,fallback) => Number.isFinite(Number(value)) ? Math.min(max,Math.max(min,Number(value))) : fallback;
  function normalize(value) {
    const source = value || {};
    return {mode:defaults.mode,
      accent:Object.hasOwn(accents,source.accent) ? source.accent : defaults.accent,
      backgroundFit:['cover','contain'].includes(source.backgroundFit) ? source.backgroundFit : defaults.backgroundFit,
      mask:number(source.mask,0,70,35),blur:number(source.blur,0,12,0),
      panelOpacity:number(source.panelOpacity,75,100,100),bubbleOpacity:number(source.bubbleOpacity,60,100,100)};
  }
  const readJSON = (storage,key) => {try {return JSON.parse(storage.getItem(key) || 'null');} catch (_) {return null;}};
  const guest = window.DMateGuestSession;
  const meta = scope === 'online' && owner ? readJSON(localStorage,'discrete_math_ai_cloud_sync_v1') : null;
  const wallpaperPending = 'data-appearance-background-pending';
  if (scope === 'online' && (owner ? meta?.username === owner : guest?.sections().includes('background'))) {
    document.documentElement.setAttribute(wallpaperPending,'');
  }
  let settings = normalize(scope === 'offline' ? readJSON(localStorage,offlineKey)
    : owner ? readJSON(localStorage,'discrete_math_ai_appearance_v1::'+encodeURIComponent(owner))
      || (meta?.username === owner ? readJSON(localStorage,'discrete_math_ai_appearance_v1') : null)
      : guest?.read('appearance'));
  let picture = null, rejectedBlob = null, epoch = 0, task = Promise.resolve();
  function paint() {
    const root = document.documentElement, body = document.body;
    root.dataset.appearanceTheme = defaults.mode;
    root.style.colorScheme = 'dark';
    root.style.backgroundColor = '#0d0d0d';
    const accent = accents[settings.accent], alpha = settings.panelOpacity/100;
    const values = {'--accent':accent[0],'--accent-rgb':accent[1],'--accent-deep':accent[2],
      '--accent-deeper':accent[3],'--accent-soft':accent[4],'--accent-pale':accent[5],
      '--accent-bg':'rgba('+accent[1]+',.22)','--font-scale':1,
      '--panel-alpha':alpha,'--workspace-alpha':Math.max(.08,Math.min(.18,alpha*.14)),
      '--shell-alpha':Math.max(.30,Math.min(.48,alpha*.44)),'--composer-alpha':Math.max(.38,Math.min(.58,alpha*.52)),
      '--bubble-alpha':settings.bubbleOpacity/100,'--background-mask-alpha':settings.mask/100,
      '--background-blur':settings.blur+'px','--background-size':settings.backgroundFit};
    for (const [key,value] of Object.entries(values)) root.style.setProperty(key,String(value));
    if (body) {body.dataset.appearanceTheme = defaults.mode;body.style.colorScheme = root.style.colorScheme;}
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content',root.style.colorScheme);
    document.querySelector('meta[name="supported-color-schemes"]')?.setAttribute('content','dark');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content','#171717');
    const layer = document.getElementById('appearanceBackgroundLayer');
    if (picture && layer && body) {
      layer.style.backgroundImage = 'url("'+picture.url+'")';
      body.classList.add('has-custom-background');
      if (root.hasAttribute(wallpaperPending)) {
        // Resolve the restored layers at their final opacity before revealing the workspace.
        getComputedStyle(layer).opacity;
        root.removeAttribute(wallpaperPending);
      }
    }
  }
  const observer = new MutationObserver(() => {
    paint();
    if (document.body && document.getElementById('appearanceBackgroundLayer')) observer.disconnect();
  });
  observer.observe(document.documentElement,{childList:true,subtree:true});
  paint();
  async function decode(blob) {
    if (!(blob instanceof Blob) || !blob.size) return null;
    const url = URL.createObjectURL(blob), image = new Image();
    try {image.src = url;await image.decode();return {blob,url};}
    catch (_) {URL.revokeObjectURL(url);return null;}
  }
  async function sameBlob(a,b) {
    if (a === b) return true;
    if (!a || !b || a.size !== b.size || a.type !== b.type) return false;
    const signature = async blob => {
      const buffer = await blob.arrayBuffer();
      return new Uint8Array(window.crypto?.subtle ? await crypto.subtle.digest('SHA-256',buffer) : buffer);
    };
    const [first,second] = await Promise.all([signature(a),signature(b)]);
    return first.every((byte,index) => byte === second[index]);
  }
  function begin(load) {
    const generation = ++epoch;
    task = Promise.resolve(load).then(async value => {
      if (generation !== epoch) return;
      if (scope === 'offline' && value?.settings) {settings = normalize(value.settings);paint();}
      const blob = value?.backgroundBlob ?? value;
      const decoded = await decode(blob);
      if (generation !== epoch) {if (decoded) URL.revokeObjectURL(decoded.url);return;}
      if (scope === 'online' && !decoded && blob instanceof Blob) rejectedBlob = blob;
      picture = decoded;paint();
    }).catch(() => {}).finally(() => {
      if (generation === epoch && !picture) document.documentElement.removeAttribute(wallpaperPending);
    });
  }
  async function onlineBackground() {
    if (!owner) return guest?.readBlob('background');
    if (meta?.username !== owner) return null;
    return new Promise(resolve => {
      const opening = indexedDB.open('discrete_math_ai_appearance_assets_v1',1);
      opening.onupgradeneeded = () => {opening.transaction.abort();};
      opening.onerror = opening.onblocked = () => resolve(null);
      opening.onsuccess = () => {
        const db = opening.result;
        if (!db.objectStoreNames.contains('assets')) {db.close();resolve(null);return;}
        const tx = db.transaction('assets'), request = tx.objectStore('assets').get('global_background');
        let blob = null;request.onsuccess = () => {blob = request.result;};
        tx.oncomplete = () => {db.close();resolve(blob);};tx.onabort = tx.onerror = () => {db.close();resolve(null);};
      };
    });
  }
  function cancel() {
    epoch++;
    document.documentElement.removeAttribute(wallpaperPending);
    if (picture) URL.revokeObjectURL(picture.url);
    picture = null;rejectedBlob = null;observer.disconnect();
  }
  window.DMateAppearanceBootstrap = Object.freeze({scope,owner,get settings() {return {...settings};},
    restoreOffline:load => {if (scope === 'offline') begin(load);},
    rememberOffline:value => {if (scope === 'offline') {settings = normalize(value);try {localStorage.setItem(offlineKey,JSON.stringify(settings));} catch (_) {}}},
    isRejectedPicture:blob => sameBlob(rejectedBlob,blob),
    async takePicture(blob) {
      await task;
      if (!picture) return null;
      if (blob && !await sameBlob(blob,picture.blob)) {cancel();return null;}
      const result = picture;picture = null;epoch++;observer.disconnect();return result;
    },cancel});
  if (scope === 'online') begin(onlineBackground());
})();
