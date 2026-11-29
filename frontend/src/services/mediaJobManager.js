import {
  cancelMediaJob,
  createMediaJob,
  getMediaJob,
} from "./mediaApi.js";

const DEFAULT_POLL_INTERVAL_MS = 1500;
const MAX_POLL_INTERVAL_MS = 15_000;

function isTerminalStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function requestKey(analysisId, mode, formatKey) {
  return JSON.stringify([analysisId, mode, formatKey]);
}

function getSnapshotFor(map) {
  const object = {};
  for (const [key, value] of map) {
    object[key] = value;
  }
  return object;
}

export function createMediaJobManager(api = {}, options = {}) {
  const createRequest = api.createMediaJob || createMediaJob;
  const getRequest = api.getMediaJob || getMediaJob;
  const cancelRequest = api.cancelMediaJob || cancelMediaJob;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const schedule = options.setTimeout || setTimeout;
  const unschedule = options.clearTimeout || clearTimeout;
  const jobs = new Map();
  const submissions = new Map();
  const listeners = new Set();
  const records = new Map();
  const createRequests = new Map();
  let snapshot = { jobsById: {}, submissionsByKey: {} };
  let mounted = true;

  function publish() {
    if (!mounted) {
      return;
    }
    snapshot = {
      jobsById: getSnapshotFor(jobs),
      submissionsByKey: getSnapshotFor(submissions),
    };
    for (const listener of listeners) {
      listener();
    }
  }

  function updateJob(jobId, update) {
    const current = jobs.get(jobId);
    if (!current) {
      return current;
    }
    const next = typeof update === "function" ? update(current) : { ...current, ...update };
    if (next !== current) {
      jobs.set(jobId, next);
      publish();
    }
    return next;
  }

  function clearRecordTimer(record) {
    if (record.timer !== null) {
      unschedule(record.timer);
      record.timer = null;
    }
  }

  function schedulePoll(record, delay = pollIntervalMs) {
    if (
      !mounted ||
      record.timer !== null ||
      record.pollController ||
      record.cancelController ||
      isTerminalStatus(jobs.get(record.jobId)?.status)
    ) {
      return;
    }
    record.timer = schedule(() => {
      record.timer = null;
      void poll(record);
    }, delay);
  }

  async function poll(record) {
    const currentJob = jobs.get(record.jobId);
    if (!mounted || !currentJob || isTerminalStatus(currentJob.status) || record.pollController) {
      return;
    }
    const requestGeneration = record.generation;
    const controller = new AbortController();
    record.pollController = controller;

    try {
      const nextJob = await getRequest(record.jobId, controller.signal);
      if (
        !mounted ||
        record.generation !== requestGeneration ||
        jobs.get(record.jobId) !== currentJob ||
        isTerminalStatus(jobs.get(record.jobId)?.status)
      ) {
        return;
      }
      record.retryCount = 0;
      updateJob(record.jobId, {
        ...jobs.get(record.jobId),
        ...nextJob,
        title: currentJob.title,
        thumbnail: currentJob.thumbnail,
        mode: currentJob.mode,
        selectedFormat: currentJob.selectedFormat,
        pollError: null,
        operationError: null,
      });
      if (!isTerminalStatus(nextJob.status)) {
        schedulePoll(record);
      }
    } catch (error) {
      if (
        error?.name === "AbortError" ||
        !mounted ||
        record.generation !== requestGeneration
      ) {
        return;
      }
      record.retryCount += 1;
      updateJob(record.jobId, { ...jobs.get(record.jobId), pollError: error });
      const retryDelay = Math.min(
        pollIntervalMs * 2 ** Math.min(record.retryCount - 1, 4),
        MAX_POLL_INTERVAL_MS
      );
      schedulePoll(record, retryDelay);
    } finally {
      if (record.pollController === controller) {
        record.pollController = null;
      }
      if (!isTerminalStatus(jobs.get(record.jobId)?.status)) {
        schedulePoll(record);
      }
    }
  }

  function startJob(analysisId, mode, formatKey, metadata = {}) {
    const key = requestKey(analysisId, mode, formatKey);
    const existing = createRequests.get(key);
    if (existing) {
      return existing.promise;
    }

    submissions.set(key, { isSubmitting: true, error: null });
    publish();
    const controller = new AbortController();
    const request = { controller, promise: null };
    createRequests.set(key, request);

    request.promise = (async () => {
      try {
        const createdJob = await Promise.resolve().then(() =>
          createRequest(analysisId, mode, formatKey, controller.signal)
        );
        if (!mounted || createRequests.get(key) !== request) {
          void Promise.resolve()
            .then(() => cancelRequest(createdJob.jobId))
            .catch(() => {});
          return null;
        }

        const job = {
          ...createdJob,
          title: metadata.title || "",
          thumbnail: metadata.thumbnail || null,
          mode,
          selectedFormat: metadata.selectedFormat || "",
          pollError: null,
          operationError: null,
        };
        jobs.set(job.jobId, job);
        submissions.set(key, { isSubmitting: false, error: null });
        const record = {
          jobId: job.jobId,
          generation: 0,
          retryCount: 0,
          timer: null,
          pollController: null,
          cancelController: null,
          cancelPromise: null,
        };
        records.set(job.jobId, record);
        publish();
        if (!isTerminalStatus(job.status)) {
          schedulePoll(record);
        }
        return job;
      } catch (error) {
        if (createRequests.get(key) === request && mounted) {
          submissions.set(key, { isSubmitting: false, error });
          publish();
        }
        return null;
      } finally {
        if (createRequests.get(key) === request) {
          createRequests.delete(key);
        }
      }
    })();

    return request.promise;
  }

  function cancelJob(jobId) {
    const record = records.get(jobId);
    const job = jobs.get(jobId);
    if (
      !record ||
      !job ||
      isTerminalStatus(job.status) ||
      record.cancelPromise
    ) {
      return record?.cancelPromise || Promise.resolve(job || null);
    }

    clearRecordTimer(record);
    record.generation += 1;
    record.pollController?.abort();
    record.pollController = null;
    record.cancelController = new AbortController();
    updateJob(jobId, {
      ...job,
      status: "cancelling",
      stage: "cancelling",
      operationError: null,
    });

    record.cancelPromise = (async () => {
      try {
        const cancelledJob = await Promise.resolve().then(() =>
          cancelRequest(jobId, record.cancelController.signal)
        );
        if (!mounted || records.get(jobId) !== record) {
          return null;
        }
        const current = jobs.get(jobId);
        if (current && !isTerminalStatus(current.status)) {
          updateJob(jobId, {
            ...current,
            ...cancelledJob,
            title: current.title,
            thumbnail: current.thumbnail,
            mode: current.mode,
            selectedFormat: current.selectedFormat,
            operationError: null,
          });
        }
        schedulePoll(record);
        return jobs.get(jobId);
      } catch (error) {
        if (mounted && records.get(jobId) === record) {
          updateJob(jobId, {
            ...jobs.get(jobId),
            operationError: error,
          });
          schedulePoll(record);
        }
        return null;
      } finally {
        record.cancelController = null;
        record.cancelPromise = null;
        if (!isTerminalStatus(jobs.get(jobId)?.status)) {
          schedulePoll(record);
        }
      }
    })();
    return record.cancelPromise;
  }

  function pause() {
    mounted = false;
    for (const record of records.values()) {
      clearRecordTimer(record);
      record.generation += 1;
      record.pollController?.abort();
      record.pollController = null;
      record.cancelController?.abort();
      record.cancelController = null;
      record.cancelPromise = null;
    }
    for (const request of createRequests.values()) {
      request.controller.abort();
    }
    createRequests.clear();
  }

  function resume() {
    mounted = true;
    for (const record of records.values()) {
      if (!isTerminalStatus(jobs.get(record.jobId)?.status)) {
        schedulePoll(record, 0);
      }
    }
  }

  return {
    getSnapshot: () => snapshot,
    getSubmissionState(analysisId, mode, formatKey) {
      return (
        snapshot.submissionsByKey[requestKey(analysisId, mode, formatKey)] || {
          isSubmitting: false,
          error: null,
        }
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    startJob,
    cancelJob,
    pause,
    resume,
  };
}
