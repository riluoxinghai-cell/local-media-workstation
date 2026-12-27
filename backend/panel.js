(() => {
  if (location.origin !== 'https://workstation.invalid' || window !== window.top) return;
  const pending = new Map();
  let sequence = 0;
  window.chrome.webview.addEventListener('message', ({data}) => {
    const done = pending.get(data.id);
    if (!done) return;
    pending.delete(data.id);
    done(data.result);
  });
  const methods = ['getSnapshot','toggleWatcher','updateConfig','chooseDirectory','getPreview',
    'openSource','openOutput','retryJob','resolveReview'];
  window.workstationBridge = Object.freeze(Object.fromEntries(methods.map(method =>
    [method, (...args) => new Promise(resolve => {
      const id = ++sequence;
      pending.set(id, resolve);
      window.chrome.webview.postMessage({id,method,args});
    })]
  )));
})();
