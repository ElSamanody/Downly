function ProcessingStatus({ status, stage, progress, labels }) {
  const statusKey = status === "failed" ? "failed" : status;
  const stageKey = stage || statusKey;
  const statusLabel =
    labels[statusKey] || labels[stageKey] || status || stage || "";
  const stageLabel =
    labels[stageKey] || labels[statusKey] || stage || status || "";
  const hasProgress =
    typeof progress === "number" &&
    Number.isFinite(progress) &&
    progress >= 0 &&
    progress <= 100;

  return (
    <section className="processing-status" aria-live="polite">
      <div className="processing-status-header">
        <span>{labels.title}</span>
        <strong>{statusLabel}</strong>
      </div>

      {stage && (
        <p>
          {labels.status}: {stageLabel}
        </p>
      )}

      {hasProgress && (
        <div
          className="progress-track"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={progress}
        >
          <span
            className="progress-fill"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}
    </section>
  );
}

export default ProcessingStatus;
