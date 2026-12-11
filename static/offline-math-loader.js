(function (root) {
  "use strict";

  let loading = null;

  function targetHasMath(target) {
    if (!target) return false;
    if (target.querySelector?.("mjx-container")) return true;
    const source = target.textContent || "";
    const singleDollarDelimiters = source.match(/(^|[^\\])\$(?!\$)/g) || [];
    return source.includes("$$") || source.includes("\\(") || source.includes("\\[")
      || singleDollarDelimiters.length >= 2;
  }

  function ensure(target) {
    const targets = Array.isArray(target) ? target : target ? [target] : [root.document.body];
    if (!targets.some(targetHasMath)) return Promise.resolve(false);
    if (typeof root.MathJax?.typesetPromise === "function") return Promise.resolve(true);

    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = root.document.createElement("script");
        script.src = "/static/vendor/mathjax-3.2.2/es5/tex-svg.js";
        script.async = true;
        script.dataset.dmateMathjax = "true";
        script.onload = async () => {
          try {
            await root.MathJax?.startup?.promise;
            if (typeof root.MathJax?.typesetPromise !== "function") {
              throw new Error("MathJax failed to initialize");
            }
            resolve(true);
          } catch (error) {
            loading = null;
            reject(error);
          }
        };
        script.onerror = () => {
          loading = null;
          reject(new Error("MathJax could not be loaded"));
        };
        root.document.head.append(script);
      });
    }
    return loading;
  }

  root.DMateOfflineMathJax = Object.freeze({ensure});
})(window);
