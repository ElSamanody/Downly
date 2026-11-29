import { analyzeMedia } from "./mediaApi.js";

export function createMediaAnalysisManager(analyzeRequest = analyzeMedia) {
  let state = { analysis: null, status: "idle", error: null };
  let generation = 0;
  let controller = null;
  let mounted = true;
  let pending = null;
  const listeners = new Set();

  function publish(nextState) {
    if (!mounted) {
      return;
    }
    state = nextState;
    for (const listener of listeners) {
      listener();
    }
  }

  function reset() {
    generation += 1;
    controller?.abort();
    controller = null;
    pending = null;
    publish({ analysis: null, status: "idle", error: null });
  }

  async function analyze(url) {
    const requestUrl = url.trim();
    if (pending?.url === requestUrl) {
      return pending.promise;
    }

    generation += 1;
    const requestGeneration = generation;
    controller?.abort();
    controller = new AbortController();
    const requestController = controller;
    publish({ analysis: null, status: "loading", error: null });

    const promise = (async () => {
      try {
        const analysis = await Promise.resolve().then(() =>
          analyzeRequest(requestUrl, requestController.signal)
        );
        if (generation !== requestGeneration || !mounted) {
          return null;
        }
        publish({ analysis, status: "success", error: null });
        return analysis;
      } catch (error) {
        if (
          error?.name === "AbortError" ||
          generation !== requestGeneration ||
          !mounted
        ) {
          return null;
        }
        publish({ analysis: null, status: "failure", error });
        return null;
      } finally {
        if (generation === requestGeneration) {
          controller = null;
          pending = null;
        }
      }
    })();

    pending = { url: requestUrl, promise };
    return promise;
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    analyze,
    reset,
    resume() {
      mounted = true;
    },
    pause() {
      mounted = false;
      generation += 1;
      controller?.abort();
      controller = null;
      pending = null;
    },
  };
}
